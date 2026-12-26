import assert from 'node:assert/strict';
import test from 'node:test';
import {focusFrame, targetFrame} from '../shared/assistant.ts';
import {reviewMoments} from '../shared/comparison.ts';
import type {MotionDesign} from '../shared/motionDesign.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion} from '../shared/originalMotion.ts';
import {splitClip} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {appliedTarget, initialReviewMoment, reviewLoop} from '../src/desktop/agentChat.ts';

const caption: TextItem = {
  id: 'line', kind: 'caption', clip: 'shot', start: 0.5, text: 'look over here',
  follow: {type: 'highlight', at: [0, 1, 1.5]},
};
const target = {kind: 'text', id: caption.id} as const;
const cut = (...texts: TextItem[]): EditDoc => ({
  ...emptyEdit(), clips: [
    {id: 'intro', src: 'raw/intro.mp4', in: 0, out: 1},
    {id: 'shot', src: 'raw/shot.mp4', in: 0, out: 4},
  ], texts,
});
function drawn(timing: MotionDesign['timing'], item = caption): TextItem {
  return {...item, originalMotion: bindMotion(item, {...yellowLoop, timing}, {first: 1, count: 2, fps: 30})};
}

const delayed = drawn({relativeTo: 'caption', offset: 2, duration: 1});
test('jump to a delayed drawing shows ink inside its one-second window', () => {
  const [moment] = reviewMoments(cut(caption), cut(delayed));
  assert.ok(moment.frame > 105 && moment.frame < 134, `expected ink between frames 105 and 134, got ${moment.frame}`);
  assert.deepEqual(moment.range, {from: 105, len: 30});
  assert.equal(focusFrame(cut(delayed), target), moment.frame);
  assert.equal(targetFrame(cut(delayed), target), 45);
});

for (const [name, timing, from, len] of [
  ['clip', {relativeTo: 'clip', offset: 2, duration: 1}, 90, 30],
  ['spoken words', {relativeTo: 'words', offset: 0.1, tail: 0.5}, 78, 27],
  ['already underway', {relativeTo: 'clip', offset: 0.2, duration: 1}, 45, 21],
] as const) {
  test(`a new caption uses the ${name} drawing clock and the visible caption window`, () => {
    const [moment] = reviewMoments(cut(), cut(drawn(timing)));
    assert.deepEqual(moment.range, {from, len});
    assert.ok(moment.frame >= from && moment.frame < from + len);
  });
}

test('refining the drawing focuses the new timing and skips transparent keyframes', () => {
  const refined = drawn({relativeTo: 'caption', offset: 1, duration: 1});
  refined.originalMotion!.design.layers[0].keys = [
    {at: 0, draw: 0}, {at: 0.8, draw: 0}, {at: 0.9, draw: 1}, {at: 1, draw: 1, opacity: 0},
  ];
  const [moment] = reviewMoments(cut(delayed), cut(refined));
  assert.deepEqual(moment.range, {from: 75, len: 30});
  assert.ok(moment.frame >= 99 && moment.frame < 104);
  assert.match(moment.label, /drawing/);
});

test('a fading stroke is visible after the caption’s transparent first frame', () => {
  const item = drawn({relativeTo: 'caption', offset: 0, duration: 0.1});
  item.originalMotion!.design.layers[0].keys = [{at: 0, draw: 1}, {at: 1, draw: 0}];
  const [moment] = reviewMoments(cut(caption), cut(item));
  assert.equal(moment.frame, 46);
  assert.deepEqual(moment.range, {from: 45, len: 3});
});

test('retiming speech updates review even when the drawing data stays the same', () => {
  const item = drawn({relativeTo: 'words', offset: 0, tail: 0.5});
  const shifted: TextItem = {...item, follow: {type: 'highlight', at: [0, 2, 2.5]}};
  const [moment] = reviewMoments(cut(item), cut(shifted));
  assert.deepEqual(moment.range, {from: 105, len: 30});
});

for (const [name, after] of [['removing the drawing', cut(caption)], ['hiding the caption', cut({...delayed, hidden: true})], ['deleting the caption', cut()]] as const) {
  test(`${name} cues the old drawing at the same timecode`, () => {
    const [moment] = reviewMoments(cut(delayed), after);
    assert.deepEqual(moment.range, {from: 105, len: 30});
    assert.equal(moment.frame, focusFrame(cut(delayed), target));
  });
}

test('the last frame of a short cut can be the only frame of a drawing', () => {
  const item = drawn({relativeTo: 'caption', offset: 0.1, duration: 1}, {...caption, start: 0, dur: 2});
  const before = {...cut(), clips: [{id: 'shot', src: 'raw/short.mp4', in: 0, out: 4 / 30}]};
  const after = {...before, texts: [item]};
  const [moment] = reviewMoments(before, after);
  assert.equal(moment.frame, 3);
  assert.deepEqual(moment.range, {from: 3, len: 1});
  assert.equal(focusFrame(after, target), 3);
});

test('a split before the drawing opens on the copy with ink, even with earlier shot changes', () => {
  const before = cut(caption);
  const after = splitClip(cut(delayed), 'shot', 30, 'later', () => 'continued');
  const moments = reviewMoments(before, after);
  const copy = {kind: 'text', id: 'continued'} as const;
  assert.equal(moments[0].frame, 30);
  assert.equal(moments.filter(moment => moment.label.includes('caption')).length, 1);
  const cue = initialReviewMoment(moments, copy)!;
  assert.deepEqual(cue.range, {from: 105, len: 30});
  assert.equal(cue.frame, focusFrame(after, copy));
  assert.deepEqual(appliedTarget(before, after), copy);
});

test('a continuing drawing uses only the part visible on each side of the split', () => {
  const split = (item: TextItem): EditDoc => splitClip(cut(item), 'shot', 90, 'later', () => 'continued');
  const moments = reviewMoments(split(caption), split(delayed));
  assert.deepEqual(moments.map(moment => moment.range), [{from: 105, len: 15}, {from: 120, len: 15}]);
  const copy = {kind: 'text', id: 'continued'} as const;
  const cue = initialReviewMoment(moments, copy)!;
  assert.ok(cue.frame >= 120 && cue.frame < 135);
});

test('ordinary changes keep their cues and playback even on a drawn caption', () => {
  const moments = reviewMoments(cut(delayed), cut({...delayed, scale: 1.5}));
  assert.deepEqual(moments, [{frame: 53, label: 'caption · 150% · look over here'}]);
  assert.equal(initialReviewMoment(moments), moments[0]);
  assert.equal(reviewLoop(moments[0].range, 150), undefined);
});

test('the loop includes the last drawing frame and stops at a shorter comparison cut', () => {
  const range = {from: 105, len: 30};
  assert.deepEqual(reviewLoop(range, 150), {inFrame: 105, outFrame: 134});
  assert.deepEqual(reviewLoop(range, 110), {inFrame: 105, outFrame: 109});
});

for (const duration of [0, 100, 105, 106]) {
  test(`a cut of ${duration} frames cannot loop fewer than two affected frames`, () => {
    assert.equal(reviewLoop({from: 105, len: 30}, duration), undefined);
    assert.equal(reviewLoop({from: 0, len: 1}, duration), undefined);
  });
}
