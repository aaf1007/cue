import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test} from 'node:test';
import express from 'express';
import type {DesktopMedia, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {RecordingUsage, RemovalBlocker, RemovedRecording} from '../shared/desktopRemoval.ts';
import type {Clip, EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-removal-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state')});
const {VIDEOS} = await import('../server/paths.ts');
const {desktopLibrary, importDesktopMedia, initializeDesktopLibrary, registerDesktopLibrary} = await import('../server/desktopLibrary.ts');
const {registerDesktopRemoval, removedRecordingFile} = await import('../server/desktopRemoval.ts');
const {allowDesktopMedia} = await import('../server/desktopRoutes.ts');
const {withProjectWrite} = await import('../server/desktopWrites.ts');
const {registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');
const {runRender} = await import('../server/renderJobs.ts');

// Browser-era projects opened in place. Their recordings have no digest from an import.
const legacyIds = ['demo', 'demo-rollback'];
for (const id of legacyIds) {
  await fs.mkdir(path.join(VIDEOS, id, 'raw'), {recursive: true});
  await fs.writeFile(path.join(VIDEOS, id, 'raw/Old.mp4'), 'synthetic ' + id);
}
const app = express();
app.use(express.json());
await registerDesktopLibrary(app);
registerDesktopRemoval(app);
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/desktop/';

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
  '-c:v', 'libx264', '-threads', '1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
const file = (id: string, rel: string): string => path.join(VIDEOS, id, rel);
const exists = (target: string): Promise<boolean> => fs.lstat(target).then(() => true, () => false);
const cut = (src?: string, clip: Partial<Clip> = {}): EditDoc => ({
  version: 2, fps: 30, width: 1080, height: 1920, texts: [], clips: src ? [{id: 'c1', src, in: 0, out: 1, ...clip}] : [],
});
async function write(id: string, rel: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file(id, rel)), {recursive: true});
  await fs.writeFile(file(id, rel), typeof data === 'string' ? data : JSON.stringify(data));
}
const history = '.studio/history/edit-1700000000001.json';
const named = '.studio/kept/cut-1700000000002.json';

type Family = {id: string; a: string; b: string; src: string; mediaId: string};
async function family(): Promise<Family> {
  const {id} = await ok<{id: string}>('projects', {title: 'Off Script'});
  const {src, mediaId} = await importDesktopMedia(id, 'Take.mp4', Readable.from([sample]));
  const video = async (title: string, mediaIds: string[]): Promise<string> =>
    (await ok<DesktopVideo>('videos', {projectId: id, title, mediaIds})).id;
  return {id, a: await video('First users', [mediaId]), b: await video('Why she quit', []), src, mediaId};
}
type Target = Pick<Family, 'id' | 'mediaId'>;
const usage = ({id, mediaId}: Target): Promise<RecordingUsage> => ok(`projects/${id}/media/${mediaId}/usage`);
const remove = ({id, mediaId}: Target, body: unknown) => call(`projects/${id}/media/${mediaId}/remove`, body);
const restore = ({id, mediaId}: Target) => call(`projects/${id}/removed/${mediaId}/restore`, {});
const removed = (id: string): Promise<RemovedRecording[]> => ok(`projects/${id}/removed`);
const media = (id: string): Promise<DesktopMedia[]> => ok(`projects/${id}/media`);
const staged = ({id, mediaId}: Target, name = 'Take.mp4'): string => file(id, 'removed/' + mediaId + '/' + name);
const selection = async (id: string): Promise<string[] | undefined> =>
  (await desktopLibrary()).videos.find(video => video.id === id)?.mediaIds;

async function assertBlocked(target: Family, blocker: RemovalBlocker): Promise<RecordingUsage> {
  const review = await usage(target);
  assert.ok(review.blockers.includes(blocker), JSON.stringify(review));
  const {status} = await remove(target, {token: review.token, detachVideoIds: review.detachVideoIds});
  assert.equal(status, 409);
  assert.equal((await fs.lstat(file(target.id, target.src))).isSymbolicLink() || await exists(file(target.id, target.src)), true);
  assert.equal(await exists(staged(target)), false);
  return review;
}

test('a recording only selected is removed after its exact list is confirmed, and comes back whole', async () => {
  const p = await family();
  await write(p.id, 'proxies/Take.mp4', 'preview');
  const review = await usage(p);
  assert.deepEqual([review.filename, review.size, review.blockers, review.detachVideoIds], ['Take.mp4', sample.length, [], [p.a]]);
  assert.deepEqual(review.videos.map(video => [video.id, video.title, video.selected, video.current]), [[p.a, 'First users', true, false]]);

  const {status, data} = await remove(p, {token: review.token, detachVideoIds: [p.a]});
  assert.equal(status, 200, JSON.stringify(data));
  assert.deepEqual(await media(p.id), []);
  assert.deepEqual(await selection(p.a), []);
  assert.deepEqual(await fs.readFile(staged(p)), sample);
  assert.equal(await exists(file(p.id, p.src)), false);
  assert.equal(await fs.readFile(file(p.id, 'proxies/Take.mp4'), 'utf8'), 'preview');
  assert.equal(await removedRecordingFile(p.id, p.mediaId), staged(p));
  assert.equal(await allowDesktopMedia(p.a, `removed/${p.mediaId}/Take.mp4`, true).catch(() => false), false);

  await initializeDesktopLibrary();
  const [row] = await removed(p.id);
  assert.deepEqual([row.mediaId, row.filename, row.size, row.available], [p.mediaId, 'Take.mp4', sample.length, true]);
  assert.equal((await restore(p)).status, 200);
  const [back] = await media(p.id);
  assert.deepEqual([back.id, back.src, back.missing], [p.mediaId, p.src, undefined]);
  assert.deepEqual(await selection(p.a), [p.mediaId]);
  assert.deepEqual(await removed(p.id), []);
  assert.equal(await exists(file(p.id, 'removed/' + p.mediaId)), false);
});

const other = '.studio/turns/turn-1234';
const uses: Record<string, [rel: string, saved: (src: string) => unknown, found: Partial<RecordingUsage['videos'][number]>]> = {
  'the current cut': ['edit.json', src => cut(src), {current: true}],
  'the same file spelled differently': ['edit.json', src => cut(src.replace('Take', 'TAKE')), {current: true}],
  'an automatic version': [history, src => cut(src), {versions: 1}],
  'a named cut': [named, src => ({name: 'Final', edit: cut(src)}), {named: ['Final']}],
  'a cut from before an agent change': [other + '.json', src => cut(src), {chats: 1}],
  'a cut an agent proposed': [other + '.after.json', src => cut(src), {chats: 1}],
};
for (const [name, [rel, saved, found]] of Object.entries(uses)) {
  test(name + ' keeps the recording, even in a video that no longer selects it', async () => {
    const p = await family();
    await write(p.b, rel, saved(p.src));
    const review = await assertBlocked(p, 'in-use');
    const affected = review.videos.find(video => video.id === p.b);
    assert.deepEqual({...affected, ...found}, affected);
    assert.deepEqual(await selection(p.a), [p.mediaId]);
  });
}

const damages: Record<string, (p: Family) => Promise<void>> = {
  'a damaged current cut': p => write(p.b, 'edit.json', '{'),
  'a missing current cut': p => fs.rm(file(p.b, 'edit.json')),
  'a zero-byte version': p => write(p.b, history, ''),
  'a version with an unreadable shot': p => write(p.b, history, {...cut(), clips: [null]}),
  'a shot from outside the recordings': p => write(p.b, history, cut('proxies/Take.mp4')),
  'a truncated named cut': p => write(p.b, named, {name: 'Final'}),
  'an unknown file among the versions': p => write(p.b, '.studio/history/edit-1700000000001 copy.json', cut()),
  'a folder in place of a version': async p => void await fs.mkdir(file(p.b, history), {recursive: true}),
  'a linked version': async p => {
    await write(p.b, 'elsewhere.json', cut());
    await fs.mkdir(path.dirname(file(p.b, history)), {recursive: true});
    await fs.symlink(file(p.b, 'elsewhere.json'), file(p.b, history));
  },
  'an unreadable cut set aside by a recovery': p => write(p.b, '.studio/damaged/edit.json.1234', '{'),
  'a set-aside cut that used the recording': p => write(p.b, '.studio/damaged/edit.json.1234', cut(p.src)),
};
for (const [name, damage] of Object.entries(damages)) {
  test(name + ' stops removal', async () => {
    const p = await family();
    await damage(p);
    const review = await assertBlocked(p, 'unverified');
    assert.equal(review.videos.find(video => video.id === p.b)?.unverified.length, 1);
  });
}

test('Finder metadata, interrupted writes and cuts of other footage do not stop removal', async () => {
  const p = await family();
  await write(p.b, '.studio/history/.DS_Store', 'x');
  await write(p.b, history + '.123e4567-e89b-42d3-a456-426614174000.tmp', '{');
  await write(p.b, '.studio/kept/.keep-123e4567-e89b-42d3-a456-426614174000.tmp', '{');
  await write(p.b, history, cut('raw/Other.mp4'));
  assert.deepEqual((await usage(p)).blockers, []);
});

test('masked footage and its identical copies stay with the project', async () => {
  const p = await family();
  await registerSourcePrivacy(p.a, cut(p.src, {blur: [{x: 0.1, y: 0.2, w: 0.4, h: 0.3}]}));
  await assertBlocked(p, 'protected');
});

test('a mask or an export that arrives after the review stops the removal', async () => {
  const p = await family();
  const {token, detachVideoIds} = await usage(p);
  let finish!: () => void;
  const {status: job} = runRender(p.b, () => new Promise(resolve => { finish = () => resolve('out/done.mp4'); }), () => {});
  assert.equal((await remove(p, {token, detachVideoIds})).status, 409);
  await assertBlocked(p, 'exporting');
  assert.ok(job.id);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  await registerSourcePrivacy(p.a, cut(p.src, {blur: [{x: 0.1, y: 0.2, w: 0.4, h: 0.3}]}));
  assert.equal((await remove(p, {token, detachVideoIds})).status, 409);
  assert.equal(await exists(file(p.id, p.src)), true);
});

const lateChanges: Record<string, (p: Family) => () => void> = {
  'an export': p => {
    let finish!: () => void;
    runRender(p.b, () => new Promise(resolve => { finish = () => resolve('out/done.mp4'); }), () => {});
    return () => finish();
  },
  'a mask': p => {
    void registerSourcePrivacy(p.a, cut(p.src, {blur: [{x: 0.1, y: 0.2, w: 0.4, h: 0.3}]}));
    return () => {};
  },
};
for (const [name, begin] of Object.entries(lateChanges)) {
  test(name + ' that begins between the review and the move still wins', async t => {
    const p = await family();
    const {token, detachVideoIds} = await usage(p);
    const {mkdir} = fs;
    let finish: (() => void) | undefined;
    const mocked = t.mock.method(fs, 'mkdir', async (target: string, options: object) => {
      if (target.includes('/removed/')) finish = begin(p);
      return mkdir(target, options);
    });
    const {status} = await remove(p, {token, detachVideoIds});
    mocked.mock.restore();
    assert.ok(finish, 'the change must begin after the review');
    finish();
    assert.equal(status, 409);
    assert.equal(await exists(file(p.id, p.src)), true);
    assert.equal(await exists(file(p.id, 'removed')), false);
    assert.deepEqual(await selection(p.a), [p.mediaId]);
  });
}

const swaps: Record<string, (source: string, elsewhere: string) => Promise<void>> = {
  'a symbolic link': async (source, elsewhere) => {
    await fs.rename(source, elsewhere);
    await fs.symlink(elsewhere, source);
  },
  'a hard link': (source, elsewhere) => fs.link(source, elsewhere),
  'a different file': source => fs.writeFile(source, 'someone else’s footage'),
};
for (const [name, swap] of Object.entries(swaps)) {
  test(name + ' in place of a recording is never moved', async () => {
    const p = await family();
    const elsewhere = path.join(root, p.id + '-original.mp4');
    await swap(file(p.id, p.src), elsewhere);
    await assertBlocked(p, 'unavailable');
    if (name !== 'a different file') assert.deepEqual(await fs.readFile(elsewhere), sample);
  });
}

test('removal needs the current review and exactly its list of videos', async () => {
  const p = await family();
  const {token} = await usage(p);
  for (const body of [{}, {token}, {token, detachVideoIds: p.a}, {token, detachVideoIds: [p.a], force: true}, {token: 1, detachVideoIds: [p.a]}]) {
    assert.equal((await remove(p, body)).status, 400, JSON.stringify(body));
  }
  for (const detachVideoIds of [[], [p.b], [p.a, p.b], [p.a, p.a]]) {
    assert.equal((await remove(p, {token, detachVideoIds})).status, 409);
  }
  assert.equal((await remove(p, {token: '0'.repeat(64), detachVideoIds: [p.a]})).status, 409);
  const {id: late} = await ok<DesktopVideo>('videos', {projectId: p.id, title: 'Late', mediaIds: [p.mediaId]});
  assert.equal((await remove(p, {token, detachVideoIds: [p.a]})).status, 409);
  assert.deepEqual(await selection(late), [p.mediaId]);
  assert.equal(await exists(file(p.id, p.src)), true);
  const stranger = await family();
  assert.equal((await call(`projects/${stranger.id}/media/${p.mediaId}/usage`)).status, 400);
  assert.equal((await call(`projects/${p.a}/media/${p.mediaId}/usage`)).status, 400);
});

test('a save already under way lands before removal checks the cuts', async () => {
  const p = await family();
  const {token, detachVideoIds} = await usage(p);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const saving = withProjectWrite(p.b, async () => {
    await held;
    await write(p.b, 'edit.json', cut(p.src));
  });
  const removing = remove(p, {token, detachVideoIds});
  release();
  await saving;
  assert.equal((await removing).status, 409);
  assert.equal(await exists(file(p.id, p.src)), true);
});

const isManifest = (target: unknown): boolean => String(target).endsWith('.studio/library.json');
const full = (): never => { throw Object.assign(new Error('No space at ' + root), {code: 'ENOSPC'}); };
const writeFails = (t: import('node:test').TestContext): {restore: () => void} => {
  const {rename} = fs;
  const mocked = t.mock.method(fs, 'rename', async (from: string, to: string) => isManifest(to) ? full() : rename(from, to));
  return {restore: () => mocked.mock.restore()};
};

test('a disk that fills up while saving puts the file back, both ways', async t => {
  const p = await family();
  const review = await usage(p);
  const body = {token: review.token, detachVideoIds: review.detachVideoIds};
  let failing = writeFails(t);
  const refused = await remove(p, body);
  failing.restore();
  assert.equal(refused.status, 500);
  assert.equal(refused.data.error.includes(root), false);
  assert.deepEqual(await fs.readFile(file(p.id, p.src)), sample);
  assert.equal((await media(p.id))[0].missing, undefined);
  assert.deepEqual(await selection(p.a), [p.mediaId]);

  const again = await usage(p);
  assert.equal((await remove(p, {token: again.token, detachVideoIds: [p.a]})).status, 200);
  failing = writeFails(t);
  assert.equal((await restore(p)).status, 500);
  failing.restore();
  assert.deepEqual(await fs.readFile(staged(p)), sample);
  assert.equal((await removed(p.id))[0].available, true);
  assert.equal((await restore(p)).status, 200);
});

test('quitting between the move and the save finishes on the side the library recorded', async () => {
  const p = await family();
  await fs.mkdir(path.dirname(staged(p)), {recursive: true});
  await fs.rename(file(p.id, p.src), staged(p));
  await initializeDesktopLibrary();
  assert.equal((await media(p.id))[0].missing, undefined);
  assert.equal(await exists(staged(p)), false);

  const {token, detachVideoIds} = await usage(p);
  assert.equal((await remove(p, {token, detachVideoIds})).status, 200);
  await fs.rename(staged(p), file(p.id, p.src));
  await initializeDesktopLibrary();
  assert.equal(await exists(file(p.id, p.src)), false);
  assert.equal((await removed(p.id))[0].available, true);
});

for (const state of ['active', 'removed'] as const) {
  test('startup never moves a different same-size file over a missing ' + state + ' recording', async () => {
    const p = await family();
    const raw = file(p.id, p.src);
    if (state === 'removed') {
      const {token, detachVideoIds} = await usage(p);
      assert.equal((await remove(p, {token, detachVideoIds})).status, 200);
    }
    const [missing, stray] = state === 'active' ? [raw, staged(p)] : [staged(p), raw];
    await fs.rename(missing, missing + '.backup');
    await fs.mkdir(path.dirname(stray), {recursive:true});
    const replacement = Buffer.alloc(sample.length, 97);
    await fs.writeFile(stray, replacement);
    const {ino} = await fs.stat(stray);
    await initializeDesktopLibrary();
    assert.equal(await exists(missing), false, 'Cue must not adopt an unrelated file');
    assert.equal((await fs.stat(stray)).ino, ino);
    assert.deepEqual(await fs.readFile(stray), replacement);
    assert.deepEqual(await fs.readFile(missing + '.backup'), sample);
  });
}

test('restoring two removals in either order preserves library order and each sibling’s own selection', async () => {
  for (const reverse of [false, true]) {
    const p = await family();
    const add = async (name: string): Promise<string> =>
      (await importDesktopMedia(p.id, name, Readable.from([sample]))).mediaId;
    const a = p.mediaId;
    const b = await add('Second.mp4');
    const c = await add('Third.mp4');
    const video = async (mediaIds: string[]): Promise<DesktopVideo> =>
      ok('videos', {projectId:p.id, title:'My story', mediaIds});
    const first = await video([a,b,c]);
    const second = await video([b,c,a]);
    const targets = [a,b].map(mediaId => ({id:p.id,mediaId}));
    for (const target of targets) {
      const {token, detachVideoIds} = await usage(target);
      assert.equal((await remove(target,{token, detachVideoIds})).status, 200);
    }
    await initializeDesktopLibrary();
    for (const target of reverse ? targets.reverse() : targets) assert.equal((await restore(target)).status, 200);
    assert.deepEqual(await selection(first.id), first.mediaIds);
    assert.deepEqual(await selection(second.id), second.mediaIds);
    assert.deepEqual((await media(p.id)).map(row => row.id), [a,b,c]);
  }
});

test('a browser-era recording without an import digest survives a failed removal and a restore', async t => {
  for (const id of legacyIds) {
    const [{id: mediaId}] = (await media(id));
    const target = {id, mediaId};
    if (id === 'demo-rollback') {
      const review = await usage(target);
      const {rename} = fs;
      let saves = 0; // The first records the digest. The second would record the removal.
      const mocked = t.mock.method(fs, 'rename', async (from: string, to: string) =>
        isManifest(to) && ++saves === 2 ? full() : rename(from, to));
      assert.equal((await remove(target, {token: review.token, detachVideoIds: review.detachVideoIds})).status, 500);
      mocked.mock.restore();
      assert.equal(saves, 2);
      await initializeDesktopLibrary();
      assert.notDeepEqual((await usage(target)).blockers, ['unavailable']);
    }
    const {token, detachVideoIds, blockers} = await usage(target);
    assert.deepEqual([blockers, detachVideoIds], [[], [id]]);
    assert.equal((await remove(target, {token, detachVideoIds})).status, 200);
    assert.equal(await exists(staged(target, 'Old.mp4')), true);
    assert.equal((await restore(target)).status, 200);
    assert.equal(await fs.readFile(file(id, 'raw/Old.mp4'), 'utf8'), 'synthetic ' + id);
    assert.deepEqual((await usage(target)).blockers, []);
  }
});

test('restore refuses an occupied path, a changed file and one no longer in the recovery folder', async () => {
  const p = await family();
  const {token, detachVideoIds} = await usage(p);
  assert.equal((await remove(p, {token, detachVideoIds})).status, 200);
  await fs.writeFile(file(p.id, p.src), 'occupied');
  assert.equal((await restore(p)).status, 400);
  assert.equal(await fs.readFile(file(p.id, p.src), 'utf8'), 'occupied');
  await fs.rm(file(p.id, p.src));

  await fs.rename(staged(p), staged(p) + '.away');
  assert.equal((await removed(p.id))[0].available, false);
  await assert.rejects(removedRecordingFile(p.id, p.mediaId));
  assert.equal((await restore(p)).status, 400);
  await fs.writeFile(staged(p), Buffer.alloc(sample.length));
  assert.equal((await removed(p.id))[0].available, false);
  await assert.rejects(removedRecordingFile(p.id,p.mediaId));
  assert.equal((await restore(p)).status, 400);
  await fs.rename(staged(p) + '.away', staged(p));
  assert.equal((await restore(p)).status, 200);
});

test('a copy masked while its twin was removed protects the twin when it returns', async () => {
  const p = await family();
  const {token, detachVideoIds} = await usage(p);
  assert.equal((await remove(p, {token, detachVideoIds})).status, 200);
  const twin = await importDesktopMedia(p.id, 'Twin.mp4', Readable.from([sample]));
  await registerSourcePrivacy(p.a, cut(twin.src, {blur: [{x: 0.1, y: 0.2, w: 0.4, h: 0.3}]}));
  assert.equal((await restore(p)).status, 200);
  assert.deepEqual((await usage(p)).blockers, ['protected']);
});

test('a removed name stays reserved, so other footage never inherits its privacy links', async () => {
  const p = await family();
  const {token, detachVideoIds} = await usage(p);
  assert.equal((await remove(p, {token, detachVideoIds})).status, 200);
  const next = await importDesktopMedia(p.id, 'take.mp4', Readable.from([sample]));
  assert.equal(next.src, 'raw/take-2.mp4');
});
