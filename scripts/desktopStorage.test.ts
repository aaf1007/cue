import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import express from 'express';
import type {SourceStatus} from '../server/timelineMedia.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-preview-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {
  CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state'),
  STUDIO_TIMELINE_MIN_FREE_MB: '0', STUDIO_TIMELINE_JOBS: '2',
});
await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({version: '0.9.7'}));
const {projectPath, STATE} = await import('../server/paths.ts');
const {registerDesktopLibrary, importDesktopMedia} = await import('../server/desktopLibrary.ts');
const {registerSourceAlias, registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');
const timeline = await import('../server/timelineMedia.ts');
const {runRender} = await import('../server/renderJobs.ts');
const cache = path.join(STATE, 'timeline-media');
const app = express();
app.use(express.json());
await registerDesktopLibrary(app);
timeline.registerTimelineMedia(app);
async function listen(serverApp: express.Express): Promise<string> {
  const server = serverApp.listen(0, '127.0.0.1');
  after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
const base = await listen(app);
const sample = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x96:r=30:d=1',
  '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);

function post(route: string, body: unknown, origin = base): Promise<Response> {
  return fetch(origin + '/api/' + route, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}
async function create(route: string, body: unknown): Promise<string> {
  const response = await post('desktop/' + route, body);
  assert.equal(response.status, 200);
  return (await response.json()).id;
}
async function fixture() {
  const owner = await create('projects', {title: 'Recording'});
  const {src, mediaId} = await importDesktopMedia(owner, 'Shot.mp4', Readable.from([sample]));
  const video = (mediaIds: string[]) => create('videos', {projectId: owner, title: 'Cut', mediaIds});
  const id = await video([mediaId]);
  const mask = () => registerSourcePrivacy(id, {version: 2, fps: 30, width: 1080, height: 1920, texts: [],
    clips: [{id: 'shot', src, in: 0, out: 1, blur: [{x: 0.2, y: 0.2, w: 0.3, h: 0.3}]}]});
  return {owner, id, src, mediaId, video, mask};
}
async function status(id: string, src: string, origin = base): Promise<SourceStatus> {
  const response = await post('timeline/' + id + '/status', {items: [{src, film: true, peaks: true}]}, origin);
  assert.equal(response.status, 200);
  return (await response.json()).sources[src];
}
async function previews(id: string, src: string, origin = base): Promise<string[]> {
  for (let i = 0; i < 80; i++) {
    const result = await status(id, src, origin);
    if (result.status === 'pending') { await delay(25); continue; }
    return [result.film, result.peaks].map(item => {
      assert.equal(item.status, 'ready', JSON.stringify(result));
      return item.url;
    });
  }
  throw new Error('Preview generation timed out');
}
function withheld(result: SourceStatus): void {
  assert.equal(result.status, 'missing');
  assert.deepEqual(result.film, {status: 'skipped'});
  assert.deepEqual(result.peaks, {status: 'skipped'});
}
async function denied(urls: string[], origin = base): Promise<void> {
  for (const url of urls) assert.equal((await fetch(origin + url)).status, 404, url);
}

test('only a video with a selected, unambiguous recording can request its timeline', async () => {
  const {owner, id, src, video} = await fixture();
  assert.ok((await post('timeline/' + owner + '/status', {items: []})).status >= 400);
  withheld(await status(await video([]), src));
  for (const name of ['raw/unknown.mp4', 'raw/../raw/Shot.mp4', 'proxies/Shot.mp4', 'out/final.mp4']) {
    withheld(await status(id, name));
  }
});

test('mask revokes both cached URLs immediately, including across a fresh module and status retry', async () => {
  const {owner, id, src, mask, video, mediaId} = await fixture();
  const sibling = await video([mediaId]);
  const urls = await previews(sibling, src);
  for (const url of urls) {
    const file = await fetch(base + url);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('cache-control'), 'no-store');
    assert.ok((await file.arrayBuffer()).byteLength);
  }
  const fresh: typeof timeline = await import('../server/timelineMedia.ts?restart=' + Date.now());
  const reopened = express();
  fresh.registerTimelineMedia(reopened);
  const origin = await listen(reopened);
  await post('timeline/' + id + '/status', {items: []}, origin);
  await denied(urls, origin);
  const renewed = await previews(sibling, src, origin);
  assert.notDeepEqual(renewed, urls);
  assert.equal(fresh.timelineMediaStats().ffmpeg.spawned, 0);
  await mask();
  await denied(renewed, origin);
  await denied(urls);
  withheld(await status(sibling, src));
  withheld(await status(id, src, origin));
  const {invalidatePrivatePreviews} = await import('../server/desktopStorage.ts');
  await invalidatePrivatePreviews(owner);
  await denied(urls);
  assert.equal(timeline.timelineMediaStats().sources, 0);
  assert.deepEqual(await fs.readdir(cache), []);
});

for (const change of ['replaced', 'missing', 'detached', 'aliased'] as const) {
  test(change + ' recording loses old film and peaks, without a status retry', async () => {
    const {id, src, owner} = await fixture();
    const urls = await previews(id, src);
    if (change === 'replaced') {
      const other = Buffer.from(sample);
      other[Math.floor(sample.length / 2)] ^= 1;
      await fs.writeFile(projectPath(id, src), other);
    }
    if (change === 'missing') await fs.unlink(projectPath(id, src));
    if (change === 'detached') {
      const response = await fetch(base + '/api/desktop/videos/' + id, {
        method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({mediaIds: []}),
      });
      assert.equal(response.status, 200);
    }
    if (change === 'aliased') {
      await registerSourcePrivacy(owner, {version: 2, fps: 30, width: 1080, height: 1920, texts: [],
        clips: [{id: 'a', src: 'raw/earlier.mov', in: 0, out: 1, blur: [{x: 0.2, y: 0.2, w: 0.4, h: 0.3}]}]});
      await registerSourceAlias(owner, src, 'raw/earlier.mov');
    }
    await denied(urls);
    withheld(await status(id, src));
  });
}

test('the same recording written back revokes its old URLs and can be previewed again', async () => {
  const {id, src} = await fixture();
  const urls = await previews(id, src);
  await fs.writeFile(projectPath(id, src), sample);
  await denied(urls);
  const renewed = await previews(id, src);
  assert.equal(renewed.some(url => urls.includes(url)), false);
  for (const url of renewed) assert.equal((await fetch(base + url)).status, 200);
});

test('a mask arriving while FFmpeg runs prevents publication and preserves an unrelated source', async t => {
  const {id, src, owner, mask} = await fixture();
  const {invalidatePrivatePreviews} = await import('../server/desktopStorage.ts');
  const before = await fs.readdir(cache);
  const tool = path.join(root, 'ffmpeg');
  const old = process.env.PATH;
  const gate = path.join(root, 'release');
  await fs.writeFile(tool, '#!/bin/sh\ntouch "$STUDIO_REPO/running"\nwhile [ ! -e "$STUDIO_REPO/release" ]; do sleep .02; done\nPATH="${PATH#*:}" exec ffmpeg "$@"\n', {mode: 0o700});
  process.env.PATH = root + path.delimiter + old;
  t.after(async () => { process.env.PATH = old; await fs.writeFile(gate, ''); });
  const pending = status(id, src);
  for (let i = 0; i < 150 && !await fs.stat(path.join(root, 'running'), {throwIfNoEntry: false}); i++) await delay(20);
  await fs.access(path.join(root, 'running'));
  await mask();
  await invalidatePrivatePreviews(owner);
  await fs.writeFile(gate, '');
  const response = await pending;
  if (response.status !== 'pending') withheld(response);
  for (let i = 0; i < 100 && timeline.timelineMediaStats().ffmpeg.active; i++) await delay(25);
  assert.equal(timeline.timelineMediaStats().ffmpeg.active, 0);
  withheld(await status(id, src));
  assert.deepEqual(await fs.readdir(cache), before);
});

test('Settings counts generated previews, excludes replacements and links, and waits for a sibling export', async () => {
  const {registerDesktopStorage, recordDesktopPreview} = await import('../server/desktopStorage.ts');
  registerDesktopStorage(app);
  const get = async () => {
    const response = await fetch(base + '/api/desktop/storage');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const clear = () => fetch(base + '/api/desktop/storage/previews', {method: 'DELETE'});
  const {id, owner, src, video} = await fixture();
  const sibling = await video([]);
  assert.equal((await clear()).status, 200);
  const write = async (rel: string): Promise<string> => {
    const file = projectPath(id, rel);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, rel === 'mezz/Shot.mp4' || rel === 'proxies/Shot.mp4' ? sample : rel);
    return file;
  };
  const preserved = await Promise.all(['mezz/Shot.mp4', 'mattes/Shot.mp4', 'out/Shot.mp4', 'thumbs/my-cover.jpg',
    'proxies/handmade.mp4', '.studio/kept/custom.json', 'thumbs/temp.part.jpg', 'sound/track.wav'].map(write));
  preserved.push(projectPath(id, src), projectPath(id, 'edit.json'), projectPath(owner, '.studio/library.json'));
  const proxy = await write('proxies/Shot.mp4');
  const poster = await write('thumbs/Shot.jpg');
  for (const file of [proxy, poster]) await recordDesktopPreview(id, src, file);
  const untouched = path.join(cache, 'family.tmp.jpg');
  await fs.writeFile(untouched, 'user');
  preserved.push(untouched);
  const originals = await Promise.all(preserved.map(file => fs.readFile(file)));
  const bytes = sample.length + Buffer.byteLength('thumbs/Shot.jpg');
  assert.deepEqual(await get(), {location: root, version: '0.9.7', previewBytes: bytes});
  const urls = await previews(id, src);
  assert.ok((await get()).previewBytes > bytes);
  let finish!: (out: string) => void;
  const done = new Promise<string>(resolve => { finish = resolve; });
  runRender(sibling, () => done, () => {});
  assert.equal((await clear()).status, 409);
  for (const file of [proxy, poster]) await fs.access(file);
  finish('out/Shot.mp4');
  await delay(0);
  await fs.writeFile(proxy, 'a user replacement');
  await fs.link(poster, path.join(root, 'linked.jpg'));
  const response = await clear();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).previewBytes, 0);
  await denied(urls);
  assert.equal(await fs.readFile(proxy, 'utf8'), 'a user replacement');
  assert.equal(await fs.readFile(poster, 'utf8'), 'thumbs/Shot.jpg');
  assert.deepEqual(await Promise.all(preserved.map(file => fs.readFile(file))), originals);
  await fs.unlink(poster);
  await fs.symlink(untouched, poster);
  await clear();
  assert.ok((await fs.lstat(poster)).isSymbolicLink());
  assert.equal(await fs.readFile(untouched, 'utf8'), 'user');
});

test('private cleanup removes the automatic poster alone, Settings can later remove the proxy', async () => {
  const {registerDesktopStorage, recordDesktopPreview, invalidatePrivatePreviews} = await import('../server/desktopStorage.ts');
  const {id, src, mask} = await fixture();
  const files = ['proxies/Shot.mp4', 'thumbs/Shot.jpg'].map(rel => projectPath(id, rel));
  for (const file of files) {
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, 'preview');
    await recordDesktopPreview(id, src, file);
  }
  await mask();
  await invalidatePrivatePreviews(id);
  await fs.access(files[0]);
  await assert.rejects(fs.stat(files[1]), {code: 'ENOENT'});
  const settings = express();
  registerDesktopStorage(settings);
  const origin = await listen(settings);
  const response = await fetch(origin + '/api/desktop/storage/previews', {method: 'DELETE'});
  assert.equal(response.status, 200);
  await assert.rejects(fs.stat(files[0]), {code: 'ENOENT'});
});

test('a mask leaves other footage intact, an unreadable ledger blocks both kinds', async () => {
  const {id, owner, src, mask} = await fixture();
  const {invalidatePrivatePreviews} = await import('../server/desktopStorage.ts');
  const second = await importDesktopMedia(id, 'Other.mp4', Readable.from([sample]));
  const blocked = await previews(id, src);
  const visible = await previews(id, second.src);
  await mask();
  await invalidatePrivatePreviews(owner);
  await denied(blocked);
  assert.deepEqual(await previews(id, second.src), visible);
  for (const url of visible) assert.equal((await fetch(base + url)).status, 200);
  await fs.writeFile(projectPath(owner, '.studio/protection.json'), '{}');
  await denied(visible);
  withheld(await status(id, second.src));
});

test('a changed playback copy invalidates its own sprite and keeps the original audio usable', async () => {
  const {id, src} = await fixture();
  const proxy = projectPath(id, 'proxies/Shot.mp4');
  await fs.mkdir(path.dirname(proxy), {recursive: true});
  await fs.writeFile(proxy, sample);
  const [sprite, peaks] = await previews(id, src);
  assert.equal((await status(id, src)).film.status, 'ready');
  await fs.unlink(proxy);
  await denied([sprite]);
  assert.equal((await fetch(base + peaks)).status, 200);
});

test('a linked timeline cache directory cannot be read or cleared', async () => {
  const {id, src} = await fixture();
  const [sprite] = await previews(id, src);
  const moved = path.join(root, 'elsewhere');
  await fs.rename(cache, moved);
  try {
    await fs.symlink(moved, cache);
    await denied([sprite]);
    const before = await fs.readdir(moved);
    await assert.rejects(timeline.clearDesktopTimeline());
    assert.deepEqual(await fs.readdir(moved), before);
  } finally {
    await fs.unlink(cache);
    await fs.rename(moved, cache);
  }
});

test('legacy browser routes still serve filmstrips and peaks from non-raw sources', async () => {
  const sandbox = path.join(root, 'browser');
  const folder = path.join(sandbox, 'videos', 'project', 'capcut', 'shots');
  await fs.mkdir(folder, {recursive: true});
  await fs.writeFile(path.join(folder, 'shot.mp4'), sample);
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import express from 'express';
    import assert from 'node:assert/strict';
    import {once} from 'node:events';
    import {registerTimelineMedia} from './server/timelineMedia.ts';
    import {registerDesktopStorage} from './server/desktopStorage.ts';
    const app = express();
    registerTimelineMedia(app);
    registerDesktopStorage(app);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const src = 'capcut/shots/shot.mp4';
    try {
      assert.equal((await fetch(base + '/api/desktop/storage')).status, 404);
      for (let i = 0; i < 30; i++) {
        const status = await fetch(base + '/api/timeline/project/status', {method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({items:[{src, film:true, peaks:true}]})});
        const item = (await status.json()).sources[src];
        if (item.status === 'pending') continue;
        for (const kind of [item.film,item.peaks]) {
          assert.equal(kind.status, 'ready');
          const file = await fetch(base + kind.url);
          assert.equal(file.status, 200);
          assert.match(file.headers.get('cache-control'), /immutable/);
        }
        break;
      }
      assert.ok((await fetch(base + '/api/timeline/stats').then(r => r.json())).cache.files >= 3);
    } finally {server.close(); server.closeAllConnections();}
  `], {env: {STUDIO_REPO: sandbox, STUDIO_TIMELINE_MIN_FREE_MB: '0', PATH: process.env.PATH}});
});

test('a disk cache file replaced before restart cannot be adopted as a fresh preview or erased', async () => {
  const {id, src} = await fixture();
  await timeline.clearDesktopTimeline();
  await previews(id, src);
  const file = path.join(cache, (await fs.readdir(cache)).find(name => name.endsWith('.film.jpg'))!);
  await fs.writeFile(file, 'user replacement');
  const next: typeof timeline = await import('../server/timelineMedia.ts?restart=' + Date.now());
  const reopened = express();
  next.registerTimelineMedia(reopened);
  const origin = await listen(reopened);
  const retried = await status(id, src, origin);
  assert.notEqual(retried.film.status, 'ready');
  await next.clearDesktopTimeline();
  assert.equal(await fs.readFile(file, 'utf8'), 'user replacement');
});
