// Privacy masks an older or hand-edited project gets wrong: read as boxes the editor can draw, hiding
// more rather than less when a mask can't be read.
// Usage: node --test scripts/legacy-masks.test.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeEdit} from '../shared/texts.ts';
import {boxOn} from '../shared/blur.ts';
import type {Box, Clip} from '../shared/types.ts';

const valid = {x: 0.25, y: 0.25, w: 0.4, h: 0.4};
const full = {x: 0, y: 0, w: 1, h: 1};
const docWith = (clip: Record<string, unknown>, version: 1 | 2 = 2): Record<string, unknown> => ({
  version, fps: 30, width: 1080, height: 1920, ...(version === 2 ? {texts: []} : {}),
  clips: [{id: 'desk', src: 'raw/desk.mp4', in: 0.5, out: 3, ...clip}],
});

// The clip as both versions read it. The input is never changed, and reading the result again changes
// nothing and warns about nothing.
function read(clip: Record<string, unknown>): {clip: Clip; warnings: string[]} {
  const [first, second] = ([1, 2] as const).map((version) => {
    const doc = docWith(clip, version);
    const before = structuredClone(doc);
    const {edit, warnings} = normalizeEdit(doc);
    assert.deepEqual(doc, before);
    const again = normalizeEdit(edit);
    assert.equal(again.edit, edit);
    assert.deepEqual(again.warnings, []);
    return {clip: edit.clips[0], warnings};
  });
  assert.deepEqual(first, second);
  return second;
}

function readMasks(blur: unknown): {boxes: Box[]; warnings: string[]} {
  const {clip, warnings} = read({blur});
  assert.ok(clip.blur?.length, 'the clip no longer counts as protected');
  return {boxes: clip.blur, warnings};
}

test('well-formed masks and unmasked clips come back untouched', () => {
  const odd = [
    {...valid, from: 0.55, to: 1.25, label: 'badge', track: {id: 7}},
    {...valid, from: 2.2, to: 2},
    {x: -0.5, y: 1.5, w: 0, h: 3, from: -1},
    {...valid, from: null, to: null},
  ];
  for (const clip of [{}, {blur: undefined}, {blur: null}, {blur: []}, {blur: odd}]) {
    const doc = docWith(clip);
    const {edit, warnings} = normalizeEdit(doc);
    assert.equal(edit, doc);
    assert.deepEqual(warnings, []);
    assert.deepEqual(read(clip).warnings, []);
  }
  assert.equal(read({blur: odd}).clip.blur, odd);
});

test('a single box reads as a list of one', () => {
  const mask = {...valid, from: 1, label: 'screen'};
  const {boxes, warnings} = readMasks(mask);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0], mask);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^clip desk: .*became a list/);
  assert.doesNotMatch(warnings[0], /full picture|whole shot/);
});

test('numeric strings read as numbers, ineffective ranges included', () => {
  const {boxes, warnings} = readMasks([
    {...valid, from: '0.55', to: '1.25'},
    {x: ' 0.1 ', y: '0', w: '2e-1', h: 0.3, from: '2.2', to: '2.0', label: '12'},
  ]);
  assert.deepEqual(boxes, [
    {...valid, from: 0.55, to: 1.25},
    {x: 0.1, y: 0, w: 0.2, h: 0.3, from: 2.2, to: 2, label: '12'},
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /read as numbers/);
});

test('an unreadable area covers the full picture and keeps its times, other fields and neighbors', () => {
  const before = {...valid, from: 0.5, to: 1};
  const after = {...valid, x: 0.6};
  for (const area of [{w: null}, {x: undefined}, {y: ''}, {h: 'tall'}, {w: Infinity}, {x: true}, {y: [0.2]}]) {
    const {boxes, warnings} = readMasks([before, {...valid, ...area, from: 1, to: '2', label: 'phone'}, after]);
    assert.deepEqual(boxes[1], {...full, from: 1, to: 2, label: 'phone'});
    assert.equal(boxes[0], before);
    assert.equal(boxes[2], after);
    assert.equal(boxes.length, 3);
    assert.match(warnings.join(), /full picture/);
  }
  assert.deepEqual(readMasks({}).boxes, [full]);
});

test('entries that are not boxes and values that are not lists cover the full picture', () => {
  for (const value of ['face', '', 0, 7, true, false]) {
    assert.deepEqual(readMasks(value).boxes, [full]);
    assert.deepEqual(readMasks([value]).boxes, [full]);
  }
  for (const entry of [null, [], [valid]]) {
    const {boxes, warnings} = readMasks([valid, entry]);
    assert.deepEqual(boxes, [valid, full]);
    assert.match(warnings.join(), /full picture/);
  }
});

test('an unreadable time keeps the box on for the whole shot', () => {
  for (const times of [{from: 'soon', to: 1.25}, {from: 1, to: ''}, {from: false}, {to: Infinity}, {from: {}, to: '2'}]) {
    const {boxes, warnings} = readMasks([{...valid, ...times, label: 'badge'}]);
    assert.deepEqual(boxes, [{...valid, label: 'badge'}]);
    for (const frame of [0, 22, 74]) assert.ok(boxOn({id: 'desk', src: 'raw/desk.mp4', in: 0.5, out: 3}, 30, boxes[0], frame));
    assert.match(warnings.join(), /whole shot/);
  }
});

test('a clip gets one short warning without raw values, beside its other repairs', () => {
  const blur = Array.from({length: 200}, (_, i) => (i % 2 ? `secret-${i}` : {...valid, x: '0.123', from: `secret-${i}`}));
  const {clip, warnings} = read({in: '0.5', blur});
  assert.equal(clip.in, 0.5);
  assert.equal(clip.blur?.length, 200);
  assert.equal(warnings.length, 2);
  assert.match(warnings[1], /full picture.*whole shot.*check its blur boxes/);
  assert.doesNotMatch(warnings[1], /secret|0\.123/);
  assert.ok(warnings[1].length < 300);
});
