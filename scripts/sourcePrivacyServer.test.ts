import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {promisify} from 'node:util';
import {protectedSource, sourcePrivacyProblem, sourcePrivacyRepair, sourceRulesForMedia} from '../shared/sourcePrivacy.ts';
import type {Clip, EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cue-protect-')));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.CUE_DESKTOP_ROOT = root;
process.env.STUDIO_REPO = root;
process.env.STUDIO_STATE = path.join(root, 'state');
const {setDesktopMediaOwners} = await import('../server/paths.ts');
const {
  SourcePrivacyError, assertSourcePrivacy, initializeSourcePrivacy, onProtectionChange, protectedSourceFor, publishWithSourcePrivacy,
  registerSourceAlias, registerSourcePrivacy, sourcePrivacyRules,
} = await import('../server/sourcePrivacy.ts');
const members = new Map<string, string>();
const folder = (id: string, rel = ''): string => path.join(root, 'videos', id, rel);
async function project(id: string) {
  const a = id + '-a';
  const b = id + '-b';
  for (const name of [id, a, b]) {
    members.set(name, id);
    await fs.mkdir(folder(name, '.studio'), {recursive: true});
  }
  setDesktopMediaOwners(members);
  return {id, a, b, ledger: folder(id, '.studio/protection.json')};
}

const shot: Clip = {id: 'same', src: 'raw/Take.mov', in: 1, out: 4};
const box = {x: 0.1, y: 0.2, w: 0.4, h: 0.3, from: 2, to: 3};
const cut = (clip: Partial<Clip> = {}): EditDoc => ({
  version: 2, fps: 30, width: 1080, height: 1920, clips: [{...shot, ...clip}], texts: [],
});
const masked = cut({blur: [box]});
const hashed = (src: string): string => 'proxies/by-source/' + createHash('sha1').update(path.basename(src)).digest('hex') + '.mp4';
const write = async (id: string, file: string, data: unknown): Promise<void> => {
  await fs.mkdir(path.dirname(folder(id, file)), {recursive: true});
  await fs.writeFile(folder(id, file), JSON.stringify(data));
};

test('one project owns a monotonic ledger, independent of video revisions, source metadata and other projects', async () => {
  const {a, b, id, ledger} = await project('family');
  const other = await project('other');
  await write(b, 'edit.json', cut());
  const edit = {...masked, notes: 'private', projectId: other.id, aliases: ['raw/ignored.mov']};
  const updated = await registerSourcePrivacy(a, edit);
  assert.equal(updated.length, 1);
  assert.deepEqual(updated, await sourcePrivacyRules(b));
  const before = await fs.readFile(ledger, 'utf8');
  assert.doesNotMatch(before, /private|ignored|same/);
  assert.deepEqual(await registerSourcePrivacy(a, cut()), updated);
  assert.equal(await fs.readFile(ledger, 'utf8'), before);
  assert.deepEqual(await registerSourcePrivacy(b, masked), updated);
  const shared = await fs.readFile(ledger, 'utf8');
  assert.notEqual(shared, before, 'same shape, independent origin');
  assert.doesNotMatch(shared, /private|ignored|same/);
  assert.deepEqual(await registerSourcePrivacy(b, masked), updated);
  assert.equal(await fs.readFile(ledger, 'utf8'), shared);
  assert.equal(await fs.readFile(folder(b, 'edit.json'), 'utf8'), JSON.stringify(cut()));
  assert.deepEqual(await fs.readdir(folder(a, '.studio')), []);
  assert.deepEqual(await fs.readdir(folder(b, '.studio')), []);
  updated[0].box.from = 3;
  await assert.rejects(assertSourcePrivacy(b, cut()), SourcePrivacyError);
  await assertSourcePrivacy(a, masked);
  await assertSourcePrivacy(b, cut(), 0);
  await assert.rejects(assertSourcePrivacy(b, cut(), 30), SourcePrivacyError);
  assert.ok((await protectedSourceFor(id))(shot.src));
  assert.equal((await protectedSourceFor(other.b))(shot.src), false);
  assert.equal((await protectedSourceFor(id))('raw/ignored.mov'), false);
  await assert.rejects(sourcePrivacyRules('../family'));
  await assert.rejects(registerSourcePrivacy('unregistered', masked));
});

test('only changes to actual protection notify live previews and transfers', async t => {
  const {a, b, id} = await project('observed');
  const events: string[] = [];
  const unsubscribe = onProtectionChange(owner => events.push(owner));
  t.after(unsubscribe);
  await registerSourceAlias(a, shot.src, 'raw/other.mov');
  await registerSourcePrivacy(b, cut());
  assert.deepEqual(events, []);
  await registerSourcePrivacy(a, masked);
  await registerSourcePrivacy(b, masked);
  await sourcePrivacyRules(b);
  assert.deepEqual(events, [id]);
  await registerSourceAlias(a, shot.src, 'raw/new.mov');
  assert.deepEqual(events, [id, id]);
  unsubscribe();
  await registerSourcePrivacy(b, cut({blur:[{...box, x: 0.5}]}));
  assert.deepEqual(events, [id, id]);
});

test('recover current edits, every retained version and named cut once, including old mask syntax', async () => {
  const {a, b, ledger} = await project('history');
  await write(a, 'edit.json', masked);
  await write(a, '.studio/history/edit-1234567890123.json', {...cut({src: 'raw/past.mov', blur: [box]}), version: 1});
  await write(b, '.studio/kept/cut-1234567890124.json', {name: 'private', edit: cut({src: 'raw/kept.mov', blur: [box]})});
  await write(b, '.studio/history/edit-1234567890125.json', cut({src: 'raw/legacy.mov', blur: box as unknown as Clip['blur']}));
  await write(a, '.studio/history/random.json', cut({src: 'raw/ignored.mov', blur: [box]}));
  await initializeSourcePrivacy([a, b]);
  const before = await fs.readFile(ledger, 'utf8');
  const hidden = await protectedSourceFor(b);
  for (const src of [shot.src, 'raw/past.mov', 'raw/kept.mov', 'raw/legacy.mov']) assert.ok(hidden(src), src);
  assert.equal(hidden('raw/ignored.mov'), false);
  await fs.rm(folder(a, '.studio/history'), {recursive: true});
  await fs.rm(folder(b, '.studio/kept'), {recursive: true});
  await write(a, 'edit.json', cut());
  await initializeSourcePrivacy([b, a]);
  assert.equal(await fs.readFile(ledger, 'utf8'), before);
  await assert.rejects(assertSourcePrivacy(b, cut({src: 'raw/past.mov'})), SourcePrivacyError);
  // Fresh module instance, with no previous in-memory state.
  const fresh: typeof import('../server/sourcePrivacy.ts') = await import('../server/sourcePrivacy.ts?fresh=' + Date.now());
  assert.ok((await fresh.protectedSourceFor(a))('raw/kept.mov'));
});

test('same-stem files, Unicode aliases, historical relinks and hashed proxies stay linked in both directions', async () => {
  const {a, b, id} = await project('aliases');
  const next = 'raw/Été.mp4';
  const later = 'raw/relinked.mov';
  const peer = 'raw/TAKE.mp4';
  await write(id, peer, {});
  await write(id, 'raw/other.mp4', {});
  await registerSourceAlias(b, shot.src, next);
  await registerSourcePrivacy(a, masked);
  await registerSourceAlias(a, next, later);
  const rules = await sourcePrivacyRules(b);
  const check = await protectedSourceFor(b);
  for (const src of [shot.src, peer, 'mezz/take.mp4', next, 'thumbs/E\u0301te\u0301.jpg', later,
    hashed(shot.src), hashed(peer), hashed(next), hashed(later), hashed(later).replace('proxies', 'thumbs').replace('.mp4', '.jpg')]) {
    assert.ok(check(src), src);
    assert.ok(protectedSource(rules)(src), src);
    assert.ok(sourcePrivacyProblem(cut({src}), rules), src);
  }
  for (const src of ['raw/Take-1.mov', 'raw/other.mp4', hashed('raw/other.mp4')]) assert.equal(check(src), false);
  await registerSourcePrivacy(b, cut({src: later, blur: [{...box, from: 1}]}));
  await assert.rejects(assertSourcePrivacy(a, cut({out: 1.5})), SourcePrivacyError);
  await assert.rejects(registerSourceAlias(a, shot.src, '../invalid'));
  await assert.rejects(registerSourcePrivacy(b, cut({src: 'raw/../../outside.mov', blur: [box]})));
});

test('a recovered mask recorded on a hashed proxy protects the original', async () => {
  const {a, b, id} = await project('proxy');
  await write(id, shot.src, {});
  await registerSourcePrivacy(a, cut({src: hashed(shot.src), blur: [box]}));
  await assert.rejects(assertSourcePrivacy(b, cut()), SourcePrivacyError);
});

test('concurrent saves preserve all masks. A queued or rendering sibling never enters final publication', async () => {
  const {a, b} = await project('running');
  const old = cut();
  await assertSourcePrivacy(b, old);
  const work = folder(b, 'pending.mp4');
  const destination = folder(b, 'finished.mp4');
  await fs.writeFile(work, 'render in progress');
  let published = false;
  const publish = async (): Promise<void> => {
    published = true;
    await fs.rename(work, destination);
  };
  const saves = Array.from({length: 20}, (_, index) =>
    registerSourcePrivacy(index % 2 ? a : b, cut({blur: [{...box, x: index / 100}]})));
  try {
    await assert.rejects(publishWithSourcePrivacy(b, old, publish), SourcePrivacyError);
    await Promise.all(saves);
    assert.equal((await sourcePrivacyRules(b)).length, saves.length);
    await assert.rejects(assertSourcePrivacy(b, old), SourcePrivacyError);
    assert.equal(published, false);
    await assert.rejects(fs.stat(destination), {code: 'ENOENT'});
  } finally {
    await fs.rm(work, {force: true});
  }
  assert.equal(await publishWithSourcePrivacy(b, old, () => 'still', 0), 'still');
  await assert.rejects(publishWithSourcePrivacy(b, old, publish, 30), SourcePrivacyError);
});

test('a registration submitted while the final check is pending wins before publication begins', async () => {
  const {a, b} = await project('race');
  let published = false;
  const publish = publishWithSourcePrivacy(b, cut(), () => { published = true; });
  const protection = registerSourcePrivacy(a, masked);
  await assert.rejects(publish, SourcePrivacyError);
  await protection;
  assert.equal(published, false);
});

test('a callback already publishing is atomic against changes, including when it fails', async () => {
  const {a, b} = await project('locked');
  const other = await project('parallel');
  let enter!: () => void;
  let leave!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; });
  const done = new Promise<void>(resolve => { leave = resolve; });
  const failure = new Error('disk full');
  const publication = publishWithSourcePrivacy(b, cut(), async () => {
    enter();
    await done;
    throw failure;
  });
  await started;
  let settled = false;
  const protection = registerSourcePrivacy(a, masked).then(() => { settled = true; });
  await registerSourcePrivacy(other.a, masked);
  assert.equal(settled, false);
  leave();
  await assert.rejects(publication, error => error === failure);
  await protection;
  await assert.rejects(assertSourcePrivacy(b, cut()), SourcePrivacyError);
});

test('malformed, replaced, deleted or foreign ledger data cannot reset protection', async () => {
  const {a, b, ledger} = await project('corrupt');
  const other = await project('foreign');
  await registerSourcePrivacy(other.a, masked);
  await registerSourcePrivacy(a, masked);
  const old = await fs.readFile(ledger, 'utf8');
  await registerSourcePrivacy(b, cut({src: 'raw/more.mov', blur: [box]}));
  const latest = await fs.readFile(ledger, 'utf8');
  for (const text of ['{', '{}', '{"version":1,"rules":[]}', latest.replace('more.mov', 'less.mov'), old, await fs.readFile(other.ledger, 'utf8')]) {
    await fs.writeFile(ledger, text);
    await assert.rejects(protectedSourceFor(b), SourcePrivacyError);
    await assert.rejects(registerSourcePrivacy(a, masked), SourcePrivacyError);
    await assert.rejects(publishWithSourcePrivacy(b, cut(), () => assert.fail('published')), SourcePrivacyError);
    assert.equal(await fs.readFile(ledger, 'utf8'), text);
  }
  await fs.rm(ledger);
  await assert.rejects(sourcePrivacyRules(b), SourcePrivacyError);
  await fs.writeFile(ledger, latest);
  assert.ok((await protectedSourceFor(a))('raw/more.mov'));
});

test('reject linked ledgers, sources, saved versions and parent directories without touching their targets', async () => {
  const target = path.join(root, 'target.json');
  await fs.writeFile(target, JSON.stringify(masked));
  for (const [index, rel] of ['.studio/protection.json', 'raw/Take.mov', '.studio/history/edit-1234567890123.json', '.studio'].entries()) {
    const {id, a, b} = await project('unsafe-' + index);
    const file = folder(index === 2 ? a : id, rel);
    await fs.mkdir(path.dirname(file), {recursive: true});
    if (index === 3) {
      await fs.rmdir(file);
      await fs.symlink(root, file);
    } else if (index === 1) await fs.link(target, file);
    else await fs.symlink(target, file);
    if (index === 2) await assert.rejects(initializeSourcePrivacy([a, b]));
    else await assert.rejects(registerSourcePrivacy(a, masked));
    assert.equal(await fs.readFile(target, 'utf8'), JSON.stringify(masked));
    if (index === 1) await fs.unlink(file);
  }
  await assert.rejects(fs.stat(path.join(root, 'protection.json')), {code: 'ENOENT'});
});

test('a failed save cannot silently permit publication from the old ledger', async () => {
  const {a, b, ledger} = await project('failure');
  await registerSourcePrivacy(a, masked);
  const previous = await fs.readFile(ledger, 'utf8');
  await fs.rename(ledger, ledger + '.backup');
  await fs.mkdir(ledger);
  const second = {src: 'raw/new.mov'};
  await assert.rejects(registerSourcePrivacy(a, cut({...second, blur: [box]})), SourcePrivacyError);
  await fs.rmdir(ledger);
  await fs.rename(ledger + '.backup', ledger);
  assert.equal(await fs.readFile(ledger, 'utf8'), previous);
  await assert.rejects(publishWithSourcePrivacy(b, cut(second), () => assert.fail('published')), SourcePrivacyError);
  await registerSourcePrivacy(a, cut({...second, blur: [box]}));
  assert.deepEqual(await fs.readdir(path.dirname(ledger)), ['protection.json']);
});

test('browser stays independent and never creates a ledger', async () => {
  const env = {...process.env};
  delete env.CUE_DESKTOP_ROOT;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import * as privacy from './server/sourcePrivacy.ts';
    const id = 'browser';
    await privacy.initializeSourcePrivacy([id]);
    assert.deepEqual(await privacy.registerSourcePrivacy(id, ${JSON.stringify(masked)}), []);
    assert.equal((await privacy.protectedSourceFor(id))('raw/Take.mov'), false);
    assert.equal(await privacy.publishWithSourcePrivacy(id, ${JSON.stringify(cut())}, () => 'ok'), 'ok');
  `], {env});
  await assert.rejects(fs.stat(folder('browser')), {code: 'ENOENT'});
});

test('an archived proxy with no verifiable origin cannot bypass a protected source', async () => {
  const {a, b, id} = await project('archived');
  await registerSourcePrivacy(a, masked);
  const unknown = hashed('raw/TAKE.mp4');
  const hidden = await protectedSourceFor(b);
  assert.ok(hidden(unknown));
  assert.ok(hidden(unknown.replace('proxies', 'thumbs').replace('.mp4', '.jpg')));
  assert.ok(protectedSource(await sourcePrivacyRules(b))(unknown));
  await assert.rejects(assertSourcePrivacy(b, cut({src: unknown})), SourcePrivacyError);
  await write(id, 'raw/other.mov', {});
  assert.equal((await protectedSourceFor(b))(hashed('raw/other.mov')), false);
});

test('whole-source checks reject disguised library links, even when the link was added after lookup', async () => {
  const {a, b, id} = await project('linked');
  await registerSourcePrivacy(a, masked);
  const hidden = await protectedSourceFor(b);
  await write(id, shot.src, {});
  await fs.symlink(folder(id, shot.src), folder(id, 'raw/other.mov'));
  assert.equal(hidden('raw/other.mov'), true);
  const refreshed = await protectedSourceFor(b);
  assert.ok(refreshed(hashed('raw/other.mov')));
  await assert.rejects(assertSourcePrivacy(b, cut({src: 'raw/other.mov'})));
});

test('a recovery started during the final check protects siblings. Malformed history remains blocked until repaired', async () => {
  const {a, b} = await project('rescan');
  const version = '.studio/history/edit-1234567890123.json';
  await write(a, version, masked);
  const publish = publishWithSourcePrivacy(b, cut(), () => 'unsafe');
  const scan = initializeSourcePrivacy([a, b]);
  await assert.rejects(publish, SourcePrivacyError);
  await scan;
  await write(a, version, {...masked, clips: [null]});
  await assert.rejects(initializeSourcePrivacy([a, b]), SourcePrivacyError);
  await assert.rejects(protectedSourceFor(b), SourcePrivacyError);
  await write(a, version, cut());
  await initializeSourcePrivacy([a, b]);
  assert.ok((await protectedSourceFor(b))(shot.src));
});

test('verified duplicate imports accept the same mask, including transitive aliases, without trusting every same-stem recording', async () => {
  const {id, a, b} = await project('duplicates');
  const duplicate = 'raw/Take-1.mov';
  const copy = 'raw/copy.mp4';
  const uncertain = 'raw/relinked.mp4';
  await registerSourceAlias(id, shot.src, duplicate, {identical: true});
  await registerSourcePrivacy(a, masked);
  await registerSourceAlias(id, duplicate, copy, {identical: true});
  await registerSourceAlias(id, duplicate, uncertain);
  const rules = await sourcePrivacyRules(b);
  for (const src of [duplicate, copy, 'raw/COPY.mp4']) {
    const hidden = cut({src, blur: [box], speed: 0.5});
    await assert.rejects(assertSourcePrivacy(b, cut({src})), SourcePrivacyError);
    await assertSourcePrivacy(b, hidden);
    const selected = sourceRulesForMedia(rules, [src]);
    assert.doesNotMatch(JSON.stringify(selected), /Take\.mov|relinked/);
    assert.equal(sourcePrivacyProblem(hidden, selected), null);
    assert.deepEqual(sourcePrivacyRepair(cut({src}), selected)?.edit.clips[0].blur, [box]);
    const zoomed = cut({src, blur: [box], zoom: {scale: 2, x: 0.1, y: 0.2}});
    assert.ok(sourcePrivacyRepair(zoomed, selected)?.fullFrame);
  }
  for (const src of [uncertain, 'raw/Take-1.mp4']) {
    await assert.rejects(assertSourcePrivacy(b, cut({src, blur: [box]})), SourcePrivacyError);
  }
  const allNames = sourceRulesForMedia(rules, [duplicate, copy, uncertain]);
  assert.equal(sourcePrivacyProblem(cut({src: copy, blur: [box]}), allNames), null);
  assert.ok(sourcePrivacyProblem(cut({src: uncertain, blur: [box]}), allNames));
  await registerSourcePrivacy(b, cut({src: copy, blur: [box]}));
  await assertSourcePrivacy(a, masked);
});

test('a whole-source lookup expires immediately when the same project starts changing', async () => {
  const {a, b} = await project('stale');
  const hidden = await protectedSourceFor(b);
  assert.equal(hidden(shot.src), false);
  const save = registerSourcePrivacy(a, masked);
  const pending = hidden(shot.src);
  await save;
  assert.ok(pending);
  assert.ok(hidden(shot.src));
  assert.equal((await protectedSourceFor(b))('raw/other.mov'), false);
});

test('recovery retains scanned masks across a disk-full publication failure, even if history is pruned before retry', async t => {
  const {a, b, id, ledger} = await project('full');
  const version = '.studio/history/edit-1234567890123.json';
  await registerSourcePrivacy(b, masked);
  const old = await fs.readFile(ledger, 'utf8');
  const recorded = 'raw/pruned.mov';
  await write(a, version, cut({src: recorded, blur: [box]}));
  t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('no disk space'), {code: 'ENOSPC'}); }, {times: 1});
  await assert.rejects(initializeSourcePrivacy([a, b]), SourcePrivacyError);
  assert.equal(await fs.readFile(ledger, 'utf8'), old);
  assert.deepEqual(await fs.readdir(folder(id, '.studio')), ['protection.json']);
  await fs.rm(folder(a, version));
  await assert.rejects(assertSourcePrivacy(b, cut({src: recorded})), SourcePrivacyError);
  assert.ok((await protectedSourceFor(b))(recorded));
});

test('a fitted crop keeps its own protection next to legacy Fill, including after reloading the ledger', async () => {
  const {a, b, ledger} = await project('clip-fit');
  await registerSourcePrivacy(a, masked);
  const before = await fs.readFile(ledger, 'utf8');
  await registerSourcePrivacy(a, cut({fit: 'fill', blur: [box]}));
  assert.equal(await fs.readFile(ledger, 'utf8'), before);
  const fitted = cut({fit: 'fit', blur: [box]});
  await assert.rejects(assertSourcePrivacy(b, fitted), SourcePrivacyError);
  await registerSourcePrivacy(b, fitted);
  const fresh: typeof import('../server/sourcePrivacy.ts') = await import('../server/sourcePrivacy.ts?fit=' + Date.now());
  const rules = await fresh.sourcePrivacyRules(a);
  assert.deepEqual(rules.map(rule => rule.fit ?? 'fill').sort(), ['fill', 'fit']);
  assert.ok(sourcePrivacyProblem(masked, rules));
  assert.ok(sourcePrivacyProblem(fitted, rules));
});
