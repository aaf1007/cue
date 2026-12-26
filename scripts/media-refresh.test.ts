import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs, {chmod, cp, link, mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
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
// Stands in for ffmpeg: a filmstrip of one frame at 0 s, silence for a waveform, and for a frame
// written to stdout, the content of the file it is from.
await writeFile(path.join(bin, 'ffmpeg'), `#!/bin/sh
for out in "$@"; do :; done
case "$out" in
  *.jpg) echo strip > "$out"; echo '[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0' >&2;;
  -) while [ "$1" != -i ]; do shift; done; cat "$2";;
esac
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
const {importMedia, listMedia, makeProxies, renderSource} = await import('../server/media.ts');
const {sampleFrames} = await import('../server/assistantProvider.ts');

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

// Copies made at different times are of different takes here, so their content differs too.
const COPIES = ['proxies/a.mp4', 'thumbs/a.jpg', 'mezz/a.mp4'];
async function putCopies(project: string, seconds: number): Promise<void> {
  for (const copy of COPIES) await put(project, copy, `playable ${copy} ${seconds}`, seconds);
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

// Copying or hard-linking a file gives it a new change time, so the copies set aside are remembered by themselves.
test('copies of the earlier take stay set aside once the project is duplicated or they are linked elsewhere', async () => {
  await put('variant', 'raw/a.mp4', 'playable one', 0);
  await putCopies('variant', 5);
  await onlySource('variant');
  await delay(20); // past the tick of a coarse file clock
  await moveIn('variant', 'raw/a.mp4', 'playable two', 2);
  const setAside = [null, null, 'raw/a.mp4'];
  assert.deepEqual(await inUse('variant'), setAside);
  await cp(inProject('variant', ''), inProject('variant-2', ''), {recursive: true, preserveTimestamps: true});
  assert.deepEqual(await inUse('variant-2'), setAside, 'in the duplicate');
  // rsync and zip keep whole seconds, a plain copy the time it was made.
  for (const [project, seconds] of [['variant-3', null], ['variant-4', 9]] as const) {
    await cp(inProject('variant', ''), inProject(project, ''), {recursive: true});
    for (const file of ['raw/a.mp4', ...COPIES]) {
      const at = seconds === null ? Math.floor((await fs.stat(inProject('variant', file))).mtimeMs / 1000) : start + seconds;
      await utimes(inProject(project, file), at, at);
    }
    assert.deepEqual(await inUse(project), setAside, project);
    assert.deepEqual(await inUse(project), setAside, project + ', scanned again');
  }
  for (const copy of COPIES) await link(inProject('variant', copy), inProject('variant', copy + '.linked'));
  assert.deepEqual(await inUse('variant'), setAside, 'after linking');
  for (const project of ['variant', 'variant-2']) {
    await putCopies(project, 6);
    assert.deepEqual(await inUse(project), COPIES, 'made again');
  }
});

test('an earlier take that comes back takes its own copies with it, and leaves those of the other', async () => {
  await put('returned', 'raw/a.mp4', 'playable one', 0);
  await putCopies('returned', 5);
  await onlySource('returned');
  await delay(20);
  await moveIn('returned', 'raw/a.mp4', 'playable two', 2);
  await onlySource('returned');
  await putCopies('returned', 6);
  assert.deepEqual(await inUse('returned'), COPIES, 'copies of the second take');
  await delay(20);
  await moveIn('returned', 'raw/a.mp4', 'playable one', 0);
  assert.deepEqual(await inUse('returned'), [null, null, 'raw/a.mp4'], 'the first take beside copies of the second');
  await delay(20);
  await putCopies('returned', 5);
  assert.deepEqual(await inUse('returned'), COPIES, 'its own copies again');
});

test('a library scanned before copies were set aside gets its list on the next scan, once', async () => {
  await put('unlisted', 'raw/a.mp4', 'playable one', 0);
  await putCopies('unlisted', 5);
  await onlySource('unlisted');
  await delay(20);
  await moveIn('unlisted', 'raw/a.mp4', 'playable two', 2);
  await onlySource('unlisted');
  const cache = inProject('unlisted', '.studio/probe.json');
  const {'raw/a.mp4': {setAside, ...row}} = JSON.parse(await readFile(cache, 'utf8'));
  assert.equal(setAside.length, 3);
  await writeFile(cache, JSON.stringify({'raw/a.mp4': row}));
  await onlySource('unlisted');
  await cp(inProject('unlisted', ''), inProject('unlisted-2', ''), {recursive: true, preserveTimestamps: true});
  assert.deepEqual(await inUse('unlisted-2'), [null, null, 'raw/a.mp4']);
  const {mtimeMs} = await fs.stat(cache);
  await delay(20);
  await onlySource('unlisted');
  assert.equal((await fs.stat(cache)).mtimeMs, mtimeMs, 'nothing new to write');
});

test('archiving a replaced recording does not bring back the mezzanine of the take before it', async () => {
  await put('retired', 'raw/a.mp4', 'playable one', 0);
  await putCopies('retired', 5);
  await onlySource('retired');
  await delay(20);
  await moveIn('retired', 'raw/a.mp4', 'playable two', 2);
  await onlySource('retired');
  await rm(inProject('retired', 'raw/a.mp4'));
  assert.equal(await renderSource('retired', 'raw/a.mp4'), 'raw/a.mp4');
  await put('retired', 'mezz/a.mp4', 'copy of two', 6);
  assert.equal(await renderSource('retired', 'raw/a.mp4'), 'mezz/a.mp4');
});

test('a renamed recording keeps its copies, and what is known of an earlier take', async () => {
  await put('renamed', 'raw/a.MOV', 'playable one', 0);
  await putCopies('renamed', 5);
  await onlySource('renamed');
  await rename(inProject('renamed', 'raw/a.MOV'), inProject('renamed', 'raw/a.mp4'));
  const {src, proxy, thumb} = await onlySource('renamed');
  assert.deepEqual([src, proxy, thumb], ['raw/a.mp4', 'proxies/a.mp4', 'thumbs/a.jpg']);
  assert.deepEqual(await inUse('renamed'), COPIES);
  assert.equal(await probesIn('renamed'), 1);
  await delay(20);
  await moveIn('renamed', 'raw/a.mp4', 'playable two', 2);
  assert.deepEqual(await inUse('renamed'), [null, null, 'raw/a.mp4']);
  await rename(inProject('renamed', 'raw/a.mp4'), inProject('renamed', 'raw/a.m4v'));
  const again = await onlySource('renamed');
  assert.deepEqual([again.src, again.proxy, again.thumb], ['raw/a.m4v', null, null]);
  assert.equal(await renderSource('renamed', 'raw/a.m4v'), 'raw/a.m4v');
});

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

const blankCaches: [name: string, content: string][] = [
  ['null', 'null'], ['number', '7'], ['text', '"cache"'], ['array', '[]'], ['cut-short', '{"raw/a.mp4": {'],
];
for (const [name, content] of blankCaches) {
  test(`a ${name} cache counts as blank and is repaired by one scan`, async () => {
    const project = `cache-${name}`;
    await put(project, 'raw/a.mp4', 'playable', 0);
    await putCopies(project, 5);
    await put(project, '.studio/probe.json', content, 0);
    assert.equal(await renderSource(project, 'raw/a.mp4'), 'mezz/a.mp4', 'an export before the rescan');
    const listed = await onlySource(project);
    assert.equal(listed.duration, 2);
    assert.deepEqual(await onlySource(project), listed);
    assert.deepEqual(await inUse(project), COPIES);
    assert.equal(await probesIn(project), 1);
  });
}

test('only the rows without usable info are probed again', async () => {
  const key = `8:${start * 1000}`;
  const rowFor = (src: string, flaw: object): object =>
    ({key, info: {src, duration: 3, width: 1080, height: 1920, rotation: 0, hdr: false, ...flaw}});
  const flaws: object[] = [
    {src: 'raw/healthy.mp4'}, {duration: '3'}, {duration: undefined}, {duration: 'endless'}, {duration: 0},
    {width: null}, {height: -1}, {rotation: '90'}, {hdr: 'no'},
  ];
  const rows: Record<string, unknown> = {
    'raw/healthy.mp4': rowFor('raw/healthy.mp4', {}), 'raw/no-row.mp4': null, 'raw/list.mp4': [], 'raw/no-info.mp4': {key},
    ...Object.fromEntries(flaws.map((flaw, i) => [`raw/${i}.mp4`, rowFor(`raw/${i}.mp4`, flaw)])),
  };
  const sources = Object.keys(rows).sort();
  for (const src of sources) await put('rows', src, 'playable', 0);
  await put('rows', '.studio/probe.json', JSON.stringify(rows).replace('"endless"', '1e999'), 0); // parsed as Infinity
  const media = await listMedia('rows');
  assert.deepEqual(media.map(({src, duration}) => [src, duration]), sources.map(src => [src, src === 'raw/healthy.mp4' ? 3 : 2]));
  assert.equal(await probesIn('rows'), sources.length - 1);
  assert.deepEqual(await listMedia('rows'), media);
  assert.equal(await probesIn('rows'), sources.length - 1, 'the repaired rows are used');
});

for (const replaced of [false, true]) {
  test(`a damaged row keeps what still holds for a recording that was ${replaced ? '' : 'never '}replaced`, async () => {
    const project = replaced ? 'damaged-replaced' : 'damaged-original';
    const cache = inProject(project, '.studio/probe.json');
    await put(project, 'raw/a.mp4', 'playable one', 0);
    await putCopies(project, 5);
    await onlySource(project);
    await delay(20); // past the tick of a coarse file clock
    if (replaced) await moveIn(project, 'raw/a.mp4', 'playable two', 0);
    const listed = await onlySource(project);
    const rows = JSON.parse(await readFile(cache, 'utf8'));
    const row = rows['raw/a.mp4'];
    const damages: object[] = [
      {...row, info: {...row.info, duration: '2'}}, {...row, sample: 7}, {...row, key: null}, {replacedAt: row.replacedAt},
    ];
    for (const damaged of damages) {
      await put(project, '.studio/probe.json', JSON.stringify({'raw/a.mp4': damaged}), 0);
      assert.equal(await renderSource(project, 'raw/a.mp4'), replaced ? 'raw/a.mp4' : 'mezz/a.mp4', 'an export before the rescan');
      assert.deepEqual(await onlySource(project), listed);
      // Which take the copies set aside are of is lost with the sample, not that they are set aside.
      const withoutTakes = (text: string): unknown => JSON.parse(text, (key, value) => (key === 'setAside' ? value.map((entry: string) => entry.replace(/^.*:/, '')) : value));
      assert.deepEqual(withoutTakes(await readFile(cache, 'utf8')), withoutTakes(JSON.stringify(rows)));
    }
  });
}

async function prepareCopies(project: string): Promise<void> {
  const usual = process.env.PATH;
  process.env.PATH = copyBin + path.delimiter + usual;
  try {
    await makeProxies(project, () => {});
  } finally {
    process.env.PATH = usual;
  }
}

// What proxies/ and thumbs/ hold at any depth, with any temporary file left behind.
async function published(project: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const folder of ['proxies', 'thumbs']) {
    for (const entry of await readdir(inProject(project, folder), {recursive: true, withFileTypes: true})) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      found[path.relative(inProject(project, ''), file)] = await readFile(file, 'utf8');
    }
  }
  return found;
}

const hashOf = (src: string): string => createHash('sha1').update(path.basename(src)).digest('hex');
// The proxy and thumbnail of a recording that shares its stem, and the flat files with the same names.
const ownCopies = (src: string): string[] => [`proxies/by-source/${hashOf(src)}.mp4`, `thumbs/by-source/${hashOf(src)}.jpg`];
const flatCopies = (src: string): string[] => ownCopies(src).map(copy => copy.replace('by-source/', ''));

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

for (const [change, script] of [['chmod', 'chmod 600 "$1"'], ['hard link', 'ln "$1" "$1.linked"']]) {
  test(`a ${change} while a proxy is made keeps the proxy and the queue going`, async () => {
    const project = `touched-${change.replace(' ', '-')}`;
    for (const name of ['a', 'b']) await put(project, `raw/${name}.mp4`, `playable ${name}`, 0);
    await writeFile(`${whileReading}.mp4`, script);
    await prepareCopies(project);
    assert.deepEqual((await listMedia(project)).map(item => item.proxy), ['proxies/a.mp4', 'proxies/b.mp4']);
  });
}

test('a copy made again counts even when it comes out the same as the one set aside', async () => {
  await put('retagged', 'raw/a.mp4', 'playable one', 0);
  for (const copy of ['proxies/a.mp4', 'thumbs/a.jpg']) await put('retagged', copy, 'copy of playable two', 5);
  await onlySource('retagged');
  await delay(20);
  await moveIn('retagged', 'raw/a.mp4', 'playable two', 2); // as after an edit to the recording's metadata
  const {proxy, thumb} = await onlySource('retagged');
  assert.deepEqual([proxy, thumb], [null, null]);
  await prepareCopies('retagged');
  const again = await onlySource('retagged');
  assert.deepEqual([again.proxy, again.thumb], ['proxies/a.mp4', 'thumbs/a.jpg']);
});

test('a copy that fails while its recording stays the same reports why', async () => {
  await put('failing', 'raw/a.mp4', 'playable', 0);
  await writeFile(`${whileReading}.mp4`, 'echo "no space left" >&2; exit 1');
  await assert.rejects(prepareCopies('failing'), /no space left/);
  assert.deepEqual(await published('failing'), {'thumbs/a.jpg': 'copy of playable'});
});

// Each pair has one stem to a Mac, so one set of old copies. In the order they are listed.
const pairs: [difference: string, red: string, green: string][] = [
  ['extension', 'raw/take.mov', 'raw/take.mp4'],
  ['case', 'raw/Take.MOV', 'raw/take.mp4'],
  ['unicode', 'raw/cafe\u0301.mov', 'raw/caf\u00e9.mp4'],
];
for (const [difference, red, green] of pairs) {
  test(`two recordings with one stem (${difference}) never share a copy`, async () => {
    const project = `shared-${difference}`;
    const stem = path.parse(green).name;
    const old = [`proxies/${stem}.mp4`, `thumbs/${stem}.jpg`, `mezz/${stem}.mp4`, ...flatCopies(red), ...flatCopies(green)];
    await put(project, red, 'playable red', 0);
    await put(project, green, 'playable green', 0);
    for (const copy of old) await put(project, copy, 'playable old copy', 5);
    const exported = (): Promise<string[]> => Promise.all([red, green].map(src => renderSource(project, src)));
    // What each recording's preview and thumbnail show.
    const shown = async (): Promise<Record<string, (string | null)[]>> => {
      const found: Record<string, (string | null)[]> = {};
      for (const {src, proxy, thumb} of await listMedia(project)) {
        found[src] = await Promise.all([proxy, thumb].map(copy => copy && readFile(inProject(project, copy), 'utf8')));
      }
      return found;
    };
    const copyOf = (take: string): string[] => Array<string>(2).fill(`copy of playable ${take}`);

    assert.deepEqual(await exported(), [red, green], 'an export before any scan');
    assert.deepEqual(await shown(), {[red]: [null, null], [green]: [null, null]});
    await prepareCopies(project);
    assert.deepEqual(await shown(), {[red]: copyOf('red'), [green]: copyOf('green')});
    assert.deepEqual(await exported(), [red, green]);
    const prepared = await listMedia(project);
    assert.deepEqual(prepared.map(({proxy, thumb}) => [proxy, thumb]), [red, green].map(ownCopies));
    assert.equal(Object.keys(await published(project)).length, 10, 'the six old copies, two each, and nothing temporary');

    await rm(inProject(project, red));
    assert.deepEqual(await listMedia(project), prepared.slice(1));
    assert.deepEqual(await exported(), [red, green], 'the old mezzanine can still be of either one');
    await moveIn(project, red, 'playable red', 0);
    assert.deepEqual(await listMedia(project), prepared, 'back from an archive');
    await delay(20); // past the tick of a coarse file clock
    await moveIn(project, red, 'playable new', 0);
    assert.deepEqual(await shown(), {[red]: [null, null], [green]: copyOf('green')}, 'replaced');
    await prepareCopies(project);
    assert.deepEqual(await shown(), {[red]: copyOf('new'), [green]: copyOf('green')});
    for (const copy of old) assert.equal(await readFile(inProject(project, copy), 'utf8'), 'playable old copy');
  });
}

test('folders for copies are made only when a copy goes in them', async () => {
  const foldersIn = async (rel: string): Promise<string[]> =>
    (await readdir(inProject('folders', rel), {withFileTypes: true})).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  await put('folders', 'raw/broken.mp4', 'cut short', 0);
  await prepareCopies('folders');
  assert.deepEqual(await foldersIn(''), ['.studio', 'raw'], 'nothing to prepare');
  await put('folders', 'raw/take.mp4', 'playable green', 0);
  await prepareCopies('folders');
  assert.deepEqual(await published('folders'), {'proxies/take.mp4': 'copy of playable green', 'thumbs/take.jpg': 'copy of playable green'});
  await put('folders', 'raw/take.mov', 'playable red', 0);
  await listMedia('folders');
  await renderSource('folders', 'raw/take.mov');
  for (const folder of ['proxies', 'thumbs']) assert.deepEqual(await foldersIn(folder), [], 'a scan of two takes');
  await prepareCopies('folders');
  for (const folder of ['proxies', 'thumbs']) assert.deepEqual(await foldersIn(folder), ['by-source']);
});

test('imports named like the copies of two takes, or their folder, keep that name and get copies of their own', async () => {
  const importAs = (name: string): Promise<string> => importMedia('beside', name, Readable.from([`playable ${name}`]));
  await put('beside', 'raw/take.mov', 'playable red', 0);
  await put('beside', 'raw/take.mp4', 'playable green', 0);
  await prepareCopies('beside');
  const copies = await published('beside');
  assert.deepEqual(Object.keys(copies).sort(), ['raw/take.mov', 'raw/take.mp4'].flatMap(ownCopies).sort(), 'nothing to take for a cover');
  for (const stem of [hashOf('raw/take.mov'), 'by-source']) {
    assert.equal(await importAs(`${stem}.mp4`), `raw/${stem}.mp4`);
    copies[`proxies/${stem}.mp4`] = copies[`thumbs/${stem}.jpg`] = `copy of playable ${stem}.mp4`;
  }
  await prepareCopies('beside');
  assert.deepEqual(await published('beside'), copies);
  assert.equal(await importAs('take.mkv'), 'raw/take-2.mkv', 'a stem in use');
});

test('frames for the assistant come from the hashed proxy of a listed recording, and no other nested path', async () => {
  const [red, green] = ['raw/take.mov', 'raw/take.mp4'];
  await put('sampled', red, 'playable red', 0);
  await put('sampled', green, 'playable green', 0);
  await prepareCopies('sampled');
  const media = await listMedia('sampled');
  const framesOf = async (sources: string[], listed: MediaInfo[] = media): Promise<string[]> => {
    const clips = sources.map(src => ({id: src, src, in: 0, out: 2}));
    const samples = await sampleFrames('sampled', clips, listed, new AbortController().signal);
    return samples.map(({jpeg}) => jpeg.toString());
  };
  const both = ['copy of playable red', 'copy of playable green'];
  assert.deepEqual(await framesOf([red, green]), both);
  assert.deepEqual([...new Set(await framesOf([]))], both, 'no clips yet: some from each');
  assert.deepEqual(await framesOf([ownCopies(red)[0]]), [], 'a clip of the proxy itself');

  const hash = hashOf(red);
  const refused = [
    `proxies/other/${hash}.mp4`, `proxies/by-source/more/${hash}.mp4`, `mezz/by-source/${hash}.mp4`, `raw/by-source/${hash}.mp4`,
    'proxies/by-source/take.mp4', `proxies/by-source/${hash.slice(1)}.mp4`, `proxies/by-source/${hash}0.mp4`,
    `proxies/by-source/${hash.toUpperCase()}.mp4`, `proxies/by-source/${hash}.mov`, `proxies/by-source/${hash}.avi`,
  ];
  for (const proxy of refused) {
    await put('sampled', proxy, 'playable', 5); // there to be read, so only its path keeps it out
    assert.deepEqual(await framesOf([red], [{...media[0], proxy}]), [], proxy);
  }
});

for (const [state, content] of [['readable', 'playable red'], ['unreadable', 'cut short']]) {
  test(`a ${state} recording that left after a scan still claims the old copies`, async () => {
    const project = `left-${state}`;
    await put(project, 'raw/a.mov', content, 0);
    await put(project, 'raw/a.mp4', 'playable green', 0);
    await putCopies(project, 5);
    await listMedia(project);
    await rm(inProject(project, 'raw/a.mov'));
    assert.deepEqual(await inUse(project), [null, null, 'raw/a.mp4']);
    await rm(inProject(project, 'raw/a.mp4'));
    assert.equal(await renderSource(project, 'raw/a.mp4'), 'raw/a.mp4', 'with both archived');
  });
}

test('a missing original does not borrow the mezzanine of the recording that is there', async () => {
  await put('missing', 'raw/a.mp4', 'playable', 0);
  await putCopies('missing', 5);
  assert.equal(await renderSource('missing', 'raw/a.mov'), 'raw/a.mov');
  assert.deepEqual(await inUse('missing'), COPIES);
});

test('a scan lists raw/ once, however many recordings have a mezzanine', async (t: TestContext) => {
  for (const name of ['a', 'b', 'c']) {
    await put('once', `raw/${name}.mov`, 'playable', 0);
    await put('once', `mezz/${name}.mp4`, 'copy', 5);
  }
  const listings = t.mock.method(fs, 'readdir').mock;
  assert.deepEqual((await listMedia('once')).map(item => item.proxy), ['mezz/a.mp4', 'mezz/b.mp4', 'mezz/c.mp4']);
  assert.equal(listings.callCount(), 1);
});

test('an import avoids a stem that is taken in another Unicode form', async () => {
  await put('import', 'raw/caf\u00e9.mov', 'playable', 0);
  assert.equal(await importMedia('import', 'cafe\u0301.mp4', Readable.from(['playable'])), 'raw/cafe\u0301-2.mp4');
});

test('the filmstrip and waveform leave the copies of a replaced recording too, and those two recordings claim', async () => {
  const express = (await import('express')).default;
  const {registerTimelineMedia} = await import('../server/timelineMedia.ts');
  const app = express();
  registerTimelineMedia(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  type Answer = {sources: Record<string, {film: {from?: string}; peaks: {from?: string}}>; retryMs: number | null};
  const madeFrom = async (project: string = 'strip', src: string = 'raw/a.mp4'): Promise<(string | undefined)[]> => {
    const url = `${origin}/api/timeline/${project}/status`;
    const body = JSON.stringify({items: [{src, film: true, peaks: true}]});
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
      const {sources, retryMs} = await response.json() as Answer;
      if (retryMs === null) return [sources[src].film.from, sources[src].peaks.from];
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

    const takes = ['raw/a.mov', 'raw/a.mp4'];
    for (const src of takes) await put('strip-shared', src, `playable ${src}`, 0);
    await putCopies('strip-shared', 5);
    for (const src of takes) assert.deepEqual(await madeFrom('strip-shared', src), ['original', 'original'], src);
    await prepareCopies('strip-shared');
    for (const src of takes) assert.deepEqual(await madeFrom('strip-shared', src), ['proxy', 'original'], src);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
