import test from 'node:test';
import assert from 'node:assert/strict';
import {dropShot, stepShot} from '../src/shotOrder.ts';
import {textWindow} from '../shared/texts.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const edit: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'coffee', src: 'raw/coffee.mp4', in: 0, out: 1},
    {id: 'train', src: 'raw/train.mp4', in: 1, out: 3, speed: 2, muted: true, note: 'keep',
      zoom: {scale: 1.2, x: 0.3, y: 0.7}, blur: [{x: 0, y: 0, w: 0.1, h: 0.1, from: 1, to: 2}]},
    {id: 'desk', src: 'raw/desk.mp4', in: 0, out: 2},
  ],
  texts: [{id: 'caption', kind: 'caption', clip: 'train', text: 'morning commute'}],
};
const order = (doc: EditDoc): string => doc.clips.map((clip) => clip.id).join();

test('a step moves one shot one place, with its settings, masks and words', () => {
  const before = structuredClone(edit);
  const earlier = stepShot(edit, 'train', -1);
  const later = stepShot(edit, 'train', 1);
  assert.equal(order(earlier), 'train,coffee,desk');
  assert.equal(order(later), 'coffee,desk,train');
  assert.equal(earlier.clips[0], edit.clips[1]);
  assert.equal(later.texts, edit.texts);
  assert.deepEqual(textWindow(earlier, earlier.texts[0]), {from: 0, len: 30});
  assert.deepEqual(textWindow(later, later.texts[0]), {from: 90, len: 30});
  assert.deepEqual(stepShot(later, 'train', -1), edit);
  assert.deepEqual(edit, before);
});

test('a drop takes the place of the shot under it, in both directions', () => {
  assert.equal(order(dropShot(edit, 'coffee', 'desk')), 'train,desk,coffee');
  assert.equal(order(dropShot(edit, 'desk', 'coffee')), 'desk,coffee,train');
});

test('the ends, a shot that is gone and a drop on itself change nothing', () => {
  assert.equal(stepShot(edit, 'coffee', -1), edit);
  assert.equal(stepShot(edit, 'desk', 1), edit);
  assert.equal(stepShot(edit, 'gone', -1), edit);
  assert.equal(stepShot(edit, 'gone', 1), edit);
  assert.equal(dropShot(edit, 'gone', 'coffee'), edit);
  assert.equal(dropShot(edit, 'coffee', 'gone'), edit);
  assert.equal(dropShot(edit, 'train', 'train'), edit);
});
