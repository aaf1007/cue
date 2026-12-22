import assert from 'node:assert/strict';
import {test} from 'node:test';
import {projectCover, readCut, type Cut} from '../server/covers.ts';
import {emptyEdit, type Clip} from '../shared/types.ts';

const blur = [{x: 0.1, y: 0.1, w: 0.3, h: 0.2}];
const clip = (src: string, more: Partial<Clip> = {}): Clip => ({id: src, src, in: 1, out: 3, ...more});
const cut = (...clips: Clip[]): Cut => ({edit: {...emptyEdit(), clips}, readable: true});
const neutral = {cover: null};

test('an unmasked cut keeps its cover, its fallback thumbnail and its source frame', () => {
  const plain = cut(clip('raw/walk.mov'), clip('raw/coffee.mov', {blur: []}));
  assert.deepEqual(projectCover(plain, ['coffee.jpg', 'walk.jpg']), {cover: 'thumbs/walk.jpg'});
  assert.deepEqual(projectCover(plain, ['another.jpg', 'coffee.jpg']), {cover: 'thumbs/another.jpg'});
  assert.deepEqual(projectCover(plain, []), {cover: null, coverFrame: {src: 'raw/walk.mov', at: 2}});
});

test('a masked opening clip never shows its recording, with or without a cached thumbnail', () => {
  const opening = clip('raw/walk.mov', {blur});
  assert.deepEqual(projectCover(cut(opening), ['walk.jpg']), neutral);
  assert.deepEqual(projectCover(cut(opening), []), neutral);
  assert.deepEqual(projectCover(cut(opening, clip('raw/coffee.mov')), ['coffee.jpg', 'walk.jpg']), {cover: 'thumbs/coffee.jpg'});
  // On for part of the clip only: the thumbnail's own moment may be one it hides.
  assert.deepEqual(projectCover(cut(clip('raw/walk.mov', {blur: [{...blur[0], from: 1, to: 1.5}]})), ['walk.jpg']), neutral);
});

test('a mask on another use of the recording counts, whatever the case, folder or extension', () => {
  for (const src of ['raw/walk.mov', 'raw/WALK.MOV', 'proxies/walk.mp4', 'mezz/Walk.mp4']) {
    const reused = cut(clip('raw/walk.mov'), clip(src, {blur}));
    assert.deepEqual(projectCover(reused, ['walk.jpg']), neutral, src);
    assert.deepEqual(projectCover(reused, ['Walk.jpg']), neutral, src);
    assert.deepEqual(projectCover(reused, []), neutral, src);
  }
  const accented = cut(clip('raw/caf\u00e9.mov', {blur}));
  assert.deepEqual(projectCover(accented, ['cafe\u0301.jpg']), neutral);
});

test('the fallback skips masked recordings and, beside a mask, thumbnails the cut does not use', () => {
  const mixed = cut(clip('raw/train.mov'), clip('raw/coffee.mov', {blur}));
  assert.deepEqual(projectCover(mixed, ['coffee-2.jpg', 'coffee.jpg']), {cover: null, coverFrame: {src: 'raw/train.mov', at: 2}});
  assert.deepEqual(projectCover(mixed, ['coffee.jpg', 'train.jpg']), {cover: 'thumbs/train.jpg'});
});

test('footage with no cut keeps its thumbnail, but an unreadable edit gets a neutral cover', async () => {
  const missing = await readCut(Promise.resolve(null));
  assert.deepEqual(missing, {edit: null, readable: true});
  assert.deepEqual(projectCover(missing, ['coffee.jpg', 'walk.jpg']), {cover: 'thumbs/coffee.jpg'});
  assert.deepEqual(projectCover(missing, []), neutral);
  assert.deepEqual(projectCover(cut(), ['coffee.jpg']), {cover: 'thumbs/coffee.jpg'});
  for (const text of ['', '{"version": 2, "clips": [', 'null', '{"version": 2}', '{"version": 2, "clips": {}}']) {
    const broken = await readCut(Promise.resolve(text));
    assert.deepEqual(broken, {edit: null, readable: false}, text);
    assert.deepEqual(projectCover(broken, ['walk.jpg']), neutral, text);
  }
  assert.equal((await readCut(Promise.reject(new Error('EACCES')))).readable, false);
});

test('malformed masks and sources written by hand fail safe', async () => {
  const read = (clips: unknown[]): Promise<Cut> => readCut(Promise.resolve(JSON.stringify({...emptyEdit(), clips})));
  const box = await read([{...clip('raw/walk.mov'), blur: blur[0]}]);
  assert.deepEqual(projectCover(box, ['walk.jpg']), neutral);
  const unknown = await read([clip('raw/walk.mov'), {id: 'b', src: 7, in: 0, out: 1, blur}]);
  assert.deepEqual(projectCover(unknown, ['walk.jpg']), neutral);
  assert.deepEqual(projectCover(unknown, []), neutral);
  const unmasked = await read([{id: 'a', src: 7, in: 0, out: 1}]);
  assert.deepEqual(projectCover(unmasked, ['walk.jpg']), {cover: 'thumbs/walk.jpg'});
  assert.deepEqual(projectCover(unmasked, []), neutral);
});

test('a version 1 cut keeps its masks', async () => {
  const old = {version: 1, fps: 30, width: 1080, height: 1920, clips: [clip('raw/walk.mov', {blur})]};
  assert.deepEqual(projectCover(await readCut(Promise.resolve(JSON.stringify(old))), ['walk.jpg']), neutral);
});
