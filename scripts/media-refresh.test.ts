import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, utimes, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import type {MediaInfo} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-refresh-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
// Stands in for ffprobe: a file that says "playable" is a 2 s video, any other is unreadable.
const bin = path.join(root, 'bin');
await mkdir(bin);
await writeFile(path.join(bin, 'ffprobe'), `#!/bin/sh
for file in "$@"; do :; done
grep -q playable "$file" || exit 1
echo '{"streams":[{"codec_type":"video","width":1080,"height":1920}],"format":{"duration":"2"}}'
`, {mode: 0o755});
process.env.PATH = bin + path.delimiter + process.env.PATH;
const {listMedia} = await import('../server/media.ts');

const start = 1700000000;
async function put(project: string, rel: string, content: string, seconds: number): Promise<void> {
  const file = path.join(root, 'videos', project, rel);
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, content);
  await utimes(file, start + seconds, start + seconds);
}

async function onlySource(project: string): Promise<MediaInfo> {
  const media = await listMedia(project);
  assert.equal(media.length, 1);
  return media[0];
}

test('a repaired recording gets a revision that holds while the file stays the same', async () => {
  const unreadable: string[] = [];
  await put('repair', 'raw/broken.mp4', 'cut short', 0);
  assert.deepEqual(await listMedia('repair', src => unreadable.push(src)), []);
  assert.deepEqual(unreadable, ['raw/broken.mp4']);
  await put('repair', 'raw/broken.mp4', 'playable', 1);
  const repaired = await onlySource('repair');
  assert.equal(repaired.src, 'raw/broken.mp4');
  assert.match(repaired.revision ?? '', /^[\d.:]+$/); // size and time only, no path
  assert.deepEqual(await onlySource('repair'), repaired);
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
