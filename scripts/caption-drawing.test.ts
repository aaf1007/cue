import assert from 'node:assert/strict';
import test from 'node:test';
import {coralBurst, yellowLoop} from '../shared/motionExamples.ts';
import {MotionError} from '../shared/motionDesign.ts';
import {afterMotionSplit, resolveMotion} from '../shared/originalMotion.ts';
import {patchText, requireMotionSupport} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {drawingTarget, reviewDrawing, startDrawing} from '../src/captionDrawing.ts';

const caption: TextItem = {
  id: 'caption', kind: 'caption', text: 'go *one by* one now', clip: 'shot', start: 0.5,
  enter: 'rise', exit: 'fade', shake: true, w: 0.7, x: 0.4, y: 0.6,
};
const cut = (item: TextItem): EditDoc => ({
  ...emptyEdit(), clips: [{id: 'shot', src: 'raw/synthetic.mp4', in: 0, out: 3}], texts: [item],
});
const phrase = {first: 1, count: 3};
const speech: TextItem = {...caption, follow: {type: 'highlight', at: [0, 0.3, 0.6, 0.9, 1.2]}};

for (const [name, follow] of [
  ['absent', undefined], ['short', {type: 'build', at: [0, 0.5]}], ['out of order', {type: 'highlight', at: [0, 1, 0.5, 2, 2]}],
] as const) {
  test(`a loop with ${name} speech timing uses the caption clock without changing the words or animation`, () => {
    const item: TextItem = {...caption, ...(follow ? {follow: {...follow, at: [...follow.at]}} : {})};
    const edit = cut(item);
    const draft = startDrawing(edit, item, yellowLoop);
    const review = reviewDrawing(edit, item, {...draft, ...phrase});
    const {originalMotion, ...rest} = review.edit.texts[0];
    assert.deepEqual(rest, item);
    assert.equal(originalMotion?.design.timing.relativeTo, 'caption');
    assert.equal(review.from, 15);
    assert.deepEqual(originalMotion?.design.layers, yellowLoop.layers);
    assert.deepEqual(resolveMotion(review.edit.texts[0], edit.fps)?.words.map(w => w.word), ['one', 'by', 'one']);
    assert.equal(yellowLoop.timing.relativeTo, 'words');
    assert.equal(item.originalMotion, undefined);
  });
}

test('speech starts at the selected word and preview stops at the end of the caption', () => {
  const item = {...speech, dur: 1};
  const edit = cut(item);
  const draft = startDrawing(edit, item, yellowLoop);
  const review = reviewDrawing(edit, item, {...draft, ...phrase});
  assert.deepEqual(review.edit.texts[0].originalMotion?.design, yellowLoop);
  assert.equal(review.from, 24);
  assert.equal(review.len, 21);
});

test('a broken link requires new words, keeps all custom layers and carries split timing through repair', () => {
  const design = structuredClone(coralBurst);
  design.layers[2].color = '#123456';
  design.layers[2].width = 2.5;
  const original = reviewDrawing(cut(caption), caption, {design, ...phrase}).edit;
  const item = afterMotionSplit({...original.texts[0], text: 'go one now'}, 21, 6);
  const edit = cut(item);
  requireMotionSupport(edit, 'save');
  const target = drawingTarget(edit, item);
  assert.match(target.problem!, /link/);
  const draft = startDrawing(edit, item);
  assert.equal(draft.count, 0);
  assert.throws(() => reviewDrawing(edit, item, draft), /word/i);
  const {edit: repaired, from} = reviewDrawing(edit, item, {...draft, first: 1, count: 2});
  assert.equal(from, 15);
  const motion = repaired.texts[0].originalMotion!;
  assert.deepEqual(motion.design, design);
  assert.deepEqual(motion.split, item.originalMotion!.split);
  requireMotionSupport(repaired);
  assert.equal(drawingTarget(repaired, repaired.texts[0]).problem, undefined);
  assert.deepEqual(patchText(repaired, item.id, {originalMotion: undefined}), cut({...caption, text: item.text}));
});

test('missing speech after an edit offers caption timing without resetting the custom stroke', () => {
  const design = structuredClone(yellowLoop);
  design.layers[0].width = 2.5;
  const item = reviewDrawing(cut(speech), speech, {design, ...phrase}).edit.texts[0];
  delete item.follow;
  const edit = cut(item);
  assert.match(drawingTarget(edit, item).problem!, /word times/);
  const draft = startDrawing(edit, item);
  assert.equal(draft.design.timing.relativeTo, 'caption');
  assert.deepEqual(draft.design.layers, design.layers);
});

test('long or empty captions explain how to enable drawing', () => {
  for (const text of ['  ', 'x'.repeat(2050)]) {
    assert.ok(drawingTarget(cut(caption), {...caption, text}).unavailable);
  }
});

for (const [name, offset, duration] of [['past caption', 4, 1], ['over budget', 0, 9], ['subframe', 0, 0.01]] as const) {
  test(`reject ${name} timing without damaging the previous design`, () => {
    const edit = reviewDrawing(cut(speech), speech, {design: yellowLoop, ...phrase}).edit;
    const saved = structuredClone(edit);
    const draft = startDrawing(edit, edit.texts[0]);
    draft.design.timing = {relativeTo: 'clip', offset, duration};
    assert.throws(() => reviewDrawing(edit, edit.texts[0], draft), MotionError);
    assert.deepEqual(edit, saved);
  });
}

test('a saved drawing outside its caption has a visible repair path', () => {
  const edit = reviewDrawing(cut(caption), caption, {design: coralBurst, ...phrase}).edit;
  const short = patchText(edit, caption.id, {dur: 0.05});
  assert.match(drawingTarget(short, short.texts[0]).problem!, /outside/);
});

test('an unknown design cannot reach the drawing controls', () => {
  const item = {...caption, originalMotion: {design: {version: 2}}} as unknown as TextItem;
  assert.match(drawingTarget(cut(item), item).unavailable!, /unsupported|anchor|version/);
});

test('a failed variation cannot push the cut over its shared rendering budget', () => {
  const marked = reviewDrawing(cut(caption), caption, {design: coralBurst, ...phrase}).edit.texts[0];
  const edit = {...cut(caption), texts: [caption, ...Array.from({length: 18}, (_, i) => ({...marked, id: 'other-' + i}))]};
  requireMotionSupport(edit);
  assert.throws(() => reviewDrawing(edit, caption, {design: coralBurst, ...phrase}), /overlap/);
  requireMotionSupport(edit);
});

test('editing a hidden drawing shows the proposed stroke only in the review', () => {
  const item = {...caption, hidden: true};
  const review = reviewDrawing(cut(item), item, {design: coralBurst, ...phrase});
  assert.equal(review.preview.texts[0].hidden, undefined);
  assert.equal(review.edit.texts[0].hidden, true);
  assert.deepEqual(review.edit.texts[0].originalMotion, review.preview.texts[0].originalMotion);
});

test('accepting an unchanged drawing leaves the undo stack alone', () => {
  const edit = reviewDrawing(cut(speech), speech, {design: yellowLoop, ...phrase}).edit;
  const item = edit.texts[0];
  assert.equal(reviewDrawing(edit, item, startDrawing(edit, item)).edit, edit);
});

test('nudging the drawing moves every layer without flattening its animation or moving the caption', () => {
  const item = reviewDrawing(cut(caption), caption, {design: coralBurst, ...phrase, shift: {x: 2, y: -5}}).edit.texts[0];
  assert.equal(item.x, caption.x);
  assert.equal(item.y, caption.y);
  for (const [i, layer] of item.originalMotion!.design.layers.entries()) {
    const original = coralBurst.layers[i];
    assert.deepEqual(layer.path, original.path);
    for (const [j, key] of layer.keys.entries()) {
      const k = original.keys[j];
      assert.deepEqual(key, {...k, x: (k.x ?? 0) + 0.02, y: (k.y ?? 0) - 0.05});
    }
  }
});
