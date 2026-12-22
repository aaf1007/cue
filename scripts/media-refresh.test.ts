import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs, {chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, test, type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {MediaInfo} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-refresh-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
process.env.STUDIO_TIMELINE_CACHE = path.join(root, 'timeline');
process.env.STUDIO_TIMELINE_MIN_FREE_MB = '0';
// Stands in for ffprobe: a file that says "playable" is a 2 s video with sound, any other is unreadable.
const bin = path.join(root, 'bin');
const probeLog = path.join(root, 'probes.log');
await mkdir(bin);
await writeFile(probeLog, '');
await writeFile(path.join(bin, 'ffprobe'), `#!/bin/sh
for file in "$@"; do :; done
echo "$file" >> "${probeLog}"
grep -q playable "$file" || exit 1
echo '{"streams":[{"codec_type":"video","width":1080,"height":1920},{"codec_type":"audio"}],"format":{"duration":"2"}}'
`, {mode: 0o755});
// Stands in for ffmpeg: a filmstrip of one frame at 0 s, and silence for a waveform.
await writeFile(path.join(bin, 'ffmpeg'), `#!/bin/sh
for out in "$@"; do :; done
case "$out" in *.jpg) echo strip > "$out"; echo '[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0' >&2;; esac
`, {mode: 0o755});
// Another ffmpeg, for makeProxies: it reads its recording, runs the script left for that kind of copy (once,
// with the recording's path), and only then writes what it had read.
const copyBin = path.join(root, 'copy-bin');
const whileReading = path.join(root, 'while-reading');
await mkdir(copyBin);
await writeFile(path.join(copyBin, 'ffmpeg'), `#!/bin/sh
while [ "$1" != -i ]; do shift; done
for out in "$@"; do :; done
footage=$(cat "$2")
script="${whileReading}.\${out##*.}"
if [ -f "$script" ]; then
  mv -f "$script" "$script.done"
  sleep 0.02 # past the tick of a coarse file clock
  sh "$script.done" "$2" || exit 1
fi
printf 'copy of %s' "$footage" > "$out"
`, {mode: 0o755});
process.env.PATH = bin + path.delimiter + process.env.PATH;
const {listMedia, makeProxies, renderSource} = await import('../server/media.ts');

const start = 1700000000;
const inProject = (project: string, rel: string): string => path.join(root, 'videos', project, rel);
async function put(project: string, rel: string, content: string, seconds: number): Promise<void> {
  const file = inProject(project, rel);
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, content);
  await utimes(file, start + seconds, start + seconds);
}

// A finished file moved over the one there: another inode, with the modification time it came with.
async function moveIn(project: string, rel: string, content: string, seconds: number): Promise<void> {
  await put(project, 'incoming', content, seconds);
  await rename(inProject(project, 'incoming'), inProject(project, rel));
}

async function onlySource(project: string): Promise<MediaInfo> {
  const media = await listMedia(project);
  assert.equal(media.length, 1);
  return media[0];
}

const probesIn = async (project: string): Promise<number> =>
  (await readFile(probeLog, 'utf8')).split('\n').filter(file => file.includes(`/${project}/`)).length;

const COPIES = ['proxies/a.mp4', 'thumbs/a.jpg', 'mezz/a.mp4'];
async function putCopies(project: string, seconds: number): Promise<void> {
  for (const copy of COPIES) await put(project, copy, 'playable copy', seconds);
}
// The preview, thumbnail and export file in use, in the order of COPIES.
async function inUse(project: string): Promise<(string | null)[]> {
  const {proxy, thumb} = await onlySource(project);
  return [proxy, thumb, await renderSource(project, 'raw/a.mp4')];
}

test('a repaired recording gets a revision that holds while the file stays the same', async () => {
  const unreadable: string[] = [];
  await put('repair', 'raw/broken.mp4', 'cut short', 0);
  assert.deepEqual(await listMedia('repair', src => unreadable.push(src)), []);
  assert.deepEqual(unreadable, ['raw/broken.mp4']);
  await put('repair', 'raw/broken.mp4', 'playable', 1);
  const repaired = await onlySource('repair');
  assert.equal(repaired.src, 'raw/broken.mp4');
  assert.match(repaired.revision ?? '', /^[\d.:]+$/); // size, times and inode only, no path
  const probes = await probesIn('repair');
  assert.deepEqual(await onlySource('repair'), repaired);
  assert.equal(await probesIn('repair'), probes);
});

test('another video of the same duration at the same path changes only the revision', async () => {
  await put('swap', 'raw/a.mp4', 'playable one', 0);
  const first = await onlySource('swap');
  await put('swap', 'raw/a.mp4', 'playable two', 1); // same size, later
  const later = await onlySource('swap');
  await put('swap', 'raw/a.mp4', 'playable three', 1); // same time, another size
  const resized = await onlySource('swap');
  assert.equal(new Set([first, later, resized].map(item => item.revision)).size, 3);
  for (const item of [later, resized]) assert.deepEqual({...item, revision: first.revision}, first);
});

for (const folder of ['proxies', 'mezz']) {
  test(`the revision follows the copy in ${folder}/ while the preview plays it`, async () => {
    const copy = folder + '/a.mp4';
    await put(folder, 'raw/a.mov', 'playable', 0);
    const original = await onlySource(folder);
    await put(folder, copy, 'copy', 1);
    const prepared = await onlySource(folder);
    await put(folder, copy, 'copy', 2); // made again at the same path
    const remade = await onlySource(folder);
    await put(folder, 'raw/a.mov', 'playable', 3); // replaced, so the copy is out of date
    const replaced = await onlySource(folder);
    assert.deepEqual([original, prepared, remade, replaced].map(item => item.proxy), [null, copy, copy, null]);
    assert.equal(new Set([original, prepared, remade, replaced].map(item => item.revision)).size, 4);
  });
}

// Every take here has the same size, and a time from before the copies of the first one were made.
const replacements: [name: string, write: typeof put, seconds: number][] = [
  ['same-time', moveIn, 0], ['backdated', moveIn, 2], ['in-place', put, 0],
];
for (const [name, write, seconds] of replacements) {
  test(`a ${name} replacement sets the old copies aside until they are made again`, async () => {
    await put(name, 'raw/a.mp4', 'playable one', 0);
    await putCopies(name, 5);
    const {revision} = await onlySource(name);
    assert.deepEqual(await inUse(name), COPIES);
    await delay(20); // past the tick of a coarse file clock
    await write(name, 'raw/a.mp4', 'playable two', seconds);
    assert.equal(await renderSource(name, 'raw/a.mp4'), 'raw/a.mp4', 'an export before the rescan');
    const replaced = await onlySource(name);
    assert.notEqual(replaced.revision, revision);
    assert.deepEqual(await inUse(name), [null, null, 'raw/a.mp4']);
    assert.deepEqual(await onlySource(name), replaced);
    assert.equal(await probesIn(name), 2);
    await putCopies(name, 6);
    assert.deepEqual(await inUse(name), COPIES);
  });
}

test('a chmod or a trip to an archive and back keeps the probe and every copy', async () => {
  await put('kept', 'raw/a.mp4', 'playable', 0);
  await putCopies('kept', 5);
  const before = await onlySource('kept');
  await delay(20);
  await chmod(inProject('kept', 'raw/a.mp4'), 0o600);
  assert.deepEqual(await onlySource('kept'), before);
  await rm(inProject('kept', 'raw/a.mp4'));
  assert.deepEqual(await listMedia('kept'), []);
  assert.equal(await renderSource('kept', 'raw/a.mp4'), 'mezz/a.mp4');
  await moveIn('kept', 'raw/a.mp4', 'playable', 0);
  assert.deepEqual(await onlySource('kept'), before);
  assert.deepEqual(await inUse('kept'), COPIES);
  assert.equal(await probesIn('kept'), 1);
});

test('an archived project with no originals renders from its mezzanine', async () => {
  await put('archived', 'mezz/a.mp4', 'copy', 0);
  assert.deepEqual(await listMedia('archived'), []);
  assert.equal(await renderSource('archived', 'raw/a.mp4'), 'mezz/a.mp4');
});

test('an export reads the probe cache only for a mezzanine it could use', async (t: TestContext) => {
  const mezz = inProject('unprepared', 'mezz/a.mp4');
  await put('unprepared', 'raw/a.mp4', 'playable', 0);
  await onlySource('unprepared');
  const reads = t.mock.method(fs, 'readFile').mock; // media.ts reads through this object, the helpers here do not
  assert.equal(await renderSource('unprepared', 'raw/a.mp4'), 'raw/a.mp4', 'no mezzanine');
  await put('unprepared', 'mezz/a.mp4', '', 5);
  assert.equal(await renderSource('unprepared', 'raw/a.mp4'), 'raw/a.mp4', 'an empty mezzanine');
  await rm(mezz);
  await mkdir(mezz);
  assert.equal(await renderSource('unprepared', 'raw/a.mp4'), 'raw/a.mp4', 'a folder in its place');
  assert.equal(reads.callCount(), 0);
  await rm(mezz, {recursive: true});
  await put('unprepared', 'mezz/a.mp4', 'copy', 5);
  assert.equal(await renderSource('unprepared', 'raw/a.mp4'), 'mezz/a.mp4');
  assert.equal(reads.callCount(), 1);
});

test('a cache with only sizes and times is used without probing, then notices a replacement', async () => {
  await put('older', 'raw/a.mp4', 'playable one', 0);
  await putCopies('older', 5);
  const info = {src: 'raw/a.mp4', duration: 3, width: 1080, height: 1920, rotation: 0, hdr: false};
  await put('older', '.studio/probe.json', JSON.stringify({'raw/a.mp4': {key: `12:${start * 1000}`, info}}), 0);
  assert.equal((await onlySource('older')).duration, 3);
  assert.deepEqual(await inUse('older'), COPIES);
  assert.equal(await probesIn('older'), 0);
  await delay(20);
  await moveIn('older', 'raw/a.mp4', 'playable two', 0);
  assert.equal((await onlySource('older')).duration, 2);
  assert.deepEqual(await inUse('older'), [null, null, 'raw/a.mp4']);
});

test('a read-only project with an older cache still lists its recording and copies', async () => {
  await put('locked', 'raw/a.mp4', 'playable', 0);
  await putCopies('locked', 5);
  const info = {src: 'raw/a.mp4', duration: 3, width: 1080, height: 1920, rotation: 0, hdr: false};
  await put('locked', '.studio/probe.json', JSON.stringify({'raw/a.mp4': {key: `8:${start * 1000}`, info}}), 0);
  const folders = ['raw', '.studio'].map(folder => inProject('locked', folder));
  for (const folder of folders) await chmod(folder, 0o555);
  try {
    assert.deepEqual(await inUse('locked'), COPIES);
    assert.equal(await probesIn('locked'), 0);
  } finally {
    for (const folder of folders) await chmod(folder, 0o755);
  }
});

async function prepareCopies(project: string): Promise<void> {
  const usual = process.env.PATH;
  process.env.PATH = copyBin + path.delimiter + usual;
  try {
    await makeProxies(project, () => {});
  } finally {
    process.env.PATH = usual;
  }
}

// What proxies/ and thumbs/ hold, with any temporary file left behind.
async function published(project: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const folder of ['proxies', 'thumbs']) {
    for (const file of await readdir(inProject(project, folder))) {
      found[`${folder}/${file}`] = await readFile(inProject(project, `${folder}/${file}`), 'utf8');
    }
  }
  return found;
}

// The other take, in "ready", has the same size and modification time.
const changes: [name: string, script: (ready: string) => string][] = [
  ['replaced', ready => `cp -p "${ready}" "$1.next" && mv -f "$1.next" "$1"`],
  ['overwritten', ready => `cat "${ready}" > "$1" && touch -r "${ready}" "$1"`],
  ['removed', () => 'rm "$1"'],
];
for (const [name, script] of changes) {
  for (const [kind, ext] of [['thumbnail', 'jpg'], ['proxy', 'mp4']]) {
    test(`a recording ${name} while its ${kind} is made refuses that copy until it is prepared again`, async () => {
      const project = `${name}-${ext}`;
      await put(project, 'raw/a.mp4', 'playable one', 0);
      await put(project, 'ready', 'playable two', 0);
      for (const copy of ['proxies/a.mp4', 'thumbs/a.jpg']) await put(project, copy, 'earlier copy', -5);
      await writeFile(`${whileReading}.${ext}`, script(inProject(project, 'ready')));
      await assert.rejects(prepareCopies(project), {message: 'raw/a.mp4 changed while it was being prepared. Rescan, then prepare it again.'});
      // The thumbnail comes first, so it was already published when the proxy is the one refused.
      assert.deepEqual(await published(project), {
        'proxies/a.mp4': 'earlier copy', 'thumbs/a.jpg': kind === 'proxy' ? 'copy of playable one' : 'earlier copy',
      });
      assert.deepEqual((await listMedia(project)).filter(item => item.proxy || item.thumb), []);
      if (name === 'removed') await put(project, 'raw/a.mp4', 'playable two', 0);
      await prepareCopies(project);
      assert.deepEqual(await published(project), {'proxies/a.mp4': 'copy of playable two', 'thumbs/a.jpg': 'copy of playable two'});
      const {proxy, thumb} = await onlySource(project);
      assert.deepEqual([proxy, thumb], ['proxies/a.mp4', 'thumbs/a.jpg']);
    });
  }
}

test('a copy that fails while its recording stays the same reports why', async () => {
  await put('failing', 'raw/a.mp4', 'playable', 0);
  await writeFile(`${whileReading}.mp4`, 'echo "no space left" >&2; exit 1');
  await assert.rejects(prepareCopies('failing'), /no space left/);
  assert.deepEqual(await published('failing'), {'thumbs/a.jpg': 'copy of playable'});
});

test('the filmstrip and waveform leave the copies of a replaced recording too', async () => {
  const express = (await import('express')).default;
  const {registerTimelineMedia} = await import('../server/timelineMedia.ts');
  const app = express();
  registerTimelineMedia(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/timeline/strip/status`;
  const body = JSON.stringify({items: [{src: 'raw/a.mp4', film: true, peaks: true}]});
  type Answer = {sources: Record<string, {film: {from?: string}; peaks: {from?: string}}>; retryMs: number | null};
  const madeFrom = async (): Promise<(string | undefined)[]> => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
      const {sources, retryMs} = await response.json() as Answer;
      if (retryMs === null) return [sources['raw/a.mp4'].film.from, sources['raw/a.mp4'].peaks.from];
      await delay(50);
    }
    throw new Error('The timeline media never settled.');
  };
  try {
    await put('strip', 'raw/a.mp4', 'playable one', 0);
    await putCopies('strip', 5);
    await onlySource('strip');
    assert.deepEqual(await madeFrom(), ['proxy', 'mezz']);
    await delay(20);
    await moveIn('strip', 'raw/a.mp4', 'playable two', 2);
    assert.deepEqual(await madeFrom(), ['original', 'original'], 'asked before the rescan is answered');
    await onlySource('strip');
    assert.deepEqual(await madeFrom(), ['original', 'original']);
    await putCopies('strip', 6);
    assert.deepEqual(await madeFrom(), ['proxy', 'mezz']);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
