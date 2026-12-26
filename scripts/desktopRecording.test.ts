import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import disk from 'node:fs';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test, type TestContext} from 'node:test';
import express from 'express';
import type {DesktopProject, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-recording-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {STUDIO_REPO: root, CUE_DESKTOP_ROOT: root, STUDIO_STATE: path.join(root, 'state')});
const {projectPath} = await import('../server/paths.ts');
const {
  desktopMedia, importDesktopMedia, initializeDesktopLibrary, mediaById, registerDesktopLibrary, relinkDesktopMedia,
  requireDesktopSource, setDesktopDamage, videoMedia,
} = await import('../server/desktopLibrary.ts');
const {allowDesktopMedia, editorMedia, validateRecordingChanges} = await import('../server/desktopRoutes.ts');
const {editHash} = await import('../server/chat.ts');
const {keepCut} = await import('../server/keptCuts.ts');
const {startDesktopRender} = await import('../server/render.ts');
const {protectedSourceFor, registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');

const app = express();
app.use(express.json());
await registerDesktopLibrary(app);
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/desktop/';

async function api<T>(route: string, body: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(base + route, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}

const project = (): Promise<DesktopProject> => api('projects', {title: 'Off Script'});
const video = (projectId: string, mediaIds: string[] = []): Promise<DesktopVideo> => api('videos', {projectId, title: 'Cut', mediaIds});
const select = (id: string, mediaIds: string[]): Promise<DesktopVideo> => api('videos/' + id, {mediaIds}, 'PATCH');
const record = (color: string): Buffer => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=64x96:d=1:r=30`,
  '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
const [sample, second] = ['black', 'white'].map(record);
const different = Buffer.from(sample);
different[Math.floor(sample.length / 2)] ^= 1;
const upload = (id: string, name = 'A.mp4', bytes = sample) => importDesktopMedia(id, name, Readable.from([bytes]));
const relink = (id: string, mediaId: string, bytes: Buffer) => relinkDesktopMedia(id, mediaId, Readable.from([bytes]));
const manifestOf = async (id: string) => JSON.parse(await fs.readFile(projectPath(id, '.studio/library.json'), 'utf8'));

async function imported(): Promise<{projectId: string; mediaId: string; src: string; file: string}> {
  const {id: projectId} = await project();
  const {mediaId, src} = await upload(projectId);
  return {projectId, mediaId, src, file: projectPath(projectId, src)};
}

// Files opened to be read whole, so a repeated check can be told from a remembered one.
function countReads(t: TestContext, file: string): () => number {
  const open = fs.open;
  let reads = 0;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    if (args[0] === file && typeof args[1] === 'number') reads++;
    return open(...args);
  });
  return () => reads;
}

const changes: Record<string, (file: string) => Promise<unknown>> = {
  chmod: file => fs.chmod(file, 0o600),
  'Finder tag': async file => execFileSync('/usr/bin/xattr', ['-w', 'com.apple.metadata:_kMDItemUserTags', 'Red', file]),
  'restored backup': async file => {
    await fs.copyFile(file, file + '.backup');
    await fs.rename(file + '.backup', file);
    await fs.utimes(file, 1_700_000_000, 1_700_000_000);
  },
};
for (const [name, change] of Object.entries(changes)) {
  test(name + ' keeps the same recording available, before and after reopening', async () => {
    const {projectId, mediaId, src, file} = await imported();
    const cut = await video(projectId, [mediaId]);
    const before = await manifestOf(projectId);
    await change(file);
    await requireDesktopSource(cut.id, src);
    assert.deepEqual((await videoMedia(cut.id)).map(row => row.src), [src]);
    assert.equal((await mediaById(projectId, mediaId)).missing, undefined);
    await initializeDesktopLibrary();
    const {media: [stored]} = await manifestOf(projectId);
    assert.notEqual(stored.stamp, before.media[0].stamp);
    assert.deepEqual({...stored, stamp: ''}, {...before.media[0], stamp: ''});
    assert.equal((await mediaById(projectId, mediaId)).missing, undefined);
  });
}

test('same-size footage with other bytes stays missing and keeps its original proof', async t => {
  const {projectId, mediaId, src, file} = await imported();
  const before = await manifestOf(projectId);
  await fs.writeFile(file, different);
  const reads = countReads(t, file);
  for (let i = 0; i < 3; i++) {
    assert.equal((await mediaById(projectId, mediaId)).missing, true);
    await assert.rejects(requireDesktopSource(projectId, src), /unavailable/);
  }
  assert.equal(reads(), 1);
  await initializeDesktopLibrary();
  assert.deepEqual(await manifestOf(projectId), before);
});

test('simultaneous range requests read a touched recording once, and never write the library', async t => {
  const {projectId, src, file} = await imported();
  const before = await manifestOf(projectId);
  await fs.chmod(file, 0o600);
  const reads = countReads(t, file);
  await Promise.all(Array.from({length: 8}, () => requireDesktopSource(projectId, src)));
  assert.equal(reads(), 1);
  await initializeDesktopLibrary();
  assert.deepEqual(await manifestOf(projectId), before);
});

test('opening or choosing one recording never reads touched footage it does not use', async t => {
  const {projectId, mediaId, src} = await imported();
  const other = projectPath(projectId, (await upload(projectId, 'B.mp4', second)).src);
  const cut = await video(projectId, [mediaId]);
  await fs.chmod(other, 0o600);
  const reads = countReads(t, other);
  assert.deepEqual((await videoMedia(cut.id)).map(row => row.src), [src]);
  await select(cut.id, [mediaId]);
  assert.equal(reads(), 0);
});

test('selecting touched footage while others rename the project neither stalls nor loses a change', async () => {
  const {projectId, mediaId, file} = await imported();
  const cut = await video(projectId);
  await fs.chmod(file, 0o600);
  await Promise.all([
    desktopMedia(projectId), select(cut.id, [mediaId]), desktopMedia(projectId),
    api('projects/' + projectId, {title: 'Renamed'}, 'PATCH'), upload(cut.id, 'B.mp4', second),
  ]);
  await initializeDesktopLibrary();
  const saved = await manifestOf(projectId);
  assert.equal(saved.project.title, 'Renamed');
  assert.equal(saved.media.length, 2);
  assert.equal(saved.videos[0].mediaIds.length, 2);
  assert.ok((await desktopMedia(projectId)).every(row => !row.missing));
});

test('a full disk cannot hide a proven recording, delete it or damage the library', async t => {
  const {projectId, mediaId, file} = await imported();
  const before = await manifestOf(projectId);
  await fs.chmod(file, 0o600);
  const {rename} = fs;
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to.endsWith('library.json')) throw Object.assign(new Error('Disk full'), {code: 'ENOSPC'});
    return rename(from, to);
  });
  assert.equal((await mediaById(projectId, mediaId)).missing, undefined);
  assert.equal((await relink(projectId, mediaId, sample)).missing, undefined);
  await initializeDesktopLibrary();
  assert.deepEqual(await fs.readFile(file), sample);
  assert.deepEqual(await manifestOf(projectId), before);
});

for (const kind of ['symbolic', 'hard'] as const) {
  test(`identical bytes behind a ${kind} link are neither read nor accepted`, async t => {
    const {projectId, mediaId, src, file} = await imported();
    const outside = path.join(root, kind + '.mp4');
    await fs.writeFile(outside, sample);
    await fs.unlink(file);
    await (kind === 'hard' ? fs.link(outside, file) : fs.symlink(outside, file));
    const reads = countReads(t, file);
    await assert.rejects(requireDesktopSource(projectId, src));
    await assert.rejects(relink(projectId, mediaId, sample));
    assert.equal(reads(), 0);
    assert.deepEqual(await fs.readFile(outside), sample);
  });
}

test('a link swapped in after the path check is not followed', async t => {
  const {projectId, src, file} = await imported();
  const outside = path.join(root, 'swapped.mp4');
  await fs.writeFile(outside, sample);
  await fs.chmod(file, 0o600);
  const {open} = fs;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    if (args[0] === file) {
      disk.unlinkSync(file);
      disk.symlinkSync(outside, file);
    }
    return open(...args);
  });
  await assert.rejects(requireDesktopSource(projectId, src));
});

test('relinking a file already in place needs the original from both sides and rewrites nothing', async () => {
  const {projectId, mediaId, file} = await imported();
  await fs.chmod(file, 0o600);
  const {ino} = await fs.stat(file);
  await assert.rejects(relink(projectId, mediaId, different), /match/i);
  assert.equal((await relink(projectId, mediaId, sample)).id, mediaId);
  assert.equal((await fs.stat(file)).ino, ino);
  await fs.writeFile(file, different);
  await assert.rejects(relink(projectId, mediaId, sample), /already exists/i);
  assert.deepEqual(await fs.readFile(file), different);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['A.mp4']);
});

const doc = (...sources: string[]): EditDoc => ({
  version: 2, width: 1080, height: 1920, fps: 30, texts: [],
  clips: sources.map((src, i) => ({id: 'c' + (i + 1), src, in: 0, out: 1})),
});
const write = (id: string, edit: EditDoc): Promise<void> => fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(edit));
async function archive(id: string, text: string, stamp = '1730000000000'): Promise<void> {
  await fs.mkdir(projectPath(id, '.studio/history'), {recursive: true});
  await fs.writeFile(projectPath(id, `.studio/history/edit-${stamp}.json`), text);
}

type Detached = {projectId: string; cut: DesktopVideo; a: string; b: string; bId: string; full: EditDoc; current: EditDoc};
// A cut that used A and B, then lost B's clip and its place in the selection.
async function detached(saved: 'automatic' | 'named' | 'never' = 'automatic'): Promise<Detached> {
  const {id: projectId} = await project();
  const [a, b] = [await upload(projectId), await upload(projectId, 'B.mp4', second)];
  const cut = await video(projectId, [a.mediaId, b.mediaId]);
  const full = doc(a.src, b.src);
  const current = doc(a.src);
  await write(cut.id, full);
  if (saved === 'automatic') await archive(cut.id, JSON.stringify(full));
  if (saved === 'named') assert.ok(await keepCut(cut.id, 'Both', editHash(JSON.stringify(full))));
  await write(cut.id, current);
  await select(cut.id, [a.mediaId]);
  return {projectId, cut, a: a.src, b: b.src, bId: b.mediaId, full, current};
}

for (const saved of ['automatic', 'named'] as const) {
  test(`a cut in the ${saved} versions can come back after its recording was detached`, async () => {
    const {cut, a, b, full, current} = await detached(saved);
    await validateRecordingChanges(cut.id, full, current);
    // The proof lets the cut be saved. Until then nothing can read the recording for this video.
    assert.deepEqual((await videoMedia(cut.id)).map(row => row.src), [a]);
    await assert.rejects(requireDesktopSource(cut.id, b));
    assert.equal(await allowDesktopMedia(cut.id, b, true).catch(() => false), false);
    await write(cut.id, full);
    assert.deepEqual((await editorMedia(cut.id, full, [])).media.map(row => row.src), [a, b]);
    assert.equal(await allowDesktopMedia(cut.id, b, true), true);
  });
}

test('unselected footage without a cut of this video to prove it stays out', async () => {
  const {projectId, cut, b, full, current} = await detached('never');
  const refused = (): Promise<void> => assert.rejects(validateRecordingChanges(cut.id, full, current), /unavailable/);
  await refused();
  const sibling = await video(projectId);
  await archive(sibling.id, JSON.stringify(full));
  await refused();
  await archive(cut.id, '{"clips": [{"src": ' + JSON.stringify(b));
  await refused();
});

test('a damaged version hides no older proof, and an old name is not proof of a project recording', async () => {
  const {cut, a, full, current} = await detached();
  await archive(cut.id, '{', '1730000000001');
  await validateRecordingChanges(cut.id, full, current);
  const foreign = doc(a, 'raw/never-imported.mp4');
  await archive(cut.id, JSON.stringify(foreign), '1730000000002');
  await assert.rejects(validateRecordingChanges(cut.id, foreign, current), /unavailable/);
});

test('a missing recording from an old cut is saved and flagged, and cannot play or export until relinked', async () => {
  const {projectId, cut, a, b, bId, full, current} = await detached();
  await fs.unlink(projectPath(projectId, b));
  await validateRecordingChanges(cut.id, full, current);
  await write(cut.id, full);
  const unreadable: string[] = [];
  assert.deepEqual((await editorMedia(cut.id, full, unreadable)).media.map(row => row.src), [a]);
  assert.deepEqual(unreadable, [b]);
  await assert.rejects(allowDesktopMedia(cut.id, b, true));
  const revision = editHash(JSON.stringify(full));
  await assert.rejects(startDesktopRender(cut.id, full, () => {}, {revision}, async () => assert.fail('must not render')), /media/);
  assert.equal((await relink(projectId, bId, second)).id, bId);
  assert.equal(await allowDesktopMedia(cut.id, b, true), true);
});

test('a mask from a sibling still covers a recording that is restored, touched and relinked', async () => {
  const {projectId, cut, b, bId, full, current} = await detached();
  const sibling = await video(projectId, [bId]);
  const masked = doc(b);
  masked.clips[0].blur = [{x: 0, y: 0, w: 1, h: 1}];
  await registerSourcePrivacy(sibling.id, masked);
  await validateRecordingChanges(cut.id, full, current);
  await write(cut.id, full);
  const covered = async (): Promise<void> => {
    assert.equal((await protectedSourceFor(cut.id))(b), true);
    const {media, sourceRules} = await editorMedia(cut.id, full, []);
    assert.equal(media.find(row => row.src === b)?.protected, true);
    assert.ok(sourceRules?.some(rule => rule.src === b));
    assert.equal(await allowDesktopMedia(cut.id, b, false), false);
  };
  await covered();
  await fs.chmod(projectPath(projectId, b), 0o600);
  await covered();
  await fs.unlink(projectPath(projectId, b));
  await relink(projectId, bId, second);
  await covered();
});

test('a video closed for recovery reads no footage and takes no save on old proof, while its sibling works', async () => {
  const {projectId, cut, a, b, bId, full, current} = await detached();
  const sibling = await video(projectId, [bId]);
  const closed = {message: 'This video needs recovery.'};
  setDesktopDamage(projectId, new Map([[cut.id, closed]]));
  await assert.rejects(requireDesktopSource(cut.id, a), closed);
  await assert.rejects(allowDesktopMedia(cut.id, a, false), closed);
  await assert.rejects(validateRecordingChanges(cut.id, full, current), closed);
  await requireDesktopSource(sibling.id, b);
  await requireDesktopSource(projectId, a);
  setDesktopDamage(projectId, new Map());
  await validateRecordingChanges(cut.id, full, current);
});
