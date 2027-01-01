import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {Readable} from 'node:stream';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import express from 'express';
import type {DesktopProject, DesktopVideo, DesktopMedia} from '../shared/desktopLibrary.ts';
import type {EditDoc} from '../shared/types.ts';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-library-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
process.env.CUE_DESKTOP_ROOT = root;
process.env.STUDIO_STATE = path.join(root, 'state');
const {VIDEOS, projectPath, mediaOwner} = await import('../server/paths.ts');
const {initializeDesktopLibrary, registerDesktopLibrary, desktopLibrary, desktopMedia, importDesktopMedia, videoMedia, mediaById, relinkDesktopMedia, requireDesktopSource, desktopSourceAliases} = await import('../server/desktopLibrary.ts');
const blank: EditDoc = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []};
const legacy = path.join(VIDEOS, 'demo');
await fs.mkdir(legacy, {recursive: true});
await fs.writeFile(path.join(legacy, 'edit.json'), JSON.stringify({...blank, notes: 'Browser-era video'}));
const app = express();
app.use(express.json());
await registerDesktopLibrary(app);
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/desktop/';

async function request(route: string, body?: unknown): Promise<Response> {
  return fetch(base + route, body === undefined ? {} : {
    method: route.includes('/') ? 'PATCH' : 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
}
async function api<T>(route: string, body?: unknown): Promise<T> {
  const response = await request(route, body);
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return data;
}
const project = (): Promise<DesktopProject> => api('projects', {title: 'Off Script'});
const video = (projectId: string, mediaIds: string[] = []): Promise<DesktopVideo> =>
  api('videos', {projectId, title: 'The first users', mediaIds, brief: 'Keep the laugh.', format: 'portrait'});

test('an existing standalone edit is registered without changing it or creating metadata', async () => {
  const library = await desktopLibrary();
  assert.deepEqual(library.projects.map(p => p.id), ['demo']);
  assert.deepEqual(library.videos.map(v => [v.id, v.projectId]), [['demo', 'demo']]);
  assert.equal(mediaOwner('demo'), 'demo');
  assert.deepEqual(await fs.readdir(legacy), ['edit.json']);
  assert.equal(JSON.parse(await fs.readFile(path.join(legacy, 'edit.json'), 'utf8')).notes, 'Browser-era video');
});

test('membership is verified again if a missing folder is restored from the wrong sibling', async () => {
  const {verifyDesktopMembership} = await import('../server/desktopLibrary.ts');
  const {id} = await project();
  const a = await video(id);
  const b = await video(id);
  const marker = (v: DesktopVideo): string => projectPath(v.id, '.studio/membership.json');
  const original = await fs.readFile(marker(a));
  await verifyDesktopMembership(id);
  try {
    await fs.unlink(marker(a));
    await assert.rejects(verifyDesktopMembership(id));
    await fs.copyFile(marker(b), marker(a));
    await assert.rejects(verifyDesktopMembership(id));
  } finally {
    await fs.writeFile(marker(a), original);
  }
  await verifyDesktopMembership(id);
});

test('titles are labels, concurrent writes keep every video, and a reopen recovers the same memberships', async () => {
  const [a, b] = await Promise.all([project(), project()]);
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^p-[\da-f-]{36}$/);
  const siblings = await Promise.all(Array.from({length: 5}, () => video(a.id)));
  assert.equal(new Set(siblings.map(v => v.id)).size, 5);
  for (const item of siblings) {
    assert.match(item.id, /^v-[\da-f-]{36}$/);
    assert.equal(item.brief, 'Keep the laugh.');
    assert.equal(mediaOwner(item.id), a.id);
    assert.deepEqual(JSON.parse(await fs.readFile(projectPath(item.id, 'edit.json'), 'utf8')), blank);
  }
  await Promise.all([
    api('projects/' + a.id, {title: 'Renamed'}),
    api('projects/' + a.id, {defaultStyleId: 'bold'}),
    api('videos/' + siblings[1].id, {title: 'Another story'}),
  ]);
  const before = await desktopLibrary();
  assert.deepEqual(before.projects.find(p => p.id === a.id), {...a, title: 'Renamed', defaultStyleId: 'bold'});
  assert.equal(before.videos.find(v => v.id === siblings[1].id)?.title, 'Another story');
  await initializeDesktopLibrary();
  assert.deepEqual(await api('library'), before);
  for (const item of siblings) assert.equal(mediaOwner(item.id), a.id);
});

test('a new project saves the selected canvas size across a restart', async () => {
  const p = await project();
  for (const [format,width,height] of [
    ['square',1080,1080],['landscape',1920,1080],['feed',1080,1350],['landscape4k',3840,2160],
    [{width:1280,height:546},1280,546],
  ] as const) {
    const v = await api<DesktopVideo>('videos',{projectId:p.id,title:'New size',mediaIds:[],format});
    await initializeDesktopLibrary();
    const edit = JSON.parse(await fs.readFile(projectPath(v.id,'edit.json'),'utf8'));
    assert.deepEqual(edit,{...blank,width,height});
  }
});

test('IDs, ownership, creation times, invalid formats and other untrusted fields cannot be supplied or patched', async () => {
  const p = await project();
  const v = await video(p.id);
  const before = await desktopLibrary();
  for (const changes of [
    {id: v.id}, {createdAt: 0}, {format: 'panorama'}, {style: 'invalid'}, {title: '   '}, {brief: 1},
    {format:{width:101,height:80}}, {format:{width:720,height:720,src:'raw/file'}}, {format:null},
    {styleId: '../outside'}, {mediaIds: ['unknown']}, {mediaIds: '[]'}, {projectId: '../outside'}, {projectId: v.id},
  ]) {
    assert.equal((await request('videos', {projectId: p.id, title: 'draft', mediaIds: [], ...changes})).status, 400);
  }
  for (const patch of [{projectId: 'demo'}, {id: v.id}, {}, {title: null}, {mediaIds: ['foreign']}]) {
    assert.equal((await request('videos/' + v.id, patch)).status, 400);
  }
  assert.equal((await request('projects/' + v.id + '/media')).status, 400);
  assert.deepEqual(await desktopLibrary(), before);
});

const sample = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x96:d=1:r=30',
  '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
const upload = (id: string, name = 'Interview.mp4') => importDesktopMedia(id, name, Readable.from([sample]));

test('a new proxy changes the playback revision but preserves the identity of the original', async () => {
  const p = await project();
  const recording = await upload(p.id);
  const before = await mediaById(p.id, recording.mediaId);
  await fs.mkdir(projectPath(p.id, 'proxies'));
  await fs.writeFile(projectPath(p.id, 'proxies/Interview.mp4'), sample);
  const after = await mediaById(p.id, recording.mediaId);
  assert.equal(before.proxy, null);
  assert.equal(after.proxy, 'proxies/Interview.mp4');
  assert.notEqual(after.revision, before.revision);
  assert.ok(before.sourceRevision);
  assert.equal(after.sourceRevision, before.sourceRevision);
});

test('one import serves two independent edits, chosen in different orders, without exposing unselected footage', async () => {
  const p = await project();
  const [one, two, three] = await Promise.all(['Interview.mp4', 'Cutaway.mp4', 'Unused.mp4'].map(name => upload(p.id, name)));
  const [a, b] = await Promise.all([video(p.id, [two.mediaId, one.mediaId]), video(p.id, [one.mediaId, two.mediaId])]);
  await fs.mkdir(projectPath(a.id, 'proxies'));
  await fs.writeFile(projectPath(a.id, 'proxies/Interview.mp4'), sample);
  assert.equal(projectPath(a.id, 'proxies/Interview.mp4'), projectPath(b.id, 'proxies/Interview.mp4'));
  assert.equal(projectPath(a.id, one.src), projectPath(b.id, one.src));
  assert.equal((await fs.stat(projectPath(a.id, one.src))).nlink, 1);
  const [first, second] = await Promise.all([videoMedia(a.id), videoMedia(b.id)]);
  assert.deepEqual(first.map(m => m.src), [two.src, one.src]);
  assert.deepEqual(second.map(m => m.src), [one.src, two.src]);
  assert.equal(first[1].proxy, 'proxies/Interview.mp4');
  assert.deepEqual(first[1], second[0]);
  const all = await api<DesktopMedia[]>('projects/' + p.id + '/media');
  assert.equal(all.length, 3);
  assert.equal(all.find(row => row.id === three.mediaId)?.src, three.src);
  await fs.writeFile(projectPath(a.id, 'edit.json'), JSON.stringify({...blank, clips: [{id: 'c1', src: one.src, in: 0, out: 1}]}));
  await api('videos/' + a.id, {mediaIds: []});
  assert.deepEqual((await videoMedia(a.id)).map(m => m.src), [one.src]);
  assert.deepEqual((await videoMedia(b.id)).map(m => m.src), [one.src, two.src]);
  const other = await project();
  for (const mediaIds of [[one.mediaId], [one.src], [one.mediaId, one.mediaId]]) {
    assert.equal((await request('videos', {projectId: other.id, title: 'no', mediaIds})).status, 400);
  }
  assert.equal((await request('videos/' + a.id, {mediaIds: [one.mediaId, one.mediaId]})).status, 400);
  await initializeDesktopLibrary();
  assert.deepEqual(await desktopMedia(p.id), all);
  assert.deepEqual((await videoMedia(a.id)).map(m => m.src), [one.src]);
});

test('missing sources stay visible and reserve their names against an import through a sibling', async () => {
  const p = await project();
  const original = await upload(p.id);
  const a = await video(p.id, [original.mediaId]);
  const b = await video(p.id);
  await fs.unlink(projectPath(p.id, original.src));
  await initializeDesktopLibrary();
  const [missing] = await desktopMedia(p.id);
  assert.equal(missing.missing, true);
  assert.equal(missing.id, original.mediaId);
  const unreadable: string[] = [];
  assert.deepEqual(await videoMedia(a.id, src => unreadable.push(src)), []);
  assert.deepEqual(unreadable, [original.src]);
  assert.equal((await request('videos/' + b.id, {mediaIds: [original.mediaId]})).status, 400);
  const added = await upload(b.id);
  assert.equal(added.src, 'raw/Interview-2.mp4');
  assert.notEqual(added.mediaId, original.mediaId);
  assert.deepEqual((await videoMedia(b.id)).map(m => m.src), [added.src]);
  assert.deepEqual(await videoMedia(a.id), []);
  const other = Buffer.from(sample);
  other[Math.floor(sample.length / 2)] ^= 1;
  await fs.writeFile(projectPath(a.id, original.src), other);
  assert.deepEqual(await videoMedia(a.id), [], 'other readable footage never takes the place of the original');
  assert.equal((await desktopMedia(p.id)).find(m => m.id === original.mediaId)?.missing, true);
  await fs.writeFile(projectPath(a.id, original.src), sample);
  assert.deepEqual((await videoMedia(a.id)).map(m => m.src), [original.src], 'the same bytes are the same recording');
});

test('a missing recording is written once, under the old ID and path, after whole-file proof', async () => {
  const p = await project();
  const item = await upload(p.id);
  const a = await video(p.id, [item.mediaId]);
  const before = await mediaById(p.id, item.mediaId);
  assert.ok(before.importedAt && before.importedAt <= Date.now());
  const relink = (data: Buffer) => relinkDesktopMedia(p.id, item.mediaId, Readable.from([data]));
  await fs.rm(projectPath(p.id, item.src));
  await initializeDesktopLibrary();
  assert.equal((await mediaById(p.id, item.mediaId)).missing, true);
  const changed = Buffer.from(sample);
  changed[Math.floor(sample.length / 2)] ^= 1;
  await assert.rejects(relink(changed), /match/i);
  assert.deepEqual(await fs.readdir(projectPath(p.id, 'raw')), []);
  // The second finds the original already back in place.
  const attempts = await Promise.all([relink(sample), relink(sample)]);
  assert.deepEqual(attempts.map(row => row.revision), [attempts[0].revision, attempts[0].revision]);
  await initializeDesktopLibrary();
  const after = await mediaById(p.id, item.mediaId);
  assert.equal(after.importedAt, before.importedAt);
  assert.equal(after.src, item.src);
  assert.equal(after.missing, undefined);
  assert.deepEqual(await fs.readFile(projectPath(a.id, item.src)), sample);
  assert.equal((await fs.stat(projectPath(a.id, item.src))).nlink, 1);
  await assert.rejects(mediaById((await project()).id, item.mediaId));
});

test('range authorization checks originals, available derivatives, selection, and the saved cut without probing', async () => {
  const p = await project();
  const item = await upload(p.id);
  const a = await video(p.id, [item.mediaId]);
  const b = await video(p.id);
  const {matteName} = await import('../server/mattes.ts');
  const name = await matteName(a.id, item.src, item.src);
  assert.ok(name);
  const assets = ['proxies/Interview.mp4', 'thumbs/Interview.jpg', 'mattes/' + name.stem + '.mp4'];
  for (const rel of assets) {
    const file = projectPath(p.id, rel);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, sample);
  }
  const originalPath = process.env.PATH;
  process.env.PATH = path.join(root, 'no-tools');
  try {
    for (const rel of [item.src, ...assets]) {
      await requireDesktopSource(p.id, rel);
      await requireDesktopSource(a.id, rel);
      await assert.rejects(requireDesktopSource(b.id, rel));
    }
    await fs.mkdir(projectPath(p.id, 'mezz'));
    await fs.writeFile(projectPath(p.id, 'mezz/Interview.mp4'), sample);
    await requireDesktopSource(a.id, 'mezz/Interview.mp4');
    await assert.rejects(requireDesktopSource(a.id, assets[2]), 'a changed render source invalidates an older matte');
    await fs.writeFile(projectPath(b.id, 'edit.json'), JSON.stringify({...blank, clips: [{id: 'c1', src: item.src, in: 0, out: 1}]}));
    await requireDesktopSource(b.id, item.src);
    for (const rel of ['raw/interview.mp4', 'raw/../edit.json', 'raw/other.mp4', 'proxies/anything.mp4', 'sounds/music.wav']) {
      await assert.rejects(requireDesktopSource(a.id, rel));
    }
    await fs.unlink(projectPath(p.id, item.src));
    for (const rel of [item.src, ...assets, 'mezz/Interview.mp4']) await assert.rejects(requireDesktopSource(a.id, rel));
  } finally {
    process.env.PATH = originalPath;
  }
});

test('recording transcripts belong to a project, identical sound paths are private to each cut', async () => {
  const {speechIn} = await import('../server/speech.ts');
  const p = await project();
  const item = await upload(p.id);
  const a = await video(p.id, [item.mediaId]);
  const b = await video(p.id, [item.mediaId]);
  const sound = 'sounds/local.mp4';
  const words = (text: string) => [{text, from: 0, to: 1}];
  for (const id of [a.id, b.id]) {
    await fs.mkdir(projectPath(id, 'sounds'));
    await fs.writeFile(projectPath(id, sound), sample);
    const {size, mtimeMs} = await fs.stat(projectPath(id, sound));
    const entry = {[sound]: {key: 'sounds:' + size + ':' + mtimeMs, words: words(id)}};
    await fs.writeFile(projectPath(id, '.studio/sound-speech.json'), JSON.stringify(entry));
  }
  const {size, mtimeMs} = await fs.stat(projectPath(p.id, item.src));
  await fs.writeFile(projectPath(p.id, '.studio/speech.json'), JSON.stringify({
    [item.src]: {key: 'raw:' + size + ':' + mtimeMs, words: words('shared')},
  }));
  for (const id of [a.id, b.id]) {
    assert.deepEqual(await speechIn(id, item.src), words('shared'));
    assert.deepEqual(await speechIn(id, sound), words(id));
  }
});

test('same title, clip ID, cut name and turn ID keep independent histories, output files and export jobs', async () => {
  const {editHash, turnFile} = await import('../server/chat.ts');
  const {getKeptCut, keepCut} = await import('../server/keptCuts.ts');
  const {getVersion} = await import('../server/versions.ts');
  const {listExports} = await import('../server/exports.ts');
  const {runRender, cancelRender, renderStatus} = await import('../server/renderJobs.ts');
  const p = await project();
  const item = await upload(p.id);
  const [a, b] = await Promise.all([video(p.id, [item.mediaId]), video(p.id, [item.mediaId])]);
  const history = '1730000000000';
  const save = async (id: string, start: number): Promise<string> => {
    const doc: EditDoc = {...blank, clips: [{src: item.src, id: 'same-clip', in: start, out: start + 0.4}]};
    const text = JSON.stringify(doc);
    await fs.writeFile(projectPath(id, 'edit.json'), text);
    await fs.mkdir(projectPath(id, '.studio/history'));
    await fs.writeFile(projectPath(id, '.studio/history/edit-' + history + '.json'), text);
    await fs.mkdir(projectPath(id, '.studio/turns'));
    await fs.writeFile(turnFile(id, 'same-turn'), text);
    const saved = await keepCut(id, 'Final', editHash(text));
    assert.ok(saved);
    return String(saved.stamp);
  };
  const [first, second] = await Promise.all([save(a.id, 0), save(b.id, 0.5)]);
  let release!: () => void;
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const end = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  const begin = (id: string) => runRender(id, async task => {
    await gate;
    task.claimOutput();
    const out = 'out/' + id + '.mp4';
    await fs.mkdir(projectPath(id, 'out'));
    await fs.writeFile(projectPath(id, out), sample);
    return out;
  }, status => {
    if (status.stage === 'done') finish();
    if (status.stage === 'error') fail(new Error(status.error));
  });
  const jobA = begin(a.id);
  const jobB = begin(b.id);
  assert.ok(jobA.started && jobB.started);
  assert.notEqual(jobA.status.id, jobB.status.id);
  assert.equal(cancelRender(b.id, jobA.status.id).accepted, false);
  assert.equal(cancelRender(a.id, jobA.status.id).accepted, true);
  const restored = await getKeptCut(b.id, second);
  await fs.writeFile(projectPath(b.id, 'edit.json'), JSON.stringify(restored));
  assert.equal(renderStatus(b.id)?.stage, 'bundling');
  release();
  await end;
  assert.equal(renderStatus(a.id)?.stage, 'cancelled');
  assert.equal(renderStatus(b.id)?.stage, 'done');
  await initializeDesktopLibrary();
  for (const [id, stamp, start] of [[a.id, first, 0], [b.id, second, 0.5]] as const) {
    assert.equal((await getKeptCut(id, stamp)).clips[0].in, start);
    assert.equal((await getVersion(id, history)).clips[0].in, start);
    assert.equal(JSON.parse(await fs.readFile(turnFile(id, 'same-turn'), 'utf8')).clips[0].in, start);
    assert.equal(JSON.parse(await fs.readFile(projectPath(id, 'edit.json'), 'utf8')).clips[0].in, start);
  }
  assert.deepEqual(await listExports(a.id), []);
  assert.deepEqual((await listExports(b.id)).map(file => file.file), ['out/' + b.id + '.mp4']);
});

test('concurrent changes retain unrelated fields, serialize same-name imports and recover after a bad stream', async () => {
  const p = await project();
  const a = await video(p.id);
  const b = await video(p.id);
  const broken = Readable.from((async function* () {
    yield Buffer.from('partial');
    throw new Error('upload interrupted');
  })());
  await assert.rejects(importDesktopMedia(a.id, 'broken.mp4', broken), /interrupted/);
  const [left, right] = await Promise.all([
    upload(a.id), upload(b.id, 'interview.MOV'),
    api('videos/' + a.id, {title: 'Changed'}),
    api('projects/' + p.id, {title: 'New name'}),
  ]);
  assert.equal(left.src, 'raw/Interview.mp4');
  assert.equal(right.src, 'raw/interview-2.MOV');
  await Promise.all([
    api('videos/' + a.id, {title: 'Latest'}),
    api('videos/' + a.id, {mediaIds: [left.mediaId, right.mediaId]}),
  ]);
  await initializeDesktopLibrary();
  const library = await desktopLibrary();
  assert.deepEqual(library.videos.find(v => v.id === a.id), {...a, title: 'Latest', mediaIds: [left.mediaId, right.mediaId]});
  assert.deepEqual(library.videos.find(v => v.id === b.id), {...b, mediaIds: [right.mediaId]});
  assert.deepEqual(library.projects.find(group => group.id === p.id), {...p, title: 'New name'});
  assert.deepEqual((await fs.readdir(projectPath(p.id, 'raw'))).sort(), ['Interview.mp4', 'interview-2.MOV']);
});

test('disk-full manifest writes keep the last complete project and roll back new folders and media', async t => {
  const p = await project();
  const v = await video(p.id);
  const existing = await upload(p.id);
  await fs.rm(projectPath(p.id, existing.src));
  const file = projectPath(p.id, '.studio/library.json');
  const text = await fs.readFile(file, 'utf8');
  const folders = await fs.readdir(VIDEOS);
  const before = await desktopLibrary();
  const rename = fs.rename;
  let reject = true;
  t.mock.method(fs, 'rename', async (from: string, target: string) => {
    if (target === file && reject) throw Object.assign(new Error('Disk full at ' + target), {code: 'ENOSPC'});
    await rename(from, target);
  });
  for (const [route, data] of [
    ['videos', {title: 'Failed', projectId: p.id, mediaIds: []}],
    ['videos/' + v.id, {title: 'Failed'}],
    ['projects/' + p.id, {title: 'Failed'}],
  ] as const) {
    const res = await request(route, data);
    assert.equal(res.status, 500);
    assert.equal((await res.text()).includes(root), false);
  }
  await assert.rejects(upload(v.id));
  await assert.rejects(relinkDesktopMedia(p.id, existing.mediaId, Readable.from([sample])));
  assert.deepEqual(await fs.readdir(projectPath(p.id, 'raw')), []);
  assert.deepEqual(await fs.readdir(projectPath(p.id, '.studio')), ['library.json']);
  assert.deepEqual(await fs.readdir(VIDEOS), folders);
  assert.deepEqual(await desktopLibrary(), before);
  assert.equal(await fs.readFile(file, 'utf8'), text);
  await initializeDesktopLibrary();
  assert.deepEqual(await desktopLibrary(), before);
  reject = false;
  assert.equal((await api<DesktopVideo>('videos/' + v.id, {title: 'Retried'})).title, 'Retried');
  assert.equal((await relinkDesktopMedia(p.id, existing.mediaId, Readable.from([sample]))).id, existing.mediaId);
});

test('adding to an imported project without accepting the selection does not attach to the original video', async () => {
  const sibling = await video('demo');
  const before = (await desktopLibrary()).videos.filter(v => v.projectId === 'demo');
  const file = await importDesktopMedia('demo', 'Unused.mp4', Readable.from([sample]), {scope: 'project'});
  assert.deepEqual((await desktopLibrary()).videos.filter(v => v.projectId === 'demo'), before);
  assert.ok((await desktopMedia('demo')).some(item => item.id === file.mediaId));
  assert.deepEqual(await videoMedia('demo'), []);
  assert.deepEqual(await videoMedia(sibling.id), []);
  await requireDesktopSource('demo', file.src, {library:true});
  await assert.rejects(requireDesktopSource('demo', file.src));
  await assert.rejects(requireDesktopSource(sibling.id, file.src, {library:true}));
  const shot = await importDesktopMedia('demo', 'For this video.mp4', Readable.from([sample]));
  assert.deepEqual((await videoMedia('demo')).map(item => item.src), [shot.src]);
  await assert.rejects(importDesktopMedia(sibling.id, 'Wrong.mp4', Readable.from([sample]), {scope:'project'}));
});

test('corrupt or absent manifests and foreign ownership markers cannot redirect a video or become standalone projects', async () => {
  const [p, other] = await Promise.all([project(), project()]);
  const a = await video(p.id);
  const b = await video(other.id);
  const manifest = projectPath(p.id, '.studio/library.json');
  const marker = projectPath(a.id, '.studio/membership.json');
  const original = await fs.readFile(manifest, 'utf8');
  const originalMarker = await fs.readFile(marker, 'utf8');
  const unavailable = async (): Promise<void> => {
    await initializeDesktopLibrary();
    const library = await desktopLibrary();
    assert.ok(!library.videos.some(v => v.id === a.id || v.id === p.id));
    assert.ok(!library.projects.some(group => group.id === a.id || group.id === p.id));
    assert.throws(() => projectPath(a.id, 'raw/Interview.mp4'));
    assert.throws(() => mediaOwner(a.id));
    assert.equal(mediaOwner(b.id), other.id);
    await assert.rejects(upload(a.id));
  };
  await fs.writeFile(manifest, '{');
  assert.equal((await request('projects/' + p.id, {title: 'Should not overwrite'})).status, 400);
  assert.equal(await fs.readFile(manifest, 'utf8'), '{');
  await unavailable();
  await fs.rm(manifest);
  await unavailable();
  await fs.writeFile(manifest, original.replaceAll(a.id, b.id));
  await unavailable();
  await fs.writeFile(manifest, original);
  await fs.writeFile(marker, JSON.stringify({id: a.id, projectId: other.id}));
  await unavailable();
  await fs.rm(marker);
  await fs.symlink(projectPath(b.id, '.studio/membership.json'), marker);
  await unavailable();
  await fs.rm(marker);
  await fs.writeFile(marker, originalMarker);
  await initializeDesktopLibrary();
  assert.equal(mediaOwner(a.id), p.id);
});

test('unknown, malicious or case-aliased IDs are refused before any import or change', async () => {
  const p = await project();
  const v = await video(p.id);
  for (const id of [v.id.toUpperCase(), '../outside', 'no-such-video', '__proto__', 'constructor']) {
    await assert.rejects(upload(id));
    await assert.rejects(videoMedia(id));
    assert.equal((await request('videos/' + encodeURIComponent(id), {title: 'Ignored'})).status, 400);
    assert.equal((await request('projects/' + encodeURIComponent(id), {title: 'Ignored'})).status, 400);
  }
});

test('same-byte aliases are registered before visibility, restoration stays project-scoped, and a failed guard rolls back', async () => {
  const p = await project();
  const other = await project();
  const first = await upload(p.id);
  const v = await video(p.id);
  const aliases: string[][] = [];
  const onAlias = async (owner: string, from: string, to: string, options: {identical: true}): Promise<void> => {
    assert.equal(options.identical, true);
    assert.deepEqual((await desktopMedia(p.id)).map(m => m.src), [first.src]);
    await assert.rejects(requireDesktopSource(p.id, to));
    assert.deepEqual(await videoMedia(v.id), []);
    aliases.push([owner, from, to]);
  };
  await importDesktopMedia(other.id, 'Outside.mp4', Readable.from([sample]), {onAlias});
  await assert.rejects(importDesktopMedia(v.id, 'Blocked.mp4', Readable.from([sample]), {
    onAlias: async () => { throw new Error('privacy unavailable'); },
  }), /privacy unavailable/);
  assert.deepEqual(await fs.readdir(projectPath(p.id, 'raw')), ['Interview.mp4']);
  const second = await importDesktopMedia(v.id, 'Alias.mp4', Readable.from([sample]), {onAlias});
  assert.deepEqual(aliases, [[p.id, first.src, second.src]]);
  await fs.unlink(projectPath(p.id, first.src));
  await initializeDesktopLibrary();
  const groups = (await desktopSourceAliases()).filter(g => [p.id, other.id].includes(g.projectId));
  assert.deepEqual(groups, [{projectId: p.id, sources: [first.src, second.src]}]);
  assert.deepEqual((await videoMedia(v.id)).map(m => m.src), [second.src]);
});

test('equal-size legacy sources require a full match and are grouped without creating migration files', async () => {
  const dir = path.join(VIDEOS, 'standalone', 'raw');
  await fs.mkdir(dir, {recursive: true});
  const other = Buffer.from(sample);
  other[other.length - 1] ^= 1;
  await fs.writeFile(path.join(dir, 'a.mov'), sample);
  await fs.writeFile(path.join(dir, 'b.mov'), sample);
  await fs.writeFile(path.join(dir, 'c.mov'), other);
  await initializeDesktopLibrary();
  const groups = (await desktopSourceAliases()).filter(g => g.projectId === 'standalone');
  assert.deepEqual(groups, [{projectId: 'standalone', sources: ['raw/a.mov', 'raw/b.mov']}]);
  assert.deepEqual(await fs.readdir(path.dirname(dir)), ['raw']);
  const before = (await desktopLibrary()).videos.find(v => v.id === 'standalone');
  const registered: string[] = [];
  await importDesktopMedia('standalone', 'd.mp4', Readable.from([sample]), {
    onAlias: async (_owner, from) => { registered.push(from); },
  });
  assert.ok(registered.includes('raw/a.mov'));
  assert.ok(!registered.includes('raw/c.mov'));
  await initializeDesktopLibrary();
  const after = (await desktopLibrary()).videos.find(v => v.id === 'standalone');
  assert.deepEqual(after?.mediaIds.slice(0, 3), before?.mediaIds);
});

test('legacy cuts keep their missing filenames when an upload would otherwise bind a different recording', async () => {
  const id = 'old-cut';
  const folder = path.join(VIDEOS, id);
  await fs.mkdir(path.join(folder, '.studio/kept'), {recursive: true});
  await fs.mkdir(path.join(folder, '.studio/history'), {recursive: true});
  const edit = (name: string): EditDoc => ({...blank, clips: [{id: 'c1', src: 'raw/' + name + '.mp4', in: 0, out: 1}]});
  await fs.writeFile(path.join(folder, 'edit.json'), JSON.stringify(edit('live')));
  await fs.writeFile(path.join(folder, '.studio/history/edit-1234567890123.json'), JSON.stringify(edit('history')));
  await fs.writeFile(path.join(folder, '.studio/kept/cut-1234567890123.json'), JSON.stringify({name: 'v1', edit: edit('kept')}));
  await initializeDesktopLibrary();
  for (const name of ['live', 'history', 'kept']) {
    assert.equal((await upload(id, name + '.mp4')).src, 'raw/' + name + '-2.mp4');
    await assert.rejects(requireDesktopSource(id, 'raw/' + name + '.mp4'));
  }
});

test('preview uses the first camera audio track even when a larger spatial track is preferred', async () => {
  const {makeProxies} = await import('../server/media.ts');
  const p = await project();
  // Stand in for a phone's unsupported spatial track with a decodable six-channel track.
  const movie = execFileSync('ffmpeg', ['-nostdin', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=s=64x96:d=1:r=30',
    '-f', 'lavfi', '-i', 'anullsrc=cl=stereo:d=1',
    '-f', 'lavfi', '-i', 'anullsrc=cl=5.1:d=1',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'aac',
    '-disposition:a:0', '0', '-disposition:a:1', 'default', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mov', 'pipe:1']);
  const item = await importDesktopMedia(p.id, 'Phone.mov', Readable.from([movie]));
  const cut = await video(p.id, [item.mediaId]);
  await makeProxies(cut.id, () => {}, item.src);
  const [row] = await videoMedia(cut.id);
  assert.ok(row.proxy);
  const audio = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name,channels',
    '-of', 'json', projectPath(cut.id, row.proxy)], {encoding: 'utf8'});
  assert.deepEqual(JSON.parse(audio).streams, [{codec_name: 'aac', channels: 2}]);
});

test('sibling proxy requests generate one shared proxy and thumbnail', async () => {
  const {makeProxies} = await import('../server/media.ts');
  const p = await project();
  const item = await upload(p.id);
  const [a, b] = await Promise.all([video(p.id, [item.mediaId]), video(p.id, [item.mediaId])]);
  const prepared: string[] = [];
  const report = (message: string): void => { if (message.startsWith('proxy ')) prepared.push(message); };
  await Promise.all([makeProxies(a.id, report, item.src), makeProxies(b.id, report, item.src)]);
  assert.deepEqual(prepared, ['proxy ' + item.src]);
  for (const {id} of [a, b]) {
    const [row] = await videoMedia(id);
    assert.equal(row.proxy, 'proxies/Interview.mp4');
    assert.equal(row.thumb, 'thumbs/Interview.jpg');
    await requireDesktopSource(id, row.proxy);
    await requireDesktopSource(id, row.thumb);
  }
  assert.deepEqual(await fs.readdir(projectPath(p.id, 'proxies')), ['Interview.mp4']);
});

test('a project can inherit the app style again after an explicit No style', async () => {
  const p = await project();
  const route = 'projects/' + p.id;
  await api(route, {defaultStyleId: null});
  assert.equal((await api<DesktopProject>(route, {title: 'Renamed'})).defaultStyleId, null);
  for (const conflicting of [{inheritStyle: false}, {inheritStyle: true, defaultStyleId: null}]) {
    assert.equal((await request(route, conflicting)).status, 400);
  }
  const reset = await api<DesktopProject>(route, {inheritStyle: true});
  assert.ok(!('defaultStyleId' in reset));
  await initializeDesktopLibrary();
  const reopened = (await desktopLibrary()).projects.find(project => project.id === p.id);
  assert.deepEqual(reopened, {...p, title:'Renamed'});
});

test('an explicit style or no style overrides the project default without changing earlier videos', async () => {
  const p = await project();
  await api('projects/' + p.id, {defaultStyleId: 'bold'});
  const inherited = await video(p.id);
  const input = {projectId: p.id, title: 'Story', mediaIds: []};
  const explicit = await api<DesktopVideo>('videos', {...input, styleId: 'personal-1', style: 'serif'});
  const none = await api<DesktopVideo>('videos', {...input, styleId: null});
  await api('projects/' + p.id, {defaultStyleId: 'clean'});
  await initializeDesktopLibrary();
  for (const [item, styleId, style] of [[inherited, 'bold', 'bold'], [explicit, 'personal-1', 'serif'], [none, null, undefined]] as const) {
    assert.equal(item.styleId, styleId);
    assert.equal(JSON.parse(await fs.readFile(projectPath(item.id, 'edit.json'), 'utf8')).style, style);
  }
});

test('a personal look is frozen into the first edit and malformed or unrelated presets cannot create videos', async () => {
  const {STARTER_STYLES} = await import('../shared/desktopStyle.ts');
  const {id: projectId} = await project();
  const preset = {...STARTER_STYLES[0], id: 's-' + crypto.randomUUID(), title: 'My yellow', version: 3, color:'#ffff00'};
  const input = {projectId, title:'Pinned', mediaIds:[], styleId:preset.id, style:preset.style, preset};
  const created = await api<DesktopVideo>('videos', input);
  const edit = JSON.parse(await fs.readFile(projectPath(created.id, 'edit.json'), 'utf8'));
  assert.deepEqual(edit.preset,preset);
  for (const bad of [{...preset,id:'other'}, {...preset,color:'url(file)'}, {...preset,unknown:'secret'}]) {
    assert.equal((await request('videos',{...input,preset:bad})).status,400);
  }
  assert.equal((await desktopLibrary()).videos.filter(v => v.projectId === projectId).length,1);
});

test('saving a team storyboard twice creates one editable video and never replaces later work',async()=>{
  const id=crypto.randomUUID();
  const shots=[{text:'Whose tracks?',seconds:2},{text:'A river otter',seconds:3}];
  const input={id,draft:{title:'The river bank',shots}};
  const url='team-drafts';
  const [first,again]=await Promise.all([api<DesktopVideo>(url,input),api<DesktopVideo>(url,input)]);
  assert.deepEqual(first,again);
  assert.equal(first.id,'v-'+id);
  assert.deepEqual(first.mediaIds,[]);
  const file=projectPath(first.id,'edit.json');
  const edit:EditDoc=JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual(edit.clips,[]);
  assert.deepEqual(edit.scenes?.map(scene=>[scene.from,scene.frames]),[[0,60],[60,90]]);
  assert.deepEqual(edit.scenes?.map(scene=>scene.name),shots.map(shot=>shot.text));
  assert.equal(edit.scenes?.every(scene=>scene.layers.some(layer=>layer.type==='text')),true);
  const revised={...edit,notes:'Leave my version alone'};
  await fs.writeFile(file,JSON.stringify(revised));
  await initializeDesktopLibrary();
  assert.equal((await api<DesktopVideo>(url,input)).id,first.id);
  assert.equal((await desktopLibrary()).videos.filter(v=>v.projectId===first.projectId).length,1);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),revised);
});

test('a malformed team draft or collision with another video leaves no project behind',async()=>{
  const id=crypto.randomUUID();
  const shots=[{text:'Title',seconds:1},{text:'Closing line',seconds:10}];
  const draft={title:'Simple',shots};
  const before=await desktopLibrary();
  for (const body of [{id,draft,mediaIds:['one']},{id:'outside',draft},{id,draft:{...draft,shots:[shots[0]]}},
    {id,draft:{...draft,shots:[...shots,{text:'x',seconds:1,src:'private'}]}}]) {
    assert.equal((await request('team-drafts',body)).status,400);
  }
  const other=path.join(VIDEOS,'v-'+id);
  await fs.mkdir(other);
  await fs.writeFile(path.join(other,'keep'),'mine');
  assert.equal((await request('team-drafts',{id,draft})).status,500);
  assert.equal(await fs.readFile(path.join(other,'keep'),'utf8'),'mine');
  assert.ok(!(await fs.readdir(VIDEOS)).includes('p-'+id));
  assert.deepEqual(await desktopLibrary(),before);
});
