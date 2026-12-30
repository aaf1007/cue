import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test, type TestContext} from 'node:test';
import {promisify} from 'node:util';
import express from 'express';
import type {DesktopLibrary, DesktopRecovery, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {Clip, EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-damage-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state')});
const {VIDEOS} = await import('../server/paths.ts');
const {importDesktopMedia, initializeDesktopLibrary, videoMedia} = await import('../server/desktopLibrary.ts');
const {allowDesktopMedia, registerDesktopRoutes} = await import('../server/desktopRoutes.ts');
const {publishWithSourcePrivacy, registerSourcePrivacy, sourcePrivacyRules} = await import('../server/sourcePrivacy.ts');
const {startDesktopRender} = await import('../server/render.ts');

let base = '';
const servers: Server[] = [];
after(() => { for (const server of servers) { server.close(); server.closeAllConnections(); } });
// Everything index.ts awaits before it listens. A rejection here is a launch that fails for every project.
async function reopen(): Promise<void> {
  const app = express();
  app.use(express.json());
  await registerDesktopRoutes(app);
  app.get('/api/project/:name/probe', (_req, res) => void res.json({open: true}));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/';
}
await reopen();

async function call(route: string, body?: unknown): Promise<{status: number; data: any}> {
  const response = await fetch(base + route, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  return {status: response.status, data: await response.json()};
}
async function ok<T>(route: string, body?: unknown): Promise<T> {
  const {status, data} = await call(route, body);
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}

const sample = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x96:d=1:r=30',
  '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
const file = (id: string, rel: string): string => path.join(VIDEOS, id, rel);
const box = {x: 0.1, y: 0.2, w: 0.4, h: 0.3, from: 0, to: 1};
const cut = (src: string, clip: Partial<Clip> = {}): EditDoc => ({
  version: 2, fps: 30, width: 1080, height: 1920, texts: [], clips: [{id: 'c1', src, in: 0, out: 1, ...clip}],
});
async function write(id: string, rel: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file(id, rel)), {recursive: true});
  await fs.writeFile(file(id, rel), typeof data === 'string' ? data : JSON.stringify(data));
}
const read = (id: string, rel: string): Promise<string> => fs.readFile(file(id, rel), 'utf8');
// What recovery set aside, and what an unfinished write would leave behind.
const preserved = async (id: string): Promise<string[]> =>
  (await Promise.all((await fs.readdir(file(id, '.studio/damaged')).catch(() => [])).map(name => read(id, '.studio/damaged/' + name)))).sort();
const temporary = async (id: string): Promise<string[]> => (await fs.readdir(file(id, ''))).filter(name => name.endsWith('.tmp'));
const older = '.studio/history/edit-1700000000001.json';
const newer = '.studio/history/edit-1700000000002.json';
const named = '.studio/kept/cut-1700000000003.json';

type Family = {id: string; a: string; b: string; src: string; spare: string};
async function family(): Promise<Family> {
  const {id} = await ok<{id: string}>('desktop/projects', {title: 'Off Script'});
  const {src, mediaId} = await importDesktopMedia(id, 'Take.mp4', Readable.from([sample]));
  const video = async (title: string): Promise<string> =>
    (await ok<DesktopVideo>('desktop/videos', {projectId: id, title, mediaIds: [mediaId]})).id;
  const [a, b] = [await video('A'), await video('B')];
  for (const name of [a, b]) {
    await write(name, 'edit.json', cut(src));
    await write(name, older, cut(src, {out: 0.5}));
  }
  // In the project, but chosen for neither video.
  const {src: spare} = await importDesktopMedia(id, 'Spare.mp4', Readable.from([sample]));
  return {id, a, b, src, spare};
}
const library = (): Promise<DesktopLibrary> => ok('desktop/library');
const recovery = (id: string): Promise<DesktopRecovery> => ok('desktop/projects/' + id + '/recovery');
const recover = (id: string, body: unknown) => call('desktop/projects/' + id + '/recovery', body);

async function assertOpen({id, a, src}: Family): Promise<void> {
  assert.equal((await library()).projects.find(p => p.id === id)?.damage, undefined);
  await ok('project/' + a + '/probe');
  assert.equal((await ok<unknown[]>('desktop/projects/' + id + '/media')).length, 2);
  assert.equal(await allowDesktopMedia(a, src, true), true);
}

async function assertLocked({id, a, b, src}: Family): Promise<void> {
  const {projects, videos} = await library();
  assert.ok(projects.find(p => p.id === id)?.damage?.message);
  assert.deepEqual(videos.filter(v => v.projectId === id).map(v => v.id).sort(), [a, b].sort());
  const refused = async (route: string, body?: unknown): Promise<void> =>
    assert.equal((await call(route, body)).status, 423, route);
  await refused('desktop/projects/' + id + '/media');
  await refused('desktop/videos', {projectId: id, title: 'New', mediaIds: []});
  for (const video of [a, b]) {
    await refused('project/' + video + '/probe');
    await assert.rejects(allowDesktopMedia(video, src, true));
    await assert.rejects(allowDesktopMedia(video, src, false));
    await assert.rejects(allowDesktopMedia(video, 'out/final.mp4', false));
    await assert.rejects(videoMedia(video));
    await assert.rejects(startDesktopRender(video, cut(src), () => {}, {revision: '0'.repeat(12), options: {}}));
  }
  await assert.rejects(importDesktopMedia(id, 'More.mp4', Readable.from([sample])));
  const message = {project: a, turn: 't', conversation: 'c', message: 'hi', base: 'x'};
  assert.notEqual((await call('desktop/requests', message)).status, 200);
}

const damages: Record<string, (p: Family) => Promise<void>> = {
  'zero-byte edit.json': ({a}) => write(a, 'edit.json', ''),
  'zero-byte history': ({a}) => write(a, newer, ''),
  'truncated named cut': ({a, src}) => write(a, named, JSON.stringify({name: 'Final', edit: cut(src)}).slice(0, -9)),
  'history with an unreadable shot': ({a, src}) => write(a, newer, {...cut(src), clips: [null]}),
  'missing edit.json with no saved version': async ({a}) => {
    await fs.rm(file(a, 'edit.json'));
    await fs.rm(file(a, '.studio/history'), {recursive: true});
  },
  'missing video folder': ({a}) => fs.rm(file(a, ''), {recursive: true}),
  'zero-byte protections': async ({id, a, src}) => {
    await registerSourcePrivacy(a, cut(src, {blur: [box]}));
    await write(id, '.studio/protection.json', '');
  },
};
for (const [name, damage] of Object.entries(damages)) {
  test(name + ' closes only its own project, which stays listed', async () => {
    const [broken, healthy] = [await family(), await family()];
    await damage(broken);
    await reopen();
    await assertLocked(broken);
    await assertOpen(healthy);
  });
}

test('a mask lost with edit.json keeps sibling footage closed until the creator accepts an older version', async () => {
  const p = await family();
  // Written by another tool, and gone before Cue could register it. No surviving version mentions the mask.
  await write(p.a, 'edit.json', cut(p.src, {blur: [box]}));
  await fs.rm(file(p.a, 'edit.json'));
  await reopen();
  await assertLocked(p);
  const [offer] = (await recovery(p.id)).videos;
  assert.deepEqual([offer.action, offer.masksUncertain], ['restore', true]);
  assert.deepEqual(offer.files, [{path: 'edit.json', problem: 'missing'}]);
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token})).status, 400);
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true})).status, 200);
  assert.equal(await read(p.a, 'edit.json'), await read(p.a, older));
  await assertOpen(p);
  const patch = await fetch(base + 'desktop/projects/' + p.id, {
    method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: '{"title":"Renamed"}',
  });
  assert.equal(patch.status, 200);
  const manifest = JSON.parse(await read(p.id, '.studio/library.json'));
  assert.deepEqual(manifest.videos.map((v: DesktopVideo) => v.id), [p.a, p.b]);
  assert.equal(JSON.stringify(manifest).includes('damage'), false);
});

test('a recovery interrupted before it publishes the cut stays closed and can be repeated', async t => {
  const p = await family();
  await write(p.a, 'edit.json', '{');
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  const writeFile = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
    if (args[0] === file(p.a, 'edit.json')) throw Object.assign(new Error('Disk error at ' + args[0]), {code: 'EIO'});
    return writeFile(...args);
  });
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true})).status, 500);
  mock.mock.restore();
  await assertLocked(p);
  assert.deepEqual(await preserved(p.a), ['{']);
  assert.deepEqual(await temporary(p.a), []);
  const [again] = (await recovery(p.id)).videos;
  assert.equal((await recover(p.id, {videoId: p.a, token: again.token, acceptUnverifiedMasks: true})).status, 200);
  await assertOpen(p);
});

// Runs once, just before or just after the damaged cut is moved aside.
function duringMove(t: TestContext, id: string, when: 'before' | 'after', act: () => Promise<void>): void {
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (from !== file(id, 'edit.json')) return rename(from, to);
    mock.mock.restore();
    if (when === 'before') await act();
    await rename(from, to);
    if (when === 'after') await act();
  });
}

for (const when of ['before', 'after'] as const) {
  test('a valid cut saved by another tool just ' + when + ' the damaged one moves is never replaced', async t => {
    const p = await family();
    await write(p.a, 'edit.json', '{');
    await reopen();
    const [offer] = (await recovery(p.id)).videos;
    const external = JSON.stringify({...cut(p.src, {out: 0.7}), notes: 'theirs'});
    duringMove(t, p.a, when, () => write(p.a, 'edit.json', external));
    const refused = await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true});
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.equal(await read(p.a, 'edit.json'), external);
    assert.deepEqual(await preserved(p.a), when === 'after' ? ['{'] : []);
    assert.deepEqual(await temporary(p.a), []);
    await assertOpen(p); // the check that follows reads their cut
  });
}

test('a second save while the first is put back keeps both', async t => {
  const p = await family();
  await write(p.a, 'edit.json', '{');
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  const [first, second] = [0.7, 0.8].map(out => JSON.stringify(cut(p.src, {out})));
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (from !== file(p.a, 'edit.json')) return rename(from, to);
    mock.mock.restore();
    await write(p.a, 'edit.json', first);
    await rename(from, to);
    await write(p.a, 'edit.json', second);
  });
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true})).status, 409);
  assert.equal(await read(p.a, 'edit.json'), second);
  assert.deepEqual(await preserved(p.a), [first]);
});

test('a named cut replaced while it is set aside goes back', async t => {
  const p = await family();
  await write(p.a, named, '{');
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  const healthy = JSON.stringify({name: 'Final', edit: cut(p.src)});
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (from === file(p.a, named)) {
      mock.mock.restore();
      await write(p.a, named, healthy);
    }
    return rename(from, to);
  });
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true})).status, 409);
  assert.equal(await read(p.a, named), healthy);
  assert.deepEqual(await preserved(p.a), []);
});

// Everything in a folder, to prove that a check or a refusal changed nothing.
async function contents(id: string): Promise<Record<string, string>> {
  const files = (await fs.readdir(file(id, ''), {recursive: true, withFileTypes: true})).filter(entry => entry.isFile());
  return Object.fromEntries(await Promise.all(files.map(async entry => {
    const full = path.join(entry.parentPath, entry.name);
    return [path.relative(file(id, ''), full), await fs.readFile(full, 'base64')] as const;
  })));
}

for (const whose of ['a sibling', 'another project'] as const) {
  test('a missing video folder replaced with the backup of ' + whose + ' stays closed, unread and unchanged', async () => {
    const [p, other] = [await family(), await family()];
    const wrong = whose === 'a sibling' ? p.b : other.b;
    // Its own masks and damage must be neither registered here nor offered for repair.
    await write(wrong, newer, cut(p.src, {blur: [box]}));
    await reopen();
    const backup = path.join(root, 'backup-' + p.a);
    await write(p.a, 'edit.json', '{');
    const [offer] = (await recovery(p.id)).videos;
    await fs.rename(file(p.a, ''), backup);
    assert.deepEqual((await recovery(p.id)).videos, []);
    await fs.cp(file(wrong, ''), file(p.a, ''), {recursive: true});
    await write(p.a, 'edit.json', '');
    const [swapped, project] = [await contents(p.a), await contents(p.id)];
    for (const body of [undefined, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true}]) {
      const {status, data} = await call('desktop/projects/' + p.id + '/recovery', body);
      assert.equal(status, body ? 409 : 200);
      if (!body) assert.deepEqual([data.videos, !!data.damage], [[], true]);
      assert.doesNotMatch(JSON.stringify(data), /1700000000|edit\.json/);
      await assertLocked(p);
    }
    assert.deepEqual(await contents(p.a), swapped);
    assert.deepEqual(await contents(p.id), project, 'its masks are not this project’s');

    await fs.rm(file(p.a, ''), {recursive: true});
    await fs.rename(backup, file(p.a, ''));
    const [again] = (await recovery(p.id)).videos;
    assert.equal((await recover(p.id, {videoId: p.a, token: again.token, acceptUnverifiedMasks: true})).status, 200);
    await assertOpen(p);
  });
}

test('recovery restores the latest complete version only on request, keeps the damaged bytes and every mask', async () => {
  const p = await family();
  const latest = JSON.stringify({...cut(p.src, {blur: [box]}), unknownField: 'kept'});
  await write(p.a, newer, latest);
  await write(p.a, '.studio/history/edit-1700000000009.json', '{"version":2');
  await write(p.a, 'edit.json', '');
  await reopen();
  await assertLocked(p);
  const {damage, videos: [offer, ...others]} = await recovery(p.id);
  assert.ok(damage);
  assert.deepEqual(others, []);
  assert.equal(offer.id, p.a);
  assert.equal(offer.action, 'restore');
  assert.equal(offer.masksUncertain, true);
  assert.deepEqual(offer.files, [
    {path: 'edit.json', problem: 'damaged'}, {path: '.studio/history/edit-1700000000009.json', problem: 'damaged'},
  ]);
  assert.deepEqual([offer.revision?.stamp, offer.revision?.kind, offer.revision?.clips], [1700000000002, 'history', 1]);
  assert.equal(await read(p.a, 'edit.json'), '', 'an offer changes nothing');

  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token})).status, 400);
  assert.equal((await recover(p.id, {videoId: p.a, token: 'stale', acceptUnverifiedMasks: true})).status, 409);
  assert.equal(await read(p.a, 'edit.json'), '');
  const done = await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true});
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.deepEqual(done.data, {projectId: p.id, videos: []});
  assert.equal(await read(p.a, 'edit.json'), latest);
  assert.deepEqual(await preserved(p.a), ['', '{"version":2']);
  await ok('project/' + p.b + '/probe');
  await assert.rejects(publishWithSourcePrivacy(p.b, cut(p.src), () => assert.fail('published')), /protected footage/);
  await reopen();
  assert.equal((await library()).projects.find(row => row.id === p.id)?.damage, undefined);
});

for (const [name, partial] of [
  ['lost comment', {comments: [{id:'one', text:'Keep'}, {id:'two'}]}],
  ['malformed comment list', {comments: {id:'one', text:'Keep'}}],
  ['malformed sound list', {sounds: {src:'chime'}}],
] as const) {
  test('recovery skips an incomplete backup with a ' + name + ' and keeps its bytes', async () => {
    const p = await family();
    const complete = {...cut(p.src), comments: [{id:'one', text:'Cut on the beat'}]};
    await write(p.a, older, complete);
    const broken = JSON.stringify({...cut(p.src), ...partial});
    await write(p.a, newer, broken);
    await write(p.a, 'edit.json', '{');
    const {videos:[offer]} = await recovery(p.id);
    assert.equal(offer.revision?.stamp, 1700000000001);
    const result = await recover(p.id, {videoId:p.a, token:offer.token, acceptUnverifiedMasks:true});
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(await read(p.a, 'edit.json')), complete);
    assert.equal(await read(p.a, newer), broken);
  });
}

test('masks still readable in a damaged version are registered from its preserved copy, also after a restart', async () => {
  const p = await family();
  await write(p.a, newer, {...cut(p.src), clips: [null, {...cut(p.src).clips[0], blur: [box, {...box, from: 5, to: 2}]}]});
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  assert.equal(offer.action, 'set-aside');
  const before = await read(p.a, 'edit.json');
  assert.equal((await recover(p.id, {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true})).status, 200);
  assert.equal(await read(p.a, 'edit.json'), before);
  assert.equal((await sourcePrivacyRules(p.b)).length, 1);
  await assert.rejects(allowDesktopMedia(p.b, 'raw/none.mp4', false));
  assert.equal(await allowDesktopMedia(p.b, p.src, false), false);
  // As if Cue had quit between setting the file aside and saving its masks.
  await fs.rm(file(p.id, '.studio/protection.json'));
  const {stdout} = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import express from 'express';
    const {registerDesktopRoutes} = await import('./server/desktopRoutes.ts');
    const {sourcePrivacyRules} = await import('./server/sourcePrivacy.ts');
    await registerDesktopRoutes(express());
    console.log((await sourcePrivacyRules('${p.b}')).length);
    process.exit(0);
  `]);
  assert.equal(stdout.trim().split('\n').at(-1), '1');
  await write(p.id, '.studio/protection.json', '');
});

test('each broken video needs its own recovery before the project opens', async () => {
  const p = await family();
  await write(p.a, 'edit.json', '');
  await write(p.b, newer, '');
  await reopen();
  const offers = (await recovery(p.id)).videos;
  const offer = (id: string) => offers.find(v => v.id === id)!;
  assert.deepEqual([offer(p.a).action, offer(p.b).action], ['restore', 'set-aside']);
  const accept = (id: string) => recover(p.id, {videoId: id, token: offer(id).token, acceptUnverifiedMasks: true});
  const first = await accept(p.a);
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.videos.map((v: {id: string}) => v.id), [p.b]);
  await assertLocked(p);
  assert.equal((await accept(p.b)).status, 200);
  await assertOpen(p);
});

test('a full disk during recovery leaves the project closed and the damaged file in place', async t => {
  const p = await family();
  await write(p.a, 'edit.json', '{');
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  const body = {videoId: p.a, token: offer.token, acceptUnverifiedMasks: true};
  const writeFile = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
    if (String(args[0]).startsWith(file(p.a, ''))) throw Object.assign(new Error('Disk full at ' + args[0]), {code: 'ENOSPC'});
    return writeFile(...args);
  });
  const failed = await recover(p.id, body);
  assert.equal(failed.status, 500);
  assert.equal(JSON.stringify(failed.data).includes(root), false);
  assert.equal(await read(p.a, 'edit.json'), '{');
  await assertLocked(p);
  mock.mock.restore();
  assert.equal((await recover(p.id, body)).status, 200);
  await assertOpen(p);
});

test('nothing is offered without a complete version, for unverified protections, or for linked files', async () => {
  const [empty, ledger, linked] = [await family(), await family(), await family()];
  await write(empty.a, 'edit.json', '');
  await write(empty.a, older, {...cut(empty.src), sounds: [{id: 's1', src: 'unknown'}]});
  await damages['zero-byte protections'](ledger);
  await fs.symlink(file(linked.b, 'edit.json'), file(linked.a, newer));
  await reopen();
  const {videos: [offer]} = await recovery(empty.id);
  assert.deepEqual([offer.action, offer.revision], [null, undefined]);
  assert.notEqual((await recover(empty.id, {videoId: empty.a, token: offer.token, acceptUnverifiedMasks: true})).status, 200);
  for (const p of [ledger, linked]) {
    const report = await recovery(p.id);
    assert.ok(report.damage);
    assert.deepEqual(report.videos, []);
    await assertLocked(p);
  }
  assert.equal(await read(ledger.id, '.studio/protection.json'), '');
  await fs.rm(file(linked.a, newer));
  assert.equal((await recovery(linked.id)).damage, undefined, 'checking again opens a repaired project');
  await assertOpen(linked);
});

const reviewDraft = (p: Family, body: unknown) => call('desktop/projects/' + p.id + '/recovery/draft', body);
type DraftCase = {p: Family; edit: EditDoc; token: string; receipt: string};
// The cut and every saved version are gone, and a draft with one mask was reviewed.
async function lostCutWithDraft(): Promise<DraftCase> {
  const p = await family();
  await fs.rm(file(p.a, 'edit.json'));
  await fs.rm(file(p.a, '.studio/history'), {recursive: true});
  await reopen();
  const [{action, token}] = (await recovery(p.id)).videos;
  assert.equal(action, null);
  const edit = {...cut(p.src, {out: 0.8, blur: [box]}), notes: 'draft'};
  const {status, data} = await reviewDraft(p, {videoId: p.a, token, draft: {project: p.a, edit}});
  assert.equal(status, 200, JSON.stringify(data));
  const {receipt, ...offer} = data;
  assert.deepEqual(offer, {videoId: p.a, token, clips: 1, texts: 0, seconds: 0.8, masks: 1});
  return {p, edit, token, receipt};
}

test('a reviewed draft is written only once confirmed, and its masks protect sibling videos', async () => {
  const {p, edit, token, receipt} = await lostCutWithDraft();
  await assert.rejects(read(p.a, 'edit.json'), 'a review writes nothing');
  await assertLocked(p);
  const done = await recover(p.id, {videoId: p.a, token, draftReceipt: receipt, acceptUnverifiedMasks: true});
  assert.deepEqual([done.status, done.data], [200, {projectId: p.id, videos: []}]);
  assert.deepEqual(JSON.parse(await read(p.a, 'edit.json')), edit);
  await ok('project/' + p.a + '/probe');
  assert.equal(await allowDesktopMedia(p.b, p.src, false), false);
  await assert.rejects(publishWithSourcePrivacy(p.b, cut(p.src), () => assert.fail('published')), /protected footage/);
});

const refusals: Record<string, (offer: DraftCase) => Promise<{status: number; body: Record<string, unknown>}>> = {
  'without mask consent': async ({token, receipt}) => ({status: 400, body: {token, draftReceipt: receipt, acceptUnverifiedMasks: undefined}}),
  'with a forged receipt': async ({token}) => ({status: 410, body: {token, draftReceipt: 'forged'}}),
  'without its receipt': async ({token}) => ({status: 422, body: {token}}),
  'that a later review replaced': async ({p, edit, token, receipt}) => {
    assert.equal((await reviewDraft(p, {videoId: p.a, token, draft: {project: p.a, edit}})).status, 200);
    return {status: 410, body: {token, draftReceipt: receipt}};
  },
  'with a receipt from another video': async ({token}) => ({status: 410, body: {token, draftReceipt: (await lostCutWithDraft()).receipt}}),
  'reviewed before the files changed': async ({p, receipt}) => {
    await write(p.a, 'edit.json', '{');
    return {status: 410, body: {token: (await recovery(p.id)).videos[0].token, draftReceipt: receipt}};
  },
};
for (const [name, prepare] of Object.entries(refusals)) {
  test('a draft ' + name + ' is not restored', async () => {
    const offer = await lostCutWithDraft();
    const {status, body} = await prepare(offer);
    const before = await contents(offer.p.a);
    const refused = await recover(offer.p.id, {videoId: offer.p.a, acceptUnverifiedMasks: true, ...body});
    assert.equal(refused.status, status, JSON.stringify(refused.data));
    assert.deepEqual(await contents(offer.p.a), before);
    await assertLocked(offer.p);
  });
}

test('a draft receipt works once', async t => {
  const {p, token, receipt} = await lostCutWithDraft();
  const body = {videoId: p.a, token, draftReceipt: receipt, acceptUnverifiedMasks: true};
  const writeFile = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
    if (String(args[0]).startsWith(file(p.a, ''))) throw Object.assign(new Error('Disk full'), {code: 'ENOSPC'});
    return writeFile(...args);
  });
  assert.equal((await recover(p.id, body)).status, 500);
  mock.mock.restore();
  assert.equal((await recover(p.id, body)).status, 410);
  await assertLocked(p);
});

test('a reviewed draft expires', async t => {
  const {p, token, receipt} = await lostCutWithDraft();
  const later = Date.now() + 16 * 60_000;
  t.mock.method(Date, 'now', () => later);
  assert.equal((await recover(p.id, {videoId: p.a, token, draftReceipt: receipt, acceptUnverifiedMasks: true})).status, 410);
});

test('only the last few reviewed drafts are kept', async () => {
  const offers: DraftCase[] = [];
  for (let i = 0; i < 5; i++) offers.push(await lostCutWithDraft());
  const restore = async ({p, token, receipt}: DraftCase): Promise<number> =>
    (await recover(p.id, {videoId: p.a, token, draftReceipt: receipt, acceptUnverifiedMasks: true})).status;
  assert.equal(await restore(offers[0]), 410);
  assert.equal(await restore(offers[1]), 200);
});

test('a draft half written to disk can be reviewed and restored again', async () => {
  const {p, edit} = await lostCutWithDraft();
  await write(p.a, 'edit.json', JSON.stringify(edit).slice(0, 40));
  const [{token}] = (await recovery(p.id)).videos;
  const {data} = await reviewDraft(p, {videoId: p.a, token, draft: {project: p.a, edit}});
  assert.equal((await recover(p.id, {videoId: p.a, token, draftReceipt: data.receipt, acceptUnverifiedMasks: true})).status, 200);
  assert.deepEqual(JSON.parse(await read(p.a, 'edit.json')), edit);
});

test('an interrupted draft restore never opens a browser project as unused footage', async t => {
  const id = 'browser-cut';
  await write(id, 'edit.json', '{');
  await fs.mkdir(file(id, 'raw'));
  await fs.writeFile(file(id, 'raw/Take.mp4'), sample);
  await reopen();
  const draft = {project: id, edit: cut('raw/Take.mp4')};
  const restore = async () => {
    const [{token}] = (await recovery(id)).videos;
    const {receipt} = await ok<{receipt: string}>('desktop/projects/' + id + '/recovery/draft', {videoId: id, token, draft});
    return recover(id, {videoId: id, token, draftReceipt: receipt, acceptUnverifiedMasks: true});
  };
  const writeFile = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
    if (args[0] === file(id, 'edit.json')) throw Object.assign(new Error('Disk error'), {code: 'EIO'});
    return writeFile(...args);
  });
  assert.equal((await restore()).status, 500);
  mock.mock.restore();
  await reopen();
  const {projects, videos} = await library();
  assert.ok(projects.find(row => row.id === id)?.damage);
  assert.ok(videos.find(row => row.id === id)?.damage);
  assert.equal((await restore()).status, 200);
  assert.deepEqual(JSON.parse(await read(id, 'edit.json')), draft.edit);
  await ok('project/' + id + '/probe');
});

test('a cut another tool saves while a draft is restored is kept', async t => {
  const {p, token, receipt} = await lostCutWithDraft();
  const external = JSON.stringify(cut(p.src));
  const writeFile = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
    if (args[0] === file(p.a, 'edit.json')) {
      mock.mock.restore();
      await writeFile(args[0], external);
    }
    return writeFile(...args);
  });
  assert.equal((await recover(p.id, {videoId: p.a, token, draftReceipt: receipt, acceptUnverifiedMasks: true})).status, 409);
  assert.equal(await read(p.a, 'edit.json'), external);
});

test('only a complete draft of this video, using its own recordings, is offered', async () => {
  const {p, edit, token} = await lostCutWithDraft();
  const check = async (body: object, status: number): Promise<void> => {
    const refused = await reviewDraft(p, {videoId: p.a, token, draft: {project: p.a, edit}, ...body});
    assert.equal(refused.status, status, JSON.stringify([body, refused.data]));
    assert.equal(refused.data.receipt, undefined);
  };
  await check({draft: {project: p.b, edit}}, 400);
  await check({draft: {project: p.a, edit, more: 1}}, 400);
  await check({videoId: p.b, draft: {project: p.b, edit}}, 400); // healthy: nothing to recover
  await check({token: 'stale'}, 409);
  for (const src of [p.spare, 'raw/unknown.mp4', '../' + p.b + '/raw/Take.mp4', 'proxies/Take.mp4']) {
    await check({draft: {project: p.a, edit: cut(src)}}, 422);
  }
  for (const bad of [null, {}, {...edit, clips: [null]}, {...edit, clips: [{...edit.clips[0], blur: [{...box, w: 'wide'}]}]},
    {...edit, sounds: [{id: 's1', src: 'unknown'}]}]) {
    await check({draft: {project: p.a, edit: bad}}, 422);
  }
});

test('a draft is refused while a complete saved version exists or the folder is another video’s', async () => {
  const p = await family();
  await write(p.a, 'edit.json', '');
  await reopen();
  const [offer] = (await recovery(p.id)).videos;
  const body = {videoId: p.a, token: offer.token, draft: {project: p.a, edit: cut(p.src)}};
  assert.equal((await reviewDraft(p, body)).status, 400);
  const lost = await lostCutWithDraft();
  await fs.rm(file(lost.p.a, ''), {recursive: true});
  await fs.cp(file(lost.p.b, ''), file(lost.p.a, ''), {recursive: true});
  assert.equal((await reviewDraft(lost.p, {videoId: lost.p.a, token: lost.token, draft: {project: lost.p.a, edit: lost.edit}})).status, 409);
  await fs.rm(file(lost.p.a, ''), {recursive: true}); // the next launch would refuse the whole project
});

test('damage while Cue is open closes the project on the next check', async () => {
  const p = await family();
  await reopen();
  await assertOpen(p);
  await write(p.a, 'edit.json', '');
  assert.ok((await recovery(p.id)).damage);
  await assertLocked(p);
});

test('a failed manifest is reported without access, and browser folders with footage only stay open', async () => {
  const p = await family();
  await write(p.id, '.studio/library.json', '');
  await write('footage-only', 'raw/Take.mp4', '');
  await fs.writeFile(file('footage-only', 'raw/Take.mp4'), sample);
  await write('lost-cut', older, cut('raw/Take.mp4'));
  await fs.mkdir(file('lost-cut', 'raw'));
  await reopen();
  const {projects, videos, unavailable} = await library();
  assert.deepEqual(unavailable?.map(row => row.id), [p.id]);
  assert.equal(projects.some(row => row.id === p.id) || videos.some(v => v.projectId === p.id), false);
  assert.equal((await call('desktop/projects/' + p.id + '/recovery')).status, 400);
  assert.equal(videos.find(v => v.id === 'footage-only')?.damage, undefined);
  assert.ok(videos.find(v => v.id === 'lost-cut')?.damage);
  assert.ok(projects.find(row => row.id === 'lost-cut')?.damage);
  assert.equal(projects.find(row => row.id === 'footage-only')?.damage, undefined);
  await initializeDesktopLibrary();
});
