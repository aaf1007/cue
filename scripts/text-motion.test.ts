import test from 'node:test';
import assert from 'node:assert/strict';
import {motionAt, movedBy, type Moved} from '../remotion/textMotion.ts';
import {focusFrame} from '../shared/assistant.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {countUnits, lastFullFrame, motionFrames, readMotion, settledFrame, type MotionSide} from '../shared/motion.ts';
import {heldPairs, normalizeEdit, splitClip, textWindow} from '../shared/texts.ts';
import {TEXT_KINDS, TEXT_MOTIONS, emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const SIDES: MotionSide[] = ['enter', 'exit'];
const text = (fields: Partial<TextItem> = {}): TextItem => ({id: 't', kind: 'caption', text: 'one two three', ...fields});
const near = (a: Moved, b: Moved): boolean => (Object.keys(a) as (keyof Moved)[]).every((key) => Math.abs(a[key] - b[key]) < 1e-9);
const REST: Moved = {opacity: 1, x: 0, y: 0, scale: 1, rotate: 0, blur: 0};

for (const motion of TEXT_MOTIONS) {
  test(`${motion} starts out of place and ends at rest`, () => {
    for (const side of SIDES) {
      assert.ok(near(movedBy(motion, 1, side), REST), side);
      if (motion === 'none' || motion === 'type' || motion === 'words') continue;
      const start = movedBy(motion, 0.02, side);
      assert.ok(start.opacity < 0.15, `${side} starts at ${start.opacity} of its opacity`);
    }
  });
}

test('a text leaves on in the direction it came', () => {
  for (const [motion, key] of [['slide', 'x'], ['fall', 'y'], ['rise', 'y'], ['spin', 'rotate']] as const) {
    assert.ok(movedBy(motion, 0.3, 'enter')[key] * movedBy(motion, 0.3, 'exit')[key] < 0, motion);
  }
});

test('the way in and out leave most of a short text to be read, and never meet', () => {
  for (const motion of TEXT_MOTIONS) {
    const t = text({enter: motion, exit: motion});
    for (let len = 1; len <= 90; len++) {
      const [on, off] = SIDES.map((side) => motionFrames(t, side, len, 30));
      assert.ok(on <= len * 0.6 && off <= len * 0.4, `${motion}: ${on} and ${off} of ${len} frames`);
      if (motion === 'none') assert.equal(on + off, 0);
    }
  }
  assert.deepEqual(SIDES.map((side) => motionFrames(text({enter: 'fade', exit: 'fade'}), side, 90, 30)), [12, 9]);
});

test('the longer the words, the longer they take to come on', () => {
  assert.equal(countUnits('one *two* three', 'words'), 3);
  assert.equal(countUnits('a *b*🇨🇦', 'type'), 4);
  const frames = (fields: Partial<TextItem>): number => motionFrames(text(fields), 'enter', 900, 30);
  assert.equal(frames({enter: 'words'}), 11);
  assert.equal(frames({enter: 'words', kind: 'label', time: '9:00 am'}), 18);
  assert.equal(frames({enter: 'type'}), 14);
  assert.equal(motionFrames(text({exit: 'type', kind: 'title', text: 'day', sub: 'in my life'}), 'exit', 900, 30), 7);
});

test('nothing moves between the way in and the way out', () => {
  const t = text({enter: 'slide', exit: 'fall'});
  const len = 60;
  const moves = Array.from({length: len}, (_, f) => !!motionAt(t, f, len, 30).moved);
  assert.equal(moves.indexOf(false), settledFrame(t, len, 30));
  assert.equal(moves.lastIndexOf(false), lastFullFrame(t, len, 30));
  assert.equal(moves.slice(settledFrame(t, len, 30), lastFullFrame(t, len, 30) + 1).some(Boolean), false);
  assert.ok(motionAt(t, 0, len, 30).moved!.opacity > 0, 'something shows on its first frame');
});

test('only the side that is set moves, and a popup never does', () => {
  assert.deepEqual(motionAt(text({exit: 'fade'}), 0, 60, 30), {moved: undefined, reveal: undefined});
  assert.deepEqual(motionAt(text({enter: 'fade'}), 59, 60, 30), {moved: undefined, reveal: undefined});
  assert.deepEqual(motionAt(text({kind: 'popup', enter: 'fade', shake: true}), 0, 60, 30), {});
  assert.equal(motionFrames(text({kind: 'popup', enter: 'fade'}), 'enter', 60, 30), 0);
});

test('characters and words come on one after another, all of them by the end', () => {
  const t = text({enter: 'type', exit: 'words'});
  const shown = Array.from({length: 90}, (_, f) => motionAt(t, f, 90, 30).reveal);
  const typing = shown.filter((r) => r?.by === 'type').map((r) => r!.shown);
  assert.equal(typing.length, 14);
  assert.ok(typing.every((n, i) => n > (typing[i - 1] ?? 0)) && typing.at(-1)! > 12 && typing.at(-1)! < 13);
  const leaving = shown.filter((r) => r?.by === 'words').map((r) => r!.shown);
  assert.ok(leaving.length > 2 && leaving.every((n, i) => n < (leaving[i - 1] ?? 3)));
});

test('it shakes for as long as it shows, the same way every time', () => {
  const t = text({shake: true});
  const at = [10, 11, 40].map((f) => motionAt(t, f, 60, 30).moved!);
  assert.equal(new Set(at.map((m) => m.x)).size, 3);
  assert.ok(at.every((m) => Math.abs(m.x) <= 8 && Math.abs(m.y) <= 7 && m.opacity === 1));
  assert.deepEqual(motionAt(t, 40, 60, 30).moved, at[2]);
});

const cut = (first: Partial<TextItem>, second: Partial<TextItem>): EditDoc => ({
  ...emptyEdit(),
  clips: [{id: 'a', src: 'raw/a.mp4', in: 0, out: 2}, {id: 'b', src: 'raw/b.mp4', in: 0, out: 2}],
  texts: [{id: 'one', kind: 'label', clip: 'a', text: 'desk', ...first}, {id: 'two', kind: 'label', clip: 'b', text: 'desk', ...second}],
});
const holds = (edit: EditDoc): boolean => {
  const {held, kept} = heldPairs(edit);
  assert.equal(held.has('two'), kept.has('one'), 'the first stays for as long as the second carries it on');
  return held.has('two');
};

test('a line carried over a cut comes on once and goes once', () => {
  assert.equal(holds(cut({}, {})), true);
  assert.equal(holds(cut({enter: 'slide'}, {exit: 'fade'})), true);
  assert.equal(holds(cut({enter: 'slide', exit: 'fade'}, {enter: 'slide', exit: 'fade'})), true);
  assert.equal(holds(cut({exit: 'fade'}, {})), false, 'the first was asked to go');
  assert.equal(holds(cut({}, {enter: 'slide'})), false, 'the second was asked to come on');
  assert.equal(holds(cut({shake: true}, {})), false);
});

test('a split keeps both halves together', () => {
  const edit = cut({enter: 'type', exit: 'fade'}, {});
  const split = splitClip({...edit, texts: [edit.texts[0]]}, 'a', 30, 'a2', () => 'two');
  assert.deepEqual(split.texts.map((t) => [t.clip, t.enter, t.exit]), [['a', 'type', 'fade'], ['a2', 'type', 'fade']]);
  assert.equal(holds(split), true);
});

test('one written by hand is read as it was meant, or left out with a warning', () => {
  const read = (fields: Record<string, unknown>) => normalizeEdit({...emptyEdit(), texts: [{id: 't', kind: 'caption', text: 'hi', ...fields}]});
  const fine = {enter: 'fade', exit: 'type', shake: true};
  const {edit, warnings} = read(fine);
  assert.deepEqual([edit.texts[0].enter, edit.texts[0].exit, edit.texts[0].shake, warnings], ['fade', 'type', true, []]);
  assert.deepEqual(['Typewriter', 'word-by-word', ' SPIN ', 'wobble', 3].map(readMotion), ['type', 'words', 'spin', undefined, undefined]);
  const odd = read({enter: 'Typewriter', exit: 'wobble', shake: 'true'});
  assert.deepEqual([odd.edit.texts[0].enter, 'exit' in odd.edit.texts[0], odd.edit.texts[0].shake], ['type', false, true]);
  assert.equal(odd.warnings.length, 3);
});

test('a text is looked at once it is at rest', () => {
  for (const kind of TEXT_KINDS) {
    const edit: EditDoc = {...cut({}, {}), texts: [{id: 't', kind, text: 'a longer line to type out', enter: 'type', dur: 2}]};
    const window = textWindow(edit, edit.texts[0])!;
    const at = focusFrame(edit, {kind: 'text', id: 't'})! - window.from;
    assert.equal(motionAt(edit.texts[0], at, window.len, 30).reveal, undefined, kind);
    assert.equal(at, kind === 'popup' ? 8 : (kind === 'picture' || kind === 'drawing') ? 12 : 26, kind); // wordless overlays fade
  }
});

test('a comparison of only the animation shows it halfway, and any other at rest', () => {
  const edit = (fields: Partial<TextItem>): EditDoc => ({...emptyEdit(), clips: [{id: 'a', src: 'raw/a.mp4', in: 0, out: 4}], texts: [text({start: 1, dur: 2, ...fields})]});
  const moment = (from: Partial<TextItem>, to: Partial<TextItem>) => reviewMoments(edit(from), edit(to));
  assert.deepEqual(moment({}, {enter: 'slide'}), [{frame: 36, label: 'caption · slide in · one two three'}]);
  assert.deepEqual(moment({enter: 'slide'}, {}), [{frame: 36, label: 'caption · default way in · one two three'}]);
  assert.deepEqual(moment({}, {exit: 'none'}), [{frame: 88, label: 'caption · out at once · one two three'}]);
  assert.deepEqual(moment({enter: 'fade'}, {enter: 'fade', exit: 'fall', shake: true}), [{frame: 83, label: 'caption · fall out · shake · one two three'}]);
  assert.deepEqual(moment({}, {enter: 'slide', scale: 1.5}), [{frame: 42, label: 'caption · 150% · slide in · one two three'}]);
});
