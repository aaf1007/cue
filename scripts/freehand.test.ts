import assert from 'node:assert/strict';
import test from 'node:test';
import {validate} from '../server/validate.ts';
import {isLaid} from '../shared/cards.ts';
import {drawFrames, inkBounds, MAX_INK_POINTS, MAX_STROKES, starPoints, validInk, type InkStroke} from '../shared/freehand.ts';
import {settledFrame} from '../shared/motion.ts';
import {addText, deleteClip, duplicateText, normalizeEdit, orderEdit, partsOf, patchText, retimeText, splitClip, textSpan} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {drawingSurface} from '../src/freehand.ts';

const stroke: InkStroke = {color: '#ff675d', width: 12, points: [[140, 150], [334, 490], [675, 380]]};
const ink = {seconds: 0.8, strokes: [stroke]};
const cut: EditDoc = {...emptyEdit(), clips: [{id: 'clip', src: 'raw/one.mp4', in: 0, out: 5}]};
const item: TextItem = {id: 'draw', text: '', kind: 'drawing', ink, ...drawingSurface(cut).placement([stroke])};

test('freehand overlays save above titles, follow clips and remain editable after loading', () => {
  const edit = addText(cut, 'drawing', item.id, {at: 60, dur: 2, words: item});
  const saved = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(edit))));
  assert.deepEqual(saved.warnings, []);
  assert.deepEqual(saved.edit, edit);
  validate(saved.edit);
  const drawn = saved.edit.texts.at(-1)!;
  assert.equal(drawn.id, item.id);
  assert.ok(isLaid(drawn));
  assert.deepEqual(partsOf(drawn), []);
  assert.deepEqual(textSpan(edit, drawn), {from: 60, len: 60});
  const split = splitClip(edit, 'clip', 45, 'second', () => 'copy');
  assert.equal(split.texts.at(-1)!.clip, 'second');
  const moved = retimeText(split, item.id, 75, 15);
  assert.deepEqual(textSpan(moved, moved.texts.at(-1)!), {from: 75, len: 15});
  const copy = patchText(duplicateText(moved, item.id, 'copy'), 'copy', {ink: {...ink, seconds: 1}});
  assert.deepEqual(copy.texts.find(t => t.id === item.id)?.ink, ink);
  assert.deepEqual(deleteClip(copy, 'second').texts, cut.texts);
});

test('a tap, a line, and a star have finite bounds including the nib', () => {
  assert.deepEqual(inkBounds([{...stroke, points: [[0, 0]]}]), {x: -6, y: -6, width: 12, height: 12});
  assert.deepEqual(inkBounds([stroke]), {x: 134, y: 144, width: 547, height: 352});
  const star = starPoints(0, 0, 50);
  assert.deepEqual(star[0], star.at(-1));
  assert.deepEqual(inkBounds([{...stroke, points: star}]), {x: -56, y: -56, width: 112, height: 112});
});

for (const align of ['left', 'center', 'right'] as const) {
  test('extending a scaled, rotated drawing leaves its marks in place with ' + align + ' alignment', () => {
    const text = {...item, w: 0.25, x: 0.48, y: 0.23, align, turn: 37};
    const before = drawingSurface(cut, text);
    const dot = before.point(980, 1520);
    const strokes = [stroke, {...stroke, points: [dot]}];
    const after = drawingSurface(cut, {...text, ink: {...ink, strokes}, ...before.placement(strokes)});
    assert.deepEqual(after.point(980, 1520), dot);
    assert.deepEqual(after.point(380, 550), before.point(380, 550));
    assert.ok(Math.abs(after.scale - before.scale) < 1e-8);
  });
}

test('the drawing finishes before the overlay ends, including on a single frame', () => {
  assert.equal(drawFrames(0.8, 90, 30), 24);
  for (const [len, fps, frame] of [[1, 30, 0], [6, 30, 2], [90, 30, 23], [180, 60, 47]]) {
    assert.equal(settledFrame(item, len, fps), frame);
    assert.equal(settledFrame({...item, enter: 'none'}, len, fps), 0);
  }
});

test('malformed or oversized ink is refused on save and reported when opened', () => {
  for (const bad of [null, {...ink, seconds: 0}, {...ink, strokes: []}, {...ink, strokes: Array(MAX_STROKES + 1).fill(stroke)},
    ...[{points: []}, {points: [[1, 2, 3]]}, {points: [[NaN, 0]]}, {points: Array(MAX_INK_POINTS + 1).fill([1, 1])},
      {width: -1}, {color: 'url(example)'}].map(patch => ({...ink, strokes: [{...stroke, ...patch}]}))]) {
    assert.equal(validInk(bad), false);
    const edit = {...cut, texts: [{...item, ink: bad}]} as EditDoc;
    assert.throws(() => validate(edit), /freehand drawing/);
    const read = normalizeEdit(edit);
    assert.equal(read.edit.texts.length, 0);
    assert.match(read.warnings[0], /invalid drawing/);
  }
});
