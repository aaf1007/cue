import test from 'node:test';
import assert from 'node:assert/strict';
import {insertBatch, isCurrent, isUsable, type BatchRequest} from '../src/batchEdit.ts';
import {InvalidSourceRange} from '../src/mediaEdit.ts';
import {emptyEdit, type EditDoc, type MediaInfo} from '../shared/types.ts';

const recording = (name: string, duration: number): MediaInfo => ({
  src: `raw/${name}.mp4`, width: 720, height: 1280, duration, rotation: 0, hdr: false, thumb: null, proxy: null,
});
const walk = recording('walk', 8.5);
const blink = recording('blink', 1.2);
const rain = recording('rain', 4);
const library = [blink, rain, walk];
const edit: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'first', src: 'raw/coffee.mp4', in: 0.5, out: 3.5, speed: 2, blur: [{x: 0, y: 0, w: 0.1, h: 0.1}]},
    {id: 'last', src: 'raw/train.mp4', in: 0, out: 2.25},
  ],
  texts: [{id: 'caption', kind: 'caption', clip: 'last', text: 'morning commute'}],
};

test('a batch goes after the chosen shot in the picked order, cut to the shorter recording', () => {
  const before = structuredClone(edit);
  const cut = insertBatch({edit, library, request: {sources: [walk, blink, rain], seconds: 2.5, afterId: 'first'}});
  const added = cut.edit.clips.slice(1, 4);
  assert.deepEqual(added.map(({src, in: start, out}) => [src, start, out]), [[walk.src, 0, 2.5], [blink.src, 0, 1.2], [rain.src, 0, 2.5]]);
  assert.equal(new Set(cut.edit.clips.map(clip => clip.id)).size, 5);
  assert.equal(cut.edit.clips[0], edit.clips[0]);
  assert.equal(cut.edit.clips[4], edit.clips[1]);
  assert.equal(cut.edit.texts, edit.texts);
  assert.deepEqual(edit, before);
  // The last new shot, as after separate quick adds: 45 frames of the first shot, then 75 and 36.
  assert.equal(cut.id, added[2].id);
  assert.equal(cut.frame, 156);
});

test('without a chosen shot a batch is appended, or starts an empty cut', () => {
  const request: BatchRequest = {sources: [rain, walk], seconds: 1};
  assert.deepEqual(insertBatch({edit, library, request}).edit.clips.map(clip => clip.src),
    ['raw/coffee.mp4', 'raw/train.mp4', rain.src, walk.src]);
  const cut = insertBatch({edit: emptyEdit(), library, request});
  assert.deepEqual(cut.edit.clips.map(clip => clip.src), [rain.src, walk.src]);
  assert.equal(cut.frame, 30);
});

test('an invalid length, stale footage or a missing shot refuses the whole batch', () => {
  const before = structuredClone(edit);
  const valid: BatchRequest = {sources: [walk, rain], seconds: 2.5, afterId: 'first'};
  const refused: BatchRequest[] = [
    ...[NaN, Infinity, 0, -1, 0.05].map(seconds => ({...valid, seconds})),
    {...valid, sources: []},
    {...valid, sources: [walk, recording('deleted', 3)]},
    {...valid, sources: [walk, {...rain, duration: 6}]},
    {...valid, afterId: 'removed'},
  ];
  for (const request of refused) assert.throws(() => insertBatch({edit, library, request}), InvalidSourceRange);
  assert.deepEqual(edit, before);
});

test('a finished preview copy keeps a pick current, and a recording without a length is not offered', () => {
  assert.equal(isCurrent(walk, [{...walk, proxy: 'proxies/walk.mp4', thumb: 'thumbs/walk.jpg'}]), true);
  assert.deepEqual([walk, recording('empty', 0), recording('unknown', NaN)].filter(isUsable), [walk]);
});
