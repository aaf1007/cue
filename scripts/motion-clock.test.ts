import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {trimEdge} from '../src/mediaEdit.ts';
import {updateClip} from '../shared/captionTiming.ts';
import {wordsSaid} from '../shared/motion.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion, resolveMotion} from '../shared/originalMotion.ts';
import {normalizeEdit, orderEdit, patchText, requireMotionSupport, splitClip} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const caption: TextItem = {
  id: 'words', kind: 'caption', clip: 'a', text: 'go one by one now',
  follow: {type: 'highlight', at: [0, 0.4, 0.8, 1.2, 1.6]},
};
const cut = (item: TextItem): EditDoc => ({
  ...emptyEdit(), clips: [{id: 'a', src: 'raw/synthetic.mp4', in: 2, out: 5}], texts: [item],
});
const draw = (item: TextItem): TextItem => ({
  ...item, originalMotion: bindMotion(item, yellowLoop, {first: 1, count: 3, fps: 30}),
});
const reopen = (doc: EditDoc): EditDoc => normalizeEdit(JSON.parse(JSON.stringify(orderEdit(doc)))).edit;
const said = (item: TextItem, frame: number): number => wordsSaid(item.follow!, frame, 30, 5);
const onset = (item: TextItem): number => resolveMotion(item, 30)!.from;

test('the second half remembers elapsed speech even after discarding the drawing and reopening', () => {
  const split = splitClip(cut(draw(caption)), 'a', 21, 'b', () => 'copy');
  const discarded = reopen(patchText(split, 'copy', {originalMotion: undefined}));
  const copy = discarded.texts[1];
  assert.equal(copy.text, caption.text);
  assert.deepEqual(copy.follow?.at, caption.follow?.at);
  assert.deepEqual([0, 2, 3, 15].map(frame => said(copy, frame)), [2, 2, 3, 4]);
  assert.equal(onset(draw(copy)), -9);
});

for (const type of ['highlight', 'build'] as const) {
  test(`split before adding a drawing keeps ${type} speech timing through successive cuts`, () => {
    const item = {...caption, start: 0.2, follow: {...caption.follow!, type}};
    const first = splitClip(cut(item), 'a', 15, 'b', () => 'copy');
    const split = reopen(splitClip(first, 'b', 15, 'c', () => 'last'));
    for (const [i, elapsed] of [0, 9, 24].entries()) {
      const half = split.texts[i];
      assert.equal(half.originalMotion, undefined);
      assert.equal(onset(draw(half)), 12 - elapsed);
      for (let f = 0; f < 15; f++) assert.equal(said(half, f), said(item, elapsed + f));
    }
    assert.deepEqual(cut(item).texts[0].follow, item.follow);
  });
}

test('trimming a full caption at the head moves the spoken word and its ink together, reversibly', () => {
  const doc = cut(draw(caption));
  const trimmed = trimEdge(doc, 'a', 'in', 2.3);
  assert.equal(trimmed.clips[0].in, 2.3);
  const item = reopen(trimmed).texts[0];
  assert.deepEqual([onset(item), said(item, 2), said(item, 3)], [3, 1, 2]);
  assert.deepEqual(item.follow!.at, caption.follow!.at);
  assert.equal(item.text, caption.text);
  assert.deepEqual(item.originalMotion, doc.texts[0].originalMotion);
  const extended = trimEdge(trimmed, 'a', 'in', 1.7);
  assert.equal(onset(extended.texts[0]), 21);
  assert.equal(said(extended.texts[0], 8), 0);
  assert.deepEqual(trimEdge(extended, 'a', 'in', 2), doc);
  assert.equal(trimEdge(doc, 'a', 'out', 4).texts[0], doc.texts[0]);
});

test('speed updates the word clock without changing the original times or the authored tail', () => {
  const doc = cut(draw(caption));
  const twice = updateClip(doc, 'a', c => ({...c, speed: 2}));
  const item = twice.texts[0];
  assert.equal(onset(item), 6);
  assert.deepEqual([5, 6, 11, 12, 18].map(f => said(item, f)), [1, 2, 2, 3, 4]);
  assert.deepEqual(item.follow!.at, caption.follow!.at);
  assert.equal(resolveMotion(item, 30)!.len, 38);
  assert.equal(onset(doc.texts[0]), 12);
  const slower = updateClip(twice, 'a', c => ({...c, speed: 0.5}));
  assert.equal(onset(slower.texts[0]), 24);
  assert.deepEqual(updateClip(slower, 'a', c => ({...c, speed: 1})).texts, doc.texts);
});

test('trim and speed commute for a clip already at double speed and for an assistant proposal', () => {
  const doc = cut(draw(caption));
  doc.clips[0].speed = 2;
  const manual = updateClip(trimEdge(doc, 'a', 'in', 2.4), 'a', c => ({...c, speed: 1}));
  const plan = planEdit({
    before: doc, policy: 'Review', selection: null, media: [],
    operations: [{op: 'clip', id: 'a', set: {in: 2.4, speed: 1}}],
  });
  assert.deepEqual(plan!.after, manual);
  const item = manual.texts[0];
  assert.deepEqual([onset(item), said(item, 11), said(item, 12)], [12, 1, 2]);
});

test('speed and trim carry the start of a later timed caption, leaving ordinary and free labels in place', () => {
  const doc = cut(draw({...caption, start: 1, dur: 2}));
  doc.texts.push({...caption, id: 'free', clip: undefined}, {...caption, id: 'plain', follow: undefined});
  const next = updateClip(doc, 'a', c => ({...c, in: 2.4, speed: 2}));
  const [item, free, plain] = next.texts;
  assert.equal(item.start, 0.3);
  assert.equal(item.dur, 1);
  assert.equal(onset(item), 6);
  assert.equal(free, doc.texts[1]);
  assert.equal(plain, doc.texts[2]);
});

test('a speed change on a split copy keeps the original phrase progress instead of playing it again', () => {
  const split = splitClip(cut(draw(caption)), 'a', 18, 'b', () => 'copy');
  const changed = updateClip(split, 'b', c => ({...c, speed: 2}));
  const copy = reopen(changed).texts[1];
  assert.equal(onset(copy), -3);
  assert.deepEqual([0, 2, 3].map(f => said(copy, f)), [2, 2, 3]);
  assert.equal(onset(changed.texts[0]), 12);
});

test('a proposal changes speech timing just as a manual speed adjustment does', () => {
  const doc = cut(draw(caption));
  const plan = planEdit({
    before: doc, policy: 'Review', selection: null, media: [],
    operations: [{op: 'clip', id: 'a', set: {speed: 2}}],
  });
  assert.equal(onset(plan!.after.texts[0]), 6);
});

test('a saved split that only had a drawing offset recovers its speech clock on reopen', () => {
  const split = splitClip(cut(draw(caption)), 'a', 15, 'b', () => 'copy');
  delete split.texts[1].follow!.clock;
  const reopened = reopen(split);
  assert.equal(onset(reopened.texts[1]), -3);
  const discarded = patchText(reopened, 'copy', {originalMotion: undefined});
  assert.equal(said(discarded.texts[1], 0), 2);
  assert.deepEqual(reopen(reopened), reopened);
});

for (const at of [3, 70]) {
  for (const id of ['a', 'b']) {
    test(`changing speed of ${id} after splitting at ${at} still exports a stroke confined to one side`, () => {
      const split = splitClip(cut(draw(caption)), 'a', at, 'b', () => 'copy');
      const changed = updateClip(split, id, c => ({...c, speed: 2}));
      assert.doesNotThrow(() => requireMotionSupport(reopen(changed)));
    });
  }
}
