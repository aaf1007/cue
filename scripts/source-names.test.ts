// Usage: node --test scripts/source-names.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceNames} from '../src/util.ts';

test('recordings are named without folder and extension, unless that would name two alike', () => {
  const name = sourceNames(['raw/IMG_1.MOV', 'raw/IMG_1.mp4', 'raw/img_2.mov', 'raw/IMG_2.MP4', 'raw/day 1.cut.mp4'].map((src) => ({src})));
  assert.equal(name('raw/IMG_1.MOV'), 'IMG_1.MOV');
  assert.equal(name('raw/IMG_1.mp4'), 'IMG_1.mp4');
  assert.equal(name('raw/img_2.mov'), 'img_2.mov');
  assert.equal(name('raw/day 1.cut.mp4'), 'day 1.cut');
  assert.equal(name('raw/gone.mov'), 'gone'); // a shot whose recording is no longer listed
});
