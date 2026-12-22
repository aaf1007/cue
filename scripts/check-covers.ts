import assert from 'node:assert/strict';
import {test} from 'node:test';
import {frameCandidates, sampleFrames} from '../server/assistantProvider.ts';
import {suggestionPosters} from '../server/privacy.ts';
import {projectCover, readCut, type Cut} from '../server/covers.ts';
import {emptyEdit, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';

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

// Chat frames and suggestion posters: which shots are left to draw, with no video read.
const source = (src: string, proxy: string | null): MediaInfo => ({src, duration: 5, width: 1080, height: 1920, rotation: 0, hdr: false, proxy, thumb: null});
const media = [source('raw/coffee.mp4', 'proxies/coffee.mp4'), source('raw/walk.mp4', 'proxies/walk.mp4')];
const coffee = clip('raw/coffee.mp4');
const coffeeFrame = {src: 'raw/coffee.mp4', at: 2, id: 'raw/coffee.mp4'};
const copies = ['raw/walk.mp4', 'proxies/walk.mp4', 'mezz/walk.mp4', 'raw/WALK.mp4', 'raw/walk.mov', 'raw/walk.mp4/.'];
const byHand = (src: string, fields: object): Clip => ({...clip(src), ...fields}) as Clip;
const doc = (...clips: Clip[]): EditDoc => ({...emptyEdit(), clips});

test('chat frames leave out every copy of a masked recording and keep the others', () => {
  for (const masked of copies) for (const other of copies) {
    assert.deepEqual(frameCandidates([clip(other), coffee, clip(masked, {blur})], media), [coffeeFrame], `${other} beside a masked ${masked}`);
  }
});

test('chat frames count malformed masks, and a mask on an unknown source protects everything', () => {
  for (const mask of [blur[0], {}, 'yes', true, [null]]) {
    const shots = [clip('proxies/walk.mp4'), byHand('raw/walk.mp4', {blur: mask}), coffee];
    assert.deepEqual(frameCandidates(shots, media), [coffeeFrame], JSON.stringify(mask));
  }
  for (const src of [7, null, '', ['raw/walk.mp4']]) {
    assert.deepEqual(frameCandidates([coffee, byHand('', {src, blur})], media), [], JSON.stringify(src));
    assert.deepEqual(frameCandidates([coffee, clip('raw/walk.mp4', {blur}), byHand('', {src})], media), [coffeeFrame], JSON.stringify(src));
  }
});

test('chat frames follow a source to the proxy it is read from', () => {
  const linked = [...media, source('raw/camera.mp4', 'proxies/walk.mp4')];
  assert.deepEqual(frameCandidates([clip('raw/camera.mp4'), coffee, clip('raw/walk.mp4', {blur})], linked), [coffeeFrame]);
  assert.deepEqual(frameCandidates([clip('proxies/walk.mp4'), coffee, clip('raw/camera.mp4', {blur})], linked), [coffeeFrame]);
});

test('clean footage and a project with no clips keep all their chat frames', () => {
  const clean = [clip('raw/walk.mp4', {blur: []}), byHand('proxies/walk.mp4', {blur: null}), coffee];
  assert.deepEqual(frameCandidates(clean, media).map((shot) => shot.src), ['raw/walk.mp4', 'proxies/walk.mp4', 'raw/coffee.mp4']);
  assert.deepEqual(frameCandidates([], media).map(({src, at}) => ({src, at})), [{src: 'raw/coffee.mp4', at: 2.5}, {src: 'raw/walk.mp4', at: 2.5}]);
});

test('sampling stops before a protected shot is read', async () => {
  // A stopped turn throws at the first shot left to read, so an empty list means there was none.
  const stopped = AbortSignal.abort();
  for (const src of copies) {
    assert.deepEqual(await sampleFrames('demo', [clip(src), clip('raw/walk.mp4', {blur})], media, stopped), [], src);
  }
  await assert.rejects(sampleFrames('demo', [clip('proxies/walk.mp4'), clip('raw/coffee.mp4', {blur})], media, stopped), {name: 'AbortError'});
});

test('suggestion posters leave out a recording masked before or after the change', () => {
  const poster = {src: 'raw/coffee.mp4', at: 2};
  for (const src of copies) {
    const changed = [clip(src), coffee];
    for (const mask of [blur, blur[0]]) {
      const masked = doc(byHand('raw/walk.mp4', {blur: mask}));
      assert.deepEqual(suggestionPosters(changed, masked, doc(...changed), media), [poster], `${src}, masked before`);
      assert.deepEqual(suggestionPosters(changed, doc(), doc(...masked.clips, ...changed), media), [poster], `${src}, masked after`);
    }
  }
  const clean = [clip('raw/walk.mp4'), coffee, clip('mezz/walk.mp4')];
  assert.deepEqual(suggestionPosters(clean, doc(), doc(...clean), media), [{src: 'raw/walk.mp4', at: 2}, poster]);
});
