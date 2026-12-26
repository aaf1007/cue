import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import type {Express} from 'express';
import type {MaskCorrectionReview, MaskCorrectionResult} from '../shared/maskCorrections.ts';
import {sourcePrivacyProblem, sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import type {Clip, EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cue-correct-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state')});
const {initializeDesktopLibrary} = await import('../server/desktopLibrary.ts');
const {editHash} = await import('../server/chat.ts');
const privacy = await import('../server/sourcePrivacy.ts');

// Invoke the actual route handlers without opening a socket.
const {registerMaskCorrections} = await import('../server/maskCorrections.ts');
type Response = {status: (code: number) => Response; json: (data: unknown) => void};
type Handler = (req: unknown, res: Response) => Promise<void>;
const handlers = new Map<string, Handler>();
registerMaskCorrections({post: (path: string, handler: Handler) => handlers.set(path, handler)} as unknown as Express);

async function request<T>(id: string, action: 'review' | 'confirm', body: unknown, expected = 200, match?: string): Promise<T> {
  const handler = handlers.get('/api/desktop/videos/:id/mask-corrections/' + action);
  assert.ok(handler);
  let status = 200;
  let result: unknown;
  const response: Response = {
    status(code) { status = code; return this; },
    json(data) { result = data; },
  };
  await handler({params: {id}, body, get: (key: string) => key === 'If-Match' ? match : undefined}, response);
  assert.equal(status, expected, JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result), /Private|my-shot|raw\/|\.studio/);
  return result as T;
}
const review = (id: string, base: string) => request<MaskCorrectionReview>(id, 'review', {base});
const confirm = (id: string, base: string, token: string, status = 200) =>
  request<MaskCorrectionResult>(id, 'confirm', {base, token, confirm: true}, status);

const src = 'raw/Private.mov';
const box = {x: 0.1, y: 0.2, w: 0.4, h: 0.3, from: 2, to: 3};
const cut = (changes: Partial<Clip> = {}): EditDoc => ({
  version: 2, fps: 30, width: 1080, height: 1920, texts: [],
  clips: [{id: 'my-shot', src, in: 1, out: 4, blur: [box], ...changes}],
});
const moved = cut({blur: [{...box, x: 0.101}]});
const removed = cut({blur: []});
const history = '.studio/history/edit-1700000000000.json';
const ledger = '.studio/protection.json';
const file = (id: string, rel: string): string => path.join(root, 'videos', id, rel);
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
async function write(id: string, rel: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file(id, rel)), {recursive: true});
  await fs.writeFile(file(id, rel), typeof data === 'string' ? data : JSON.stringify(data));
}

async function family() {
  const project = 'p-' + randomUUID();
  const [a, b] = ['v-' + randomUUID(), 'v-' + randomUUID()];
  const id = 'm-' + randomUUID();
  const bytes = 'synthetic';
  await write(project, src, bytes);
  const manifest = {
    version: 1, project: {id: project, title: 'Project', createdAt: 1},
    videos: [a, b].map(video => ({id: video, projectId: project, title: 'Cut', createdAt: 1, mediaIds: [id]})),
    media: [{id, src, stamp: '0'.repeat(64), importedAt: 1, size: bytes.length, sha256: digest(bytes)}],
  };
  await write(project, '.studio/library.json', {...manifest, checksum: digest(JSON.stringify(manifest))});
  for (const video of [a, b]) {
    await write(video, '.studio/membership.json', {id: video, projectId: project});
    await write(video, 'edit.json', removed);
  }
  await initializeDesktopLibrary();
  return {project, a, b};
}

async function save(id: string, edit: EditDoc): Promise<string> {
  await privacy.registerSourcePrivacy(id, edit);
  await write(id, 'edit.json', edit);
  return editHash(JSON.stringify(edit));
}

for (const [name, edit] of [
  ['move', moved],
  ['shrink', cut({blur: [{...box, w: 0.399}]})],
  ['zoom', cut({zoom: {scale: 1.2, x: 0.5, y: 0.5}})],
  ['remove', removed],
] as const) {
  test(name + ' only releases the original shape after explicit confirmation', async () => {
    const {a, b} = await family();
    await save(a, cut());
    const base = await save(a, edit);
    await assert.rejects(privacy.assertSourcePrivacy(a, edit), privacy.SourcePrivacyError);
    await assert.rejects(privacy.assertSourcePrivacy(b, removed), privacy.SourcePrivacyError);
    const {choices, warning} = await review(a, base);
    assert.match(warning, /MP4/);
    assert.equal(choices.length, 1);
    const [choice] = choices;
    assert.equal(choice.shot, 1);
    assert.equal(choice.previous.length, 1);
    assert.equal(choice.current.length, edit.clips[0].blur?.length);
    await assert.rejects(privacy.assertSourcePrivacy(a, edit), privacy.SourcePrivacyError);
    const result = await confirm(a, base, choice.token);
    assert.equal(result.stillProtected, edit !== removed);
    assert.equal(result.remainingProblem, null);
    await confirm(a, base, choice.token, 409);
    assert.equal(sourcePrivacyProblem(edit, await privacy.sourcePrivacyRules(a)), null);
    await privacy.assertSourcePrivacy(a, edit);
  });
}

test('identical marks have independent owners. Releasing the last mark expires prior permissions and fires once', async t => {
  const {a, b, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const stale = await review(a, base);
  const changes: string[] = [];
  t.after(privacy.onProtectionChange(owner => changes.push(owner)));
  const generation = privacy.protectionGeneration(a);
  const epoch = privacy.maskCorrectionGeneration(a);
  await save(b, cut());
  await confirm(a, base, stale.choices[0].token, 409);
  const [first] = (await review(a, base)).choices;
  assert.ok(first.stillProtected && first.remainingProblem);
  await confirm(a, base, first.token);
  assert.deepEqual(changes, []);
  assert.equal(privacy.protectionGeneration(a), generation);
  assert.equal((await review(a, base)).choices.length, 0);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
  await save(b, removed);
  const [last] = (await review(b, base)).choices;
  const oldLookup = await privacy.protectedSourceFor(b);
  await confirm(b, base, last.token);
  assert.deepEqual(changes, [project]);
  assert.equal(privacy.protectionGeneration(b), generation + 1);
  assert.equal(privacy.maskCorrectionGeneration(a), epoch + 1);
  assert.equal(oldLookup('raw/other.mov'), true);
  assert.equal((await privacy.protectedSourceFor(a))(src), false);
});

test('a restart respects only previously reviewed history. Restoring the old cut makes it protective again', async () => {
  const {a, b} = await family();
  await save(a, cut());
  await write(a, history, cut());
  await write(a, '.studio/kept/cut-1700000000001.json', {name: 'Before', edit: cut()});
  const base = await save(a, moved);
  const [choice] = (await review(a, base)).choices;
  await confirm(a, base, choice.token);
  const fresh: typeof privacy = await import('../server/sourcePrivacy.ts?restart=' + randomUUID());
  await fresh.initializeSourcePrivacy([a, b]);
  await fresh.assertSourcePrivacy(a, moved);
  await write(a, 'edit.json', cut());
  await fresh.initializeSourcePrivacy([a, b]);
  await assert.rejects(fresh.assertSourcePrivacy(a, moved), fresh.SourcePrivacyError);
  await assert.rejects(fresh.assertSourcePrivacy(a, cut()), fresh.SourcePrivacyError);
});

test('the delayed history snapshot of the reviewed cut does not invalidate a correction', async () => {
  const {a, b} = await family();
  await save(a, cut());
  await write(a, history, cut());
  const base = await save(a, moved);
  const [choice] = (await review(a, base)).choices;
  // The file watcher archives the current edit after its debounce, often while the dialog is open.
  await write(a, '.studio/history/edit-1700000000001.json', moved);
  await confirm(a, base, choice.token);
  await privacy.initializeSourcePrivacy([a, b]);
  await privacy.assertSourcePrivacy(a, moved);
  await assert.rejects(privacy.assertSourcePrivacy(b, removed), privacy.SourcePrivacyError);
});

test('a new historical copy of the shape being released requires another review', async () => {
  const {a} = await family();
  await save(a, cut());
  const base = await save(a, moved);
  const [choice] = (await review(a, base)).choices;
  await write(a, history, cut());
  await confirm(a, base, choice.token, 409);
  await assert.rejects(privacy.assertSourcePrivacy(a, moved), privacy.SourcePrivacyError);
});

test('an identical historical rule from a sibling is independent, even when never previously scanned', async () => {
  const {a, b} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  await write(b, history, cut());
  await confirm(a, base, choice.token, 409);
  const [next] = (await review(a, base)).choices;
  assert.ok(next.remainingProblem);
  await confirm(a, base, next.token);
  await assert.rejects(privacy.assertSourcePrivacy(b, removed), privacy.SourcePrivacyError);
});

test('a failed ledger replacement keeps prior rules on disk and in the next transaction', async t => {
  const {a, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  const before = await fs.readFile(file(project, ledger), 'utf8');
  t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('disk full'), {code: 'ENOSPC'}); }, {times: 1});
  await confirm(a, base, choice.token, 409);
  assert.equal(await fs.readFile(file(project, ledger), 'utf8'), before);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});

test('v1 has no ownership proof. Rediscovering the same shape cannot claim it', async () => {
  const {a, b, project} = await family();
  const rules = sourceRulesForEdit(cut());
  const v1 = {version: 1, owner: project, rules, links: []};
  await write(project, ledger, {...v1, checksum: digest(JSON.stringify(v1))});
  await save(a, cut());
  const base = await save(a, moved);
  assert.deepEqual((await review(a, base)).choices, []);
  await assert.rejects(privacy.assertSourcePrivacy(b, moved), privacy.SourcePrivacyError);
  await privacy.initializeSourcePrivacy([a, b]);
  await assert.rejects(privacy.assertSourcePrivacy(a, moved), privacy.SourcePrivacyError);
});

test('confirmation accepts only a scoped token and explicit consent, never a filename, client shape or shot', async () => {
  const {a, b} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  const {token} = choice;
  const grant = {base, token, confirm: true};
  for (const payload of [{base}, {base, token}, {token, confirm: true}, {...grant, confirm: 'true'}, {...grant, shot: 1},
    {...grant, src}, {...grant, current: []}, {...grant, box}, {...grant, path: 'edit.json'}, {...grant, project: b}]) {
    await request(a, 'confirm', payload, 400);
  }
  await request(a, 'review', {}, 400);
  await request(a, 'review', {base, token}, 400);
  await request(a, 'confirm', grant, 400, '"000000000000"');
  await confirm(a, base, token + 'x', 409);
  await save(b, cut());
  await save(b, removed);
  const [fresh] = (await review(a, base)).choices;
  await confirm(b, base, fresh.token, 409);
  await assert.rejects(privacy.assertSourcePrivacy(b, removed), privacy.SourcePrivacyError);
});

test('expired review, byte-identical restore and a changed recording invalidate consent', async t => {
  const {a, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  const future = Date.now() + 10 * 60_000;
  const clock = t.mock.method(Date, 'now', () => future);
  await confirm(a, base, choice.token, 409);
  clock.mock.restore();
  await write(a, 'restored', removed);
  await fs.rename(file(a, 'restored'), file(a, 'edit.json'));
  await confirm(a, base, choice.token, 409);
  const [next] = (await review(a, base)).choices;
  await write(project, src, 'different');
  await confirm(a, base, next.token, 409);
  await request(a, 'review', {base}, 409);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});

test('aliased sources share protection but keep their own claims', async () => {
  const {a, b, project} = await family();
  const copy = 'raw/Copy.mp4';
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  await privacy.registerSourceAlias(project, src, copy, {identical: true});
  await confirm(a, base, choice.token, 409);
  await save(b, cut({src: copy}));
  const [next] = (await review(a, base)).choices;
  assert.ok(next.stillProtected);
  await confirm(a, base, next.token);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
  for (const name of [copy, src, 'thumbs/Private.jpg']) assert.equal((await privacy.protectedSourceFor(a))(name), true);
});

test('the same rule on two shots requires two decisions, including after restarting', async () => {
  const {a, b} = await family();
  const twice = (edit: EditDoc) => ({...edit, clips: [...edit.clips, {...edit.clips[0], id: 'second'}]});
  await save(a, twice(cut()));
  await write(a, history, twice(cut()));
  const base = await save(a, twice(removed));
  const {choices} = await review(a, base);
  assert.deepEqual(choices.map(choice => choice.shot), [1, 2]);
  assert.notEqual(choices[0].token, choices[1].token);
  await confirm(a, base, choices[0].token);
  await confirm(a, base, choices[1].token, 409);
  await privacy.initializeSourcePrivacy([a, b]);
  const remaining = (await review(a, base)).choices;
  assert.deepEqual(remaining.map(choice => choice.shot), [2]);
  await confirm(a, base, remaining[0].token);
  await privacy.initializeSourcePrivacy([a, b]);
  await privacy.assertSourcePrivacy(b, removed);
  await write(a, '.studio/history/edit-1700000000010.json', twice(cut()));
  await privacy.initializeSourcePrivacy([a, b]);
  await assert.rejects(privacy.assertSourcePrivacy(b, removed), privacy.SourcePrivacyError);
});

for (const [name, changes] of [
  ['different shot', {id: 'different'}],
  ['trimmed shot', {in: 1.1}],
  ['different playback rate', {speed: 0.5}],
] as const) {
  test(name + ' cannot retire an earlier requirement', async () => {
    const {a} = await family();
    await save(a, cut());
    const base = await save(a, cut({...changes, blur: []}));
    assert.deepEqual((await review(a, base)).choices, []);
    await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
  });
}

test('malformed, normalized or ambiguous current cuts cannot grant consent', async () => {
  const {a, project} = await family();
  await save(a, cut());
  const before = await fs.readFile(file(project, ledger), 'utf8');
  for (const data of [{...removed, version: 1}, {...removed, texts: null}, {...removed, clips: [null]},
    {...removed, clips: [...removed.clips, ...removed.clips]}, cut({in: -1}), cut({blur: [box, {...box, w: 0}]})]) {
    await write(a, 'edit.json', data);
    await request(a, 'review', {base: editHash(JSON.stringify(data))}, 409);
  }
  assert.equal(await fs.readFile(file(project, ledger), 'utf8'), before);
});

for (const [label, source, edit, status] of [
  ['the already registered current mark', 'a', moved, 200],
  ['another owner claiming the current shape', 'b', moved, 409],
  ['a restored claim for the shape being released', 'a', cut(), 409],
] as const) {
  test('publication races a refresh with ' + label, async t => {
    const {a, b} = await family();
    await save(a, cut());
    const base = await save(a, moved);
    const [choice] = (await review(a, base)).choices;
    let pending: Promise<unknown> | undefined;
    const off = privacy.onProtectionChange(() => {
      off();
      // A protection event triggers project refreshes while the disk write is still pending.
      pending = privacy.registerSourcePrivacy(source === 'a' ? a : b, edit);
    });
    t.after(off);
    await confirm(a, base, choice.token, status);
    assert.ok(pending);
    await pending;
    if (status === 200) await privacy.assertSourcePrivacy(a, moved);
    else await assert.rejects(privacy.assertSourcePrivacy(a, moved), privacy.SourcePrivacyError);
  });
}

test('a save arriving before a correction commits wins without re-entering the privacy lock', async t => {
  const {a, b, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  let saveDuringCommit: Promise<unknown> | undefined;
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]).startsWith(file(project, ledger) + '.') && !saveDuringCommit) {
      saveDuringCommit = privacy.registerSourcePrivacy(b, moved);
    }
    return open(...args);
  });
  await confirm(a, base, choice.token, 409);
  assert.ok(saveDuringCommit);
  await saveDuringCommit;
  assert.equal((await privacy.sourcePrivacyRules(b)).length, 2);
  await assert.rejects(privacy.assertSourcePrivacy(a, moved), privacy.SourcePrivacyError);
});

test('a replaced membership marker cannot authorize a change to this project', async () => {
  const {a, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  await write(a, '.studio/membership.json', {id: a, projectId: 'p-' + randomUUID()});
  await confirm(a, base, choice.token, 409);
  await write(a, '.studio/membership.json', {id: a, projectId: project});
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});

test('a repaired historical shot id cannot prove ownership of the matching current shot', async () => {
  const {a} = await family();
  await write(a, history, cut({id: 1 as unknown as string}));
  const base = await save(a, cut({id: '1', blur: []}));
  assert.deepEqual((await review(a, base)).choices, []);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});

test('a changed current cut immediately before the disk replacement preserves stronger rules', async t => {
  const {a, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  const before = await fs.readFile(file(project, ledger), 'utf8');
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]).startsWith(file(project, ledger) + '.')) await write(a, 'edit.json', cut());
    return open(...args);
  });
  await confirm(a, base, choice.token, 409);
  assert.equal(await fs.readFile(file(project, ledger), 'utf8'), before);
});

test('salvaged marks from a damaged file carry no correction authority', async () => {
  const {a, project} = await family();
  const {openDesktopProject} = await import('../server/desktopRecovery.ts');
  await write(a, '.studio/damaged/edit.json.' + randomUUID(), cut());
  const base = await save(a, removed);
  await openDesktopProject(project);
  assert.deepEqual((await review(a, base)).choices, []);
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});

test('a replaced ledger during commit is never overwritten with weaker coverage', async t => {
  const {a, project} = await family();
  await save(a, cut());
  const base = await save(a, removed);
  const [choice] = (await review(a, base)).choices;
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]).startsWith(file(project, ledger) + '.')) await write(project, ledger, 'damaged');
    return open(...args);
  });
  await confirm(a, base, choice.token, 409);
  assert.equal(await fs.readFile(file(project, ledger), 'utf8'), 'damaged');
  await assert.rejects(privacy.assertSourcePrivacy(a, removed), privacy.SourcePrivacyError);
});
