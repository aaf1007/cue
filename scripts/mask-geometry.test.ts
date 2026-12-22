import test from 'node:test';
import assert from 'node:assert/strict';
import {dragMask, grabAreas, maskArea, masksAt, replaceMask, type MaskCorner} from '../src/maskGeometry.ts';
import {emptyEdit, type Box, type EditDoc} from '../shared/types.ts';

const CORNERS: MaskCorner[] = ['nw', 'ne', 'sw', 'se'];
const badge: Box = {x: 0.2, y: 0.3, w: 0.4, h: 0.2, from: 4, to: 5};
const edit: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'first', src: 'raw/coffee.mp4', in: 0, out: 1, blur: [{x: 0, y: 0, w: 0.1, h: 0.1}]},
    {id: 'fast', src: 'raw/desk.mp4', in: 2, out: 8, speed: 2, zoom: {scale: 2, x: 0.1, y: 0.9},
      blur: [{x: 0.3, y: 0.3, w: 0.1, h: 0.1}, badge]},
  ],
};
const indexes = (clipId: string, frame: number): number[] => masksAt(edit, clipId, frame).map((m) => m.index);
const near = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('timed boxes follow source seconds through the trim and the speed', () => {
  // The clip starts at frame 30 on source second 2 and runs at 2x: seconds 4 to 5 are frames 60 to 74.
  assert.deepEqual(indexes('fast', 59), [0]);
  assert.deepEqual(indexes('fast', 60), [1, 0]);
  assert.deepEqual(indexes('fast', 74), [1, 0]);
  assert.deepEqual(indexes('fast', 75), [0]);
});

test('only the clip under the playhead has boxes to drag', () => {
  assert.deepEqual(indexes('first', 29), [0]);
  assert.deepEqual(indexes('first', 30), []);
  assert.deepEqual(indexes('fast', 29), []);
  assert.deepEqual(indexes('gone', 60), []);
  assert.deepEqual(indexes('fast', 9999), []);
});

test('small boxes come after big ones, equal ones keep their order, broken ones are left out', () => {
  const small: Box = {x: 0.4, y: 0.4, w: 0.1, h: 0.1};
  const broken = {x: 0.1, y: 0.1, w: 0.2} as Box;
  const doc: EditDoc = {...edit, clips: [{...edit.clips[0], blur: [small, broken, {...small}, {x: 0, y: 0, w: 1, h: 1}]}]};
  assert.deepEqual(masksAt(doc, 'first', 0).map((m) => m.index), [3, 0, 2]);
});

test('a move keeps the size and the timing, and stays in the frame', () => {
  assert.deepEqual(dragMask(badge, 'move', 0.1, 0.05), {...badge, x: 0.3, y: 0.35});
  assert.deepEqual(dragMask(badge, 'move', 9, -9), {...badge, x: 0.6, y: 0});
  assert.deepEqual(dragMask(badge, 'move', -9, 9), {...badge, x: 0, y: 0.8});
  assert.equal(dragMask({...badge, y: 0.123456}, 'move', 0.1, 0).y, 0.123456);
  assert.equal('from' in dragMask({x: 0, y: 0, w: 0.1, h: 0.1}, 'move', 0.1, 0.1), false);
});

test('a box set past the edge does not jump, goes no further and can come back', () => {
  const past: Box = {x: 0.8, y: 0.1, w: 0.5, h: 0.1};
  assert.equal(dragMask(past, 'move', 0.1, 0).x, 0.8);
  assert.equal(dragMask(past, 'move', -0.1, 0).x, 0.7);
  assert.equal(dragMask(past, 'se', 0.1, 0).w, 0.5);
  assert.equal(dragMask({...past, x: -0.2}, 'move', -0.1, 0).x, -0.2);
});

test('each corner resizes and leaves the opposite one in place', () => {
  assert.deepEqual(dragMask(badge, 'se', 0.1, 0.1), {...badge, w: 0.5, h: 0.3});
  assert.deepEqual(dragMask(badge, 'nw', 0.1, 0.1), {...badge, x: 0.3, y: 0.4, w: 0.3, h: 0.1});
  assert.deepEqual(dragMask(badge, 'ne', 0.1, 0.1), {...badge, y: 0.4, w: 0.5, h: 0.1});
  assert.deepEqual(dragMask(badge, 'sw', 0.1, 0.1), {...badge, x: 0.3, w: 0.3, h: 0.3});
});

test('no corner drag flips a box, empties it or takes it out of the frame', () => {
  for (const corner of CORNERS) for (const dx of [-9, 9]) for (const dy of [-9, 9]) {
    const b = dragMask(badge, corner, dx, dy);
    assert.ok(b.w >= 0.01 && b.h >= 0.01, `${corner} ${dx} ${dy}: ${b.w} x ${b.h}`);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1 + 1e-9 && b.y + b.h <= 1 + 1e-9, `${corner} ${dx} ${dy} left the frame`);
    if (corner.endsWith('w')) near(b.x + b.w, 0.6);
    else near(b.x, 0.2);
    if (corner.startsWith('n')) near(b.y + b.h, 0.5);
    else near(b.y, 0.3);
  }
});

test('a box typed down to nothing can be pulled open again', () => {
  const none: Box = {x: 0.5, y: 0.5, w: 0, h: 0};
  assert.deepEqual(dragMask(none, 'se', 0.1, 0.1), {x: 0.5, y: 0.5, w: 0.1, h: 0.1});
  assert.deepEqual(dragMask(none, 'nw', -0.1, -0.1), {x: 0.4, y: 0.4, w: 0.1, h: 0.1});
});

test('a drag writes its own box and nothing else', () => {
  const moved = dragMask(badge, 'move', 0.1, 0);
  const next = replaceMask(edit, 'fast', 1, badge, moved);
  assert.deepEqual(next.clips[1], {...edit.clips[1], blur: [edit.clips[1].blur![0], moved]});
  assert.equal(next.clips[0], edit.clips[0]);
  assert.equal(edit.clips[1].blur![1], badge);
});

test('a box removed or changed during the drag is left alone', () => {
  const moved = dragMask(badge, 'move', 0.1, 0);
  const removed: EditDoc = {...edit, clips: [edit.clips[0], {...edit.clips[1], blur: [badge]}]};
  const typed: EditDoc = {...edit, clips: [edit.clips[0], {...edit.clips[1], blur: [badge, {...badge, w: 0.1}]}]};
  assert.equal(replaceMask(removed, 'fast', 1, badge, moved), removed);
  assert.equal(replaceMask(typed, 'fast', 1, badge, moved), typed);
  assert.equal(replaceMask(edit, 'gone', 1, badge, moved), edit);
});

test('a tiny box gets a bigger grab area around the same centre', () => {
  const tiny: Box = {x: 0.5, y: 0.25, w: 0.125, h: 0.0625};
  assert.deepEqual(maskArea(tiny, 1024, 2048), {x: 512, y: 512, width: 128, height: 128});
  assert.deepEqual(maskArea(tiny, 1024, 2048, 256), {x: 448, y: 448, width: 256, height: 256});
});

test('texts over a box keep their clicks, and its rim can always be grabbed', () => {
  const area = {x: 0, y: 0, width: 100, height: 100};
  const grabbed = (texts: typeof area[], x: number, y: number): number =>
    grabAreas(area, texts, 5).filter((p) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height).length;
  assert.deepEqual(grabAreas(area, [], 5), [area]);
  assert.deepEqual(grabAreas(area, [{x: 200, y: 0, width: 50, height: 50}], 5), [area]);
  const captions = [{x: 20, y: 20, width: 30, height: 30}, {x: 40, y: 40, width: 30, height: 30}];
  for (const [x, y] of [[30, 30], [45, 45], [60, 60]]) assert.equal(grabbed(captions, x, y), 0);
  for (const [x, y] of [[10, 10], [60, 30], [30, 60], [90, 90]]) assert.equal(grabbed(captions, x, y), 1);
  const cover = [{x: -10, y: -10, width: 200, height: 200}];
  assert.equal(grabbed(cover, 50, 50), 0);
  for (const [x, y] of [[2, 50], [98, 50], [50, 2], [50, 98]]) assert.equal(grabbed(cover, x, y), 1);
});
