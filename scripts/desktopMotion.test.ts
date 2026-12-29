import assert from 'node:assert/strict';
import test from 'node:test';
import {alignMotionClip, compareMotionPixels} from './desktopMotion.ts';

for (const [displayScale, x, y] of [[1, 611, 549], [2, 610.5, 549.5]]) {
  test(`the half-size player crop starts on the painted edge at ${displayScale}×`, () => {
    const clip = {x: 610.703125, y: 549.375, width: 540, height: 256, scale: 2};
    assert.deepEqual(alignMotionClip(clip, displayScale), {...clip, x, y});
  });
}

const width = 160;
const words = [
  {x: 10, y: 4, width: 60, height: 26},
  {x: 10, y: 38, width: 60, height: 26},
];
const yellow = [255, 218, 38];
const cyan = [0, 255, 255];
const white = [255, 255, 255];
type Change = {shift?: number; pen?: number; wrap?: boolean; said?: number; ink?: boolean; gap?: boolean};

function picture({shift = 0, pen = 5, wrap = true, said = 1, ink = true, gap = false}: Change = {}): Uint8Array {
  const pixels = new Uint8Array(width * 80 * 3);
  function fill(x: number, y: number, w: number, h: number, color: number[]): void {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) pixels.set(color, 3 * (row * width + col));
    }
  }
  for (const i of [0, 1]) {
    const x = wrap ? 10 : 10 + i * 80;
    const y = wrap ? words[i].y : 4;
    fill(x + 4, y + 4, 52, 15, i === said ? cyan : white);
    if (!ink) continue;
    fill(x + shift, y + 22, 60, pen, yellow);
    if (gap) {
      fill(x + shift + 15, y + 22, 30, pen, [0, 0, 0]);
      fill(x + shift + 15, y + 16, 30, pen, yellow);
    }
  }
  return pixels;
}

const compare = (change: Change, expected: Change = {}) => compareMotionPixels({
  width, frame: 12, words, said: 1, reference: picture(expected), preview: picture(expected), mp4: picture(change),
});

test('accepts the same contours with codec color variation', () => {
  const preview = picture();
  const mp4 = preview.map(value => Math.round(value * 0.92));
  compareMotionPixels({width, frame: 12, words, said: 1, reference: preview, preview, mp4});
});

for (const [name, change] of Object.entries({
  'a shifted stroke': {shift: 12}, 'a thinner stroke': {pen: 4}, 'a thicker stroke': {pen: 6},
  'different contours of equal area': {gap: true}, 'a lost line break': {wrap: false},
  'a late highlight': {said: 0}, 'motion still missing after onset': {ink: false},
})) {
  test('rejects ' + name, () => assert.throws(() => compare(change), /frame 12/));
}

test('rejects an early stroke', () => assert.throws(() => compare({}, {ink: false}), /frame 12/));

test('preview and MP4 agreeing on the wrong motion cannot pass', () => {
  const wrong = picture({pen: 3});
  assert.throws(() => compareMotionPixels({width, frame: 12, words, said: 1, reference: picture(), preview: wrong, mp4: wrong}), /frame 12/);
});

test('preview and MP4 agreeing on the wrong word cannot pass', () => {
  const wrong = picture({said: 0});
  assert.throws(() => compareMotionPixels({width, frame: 12, words, said: 1, reference: picture(), preview: wrong, mp4: wrong}), /frame 12/);
});

test('the missing word cannot be hidden by an empty measurement', () => {
  const preview = picture();
  assert.throws(() => compareMotionPixels({width, frame: 12, words: [], said: 1, reference: preview, preview, mp4: preview}), /frame 12/);
});

test('one surviving layer cannot hide a missing second pen', () => {
  const preview = picture({ink: false});
  const mp4 = preview.slice();
  for (let x = 10; x < 70; x++) {
    preview.set([255, 53, 238], 3 * (26 * width + x));
    mp4.set([255, 53, 238], 3 * (26 * width + x));
    preview.set([55, 255, 82], 3 * (60 * width + x));
  }
  assert.throws(() => compareMotionPixels({width, frame: 12, words, said: 1, reference: preview, preview, mp4}), /MP4 green/);
});
