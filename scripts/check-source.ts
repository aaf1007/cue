import test from 'node:test';
import assert from 'node:assert/strict';
import {InvalidSourceRange, insertSource} from '../src/mediaEdit.ts';
import {emptyEdit, totalFrames, type EditDoc, type MediaInfo} from '../shared/types.ts';

const media: MediaInfo = {
  src: 'raw/walk.mp4', width: 720, height: 1280, duration: 8.5,
  rotation: 0, hdr: false, thumb: null, proxy: null,
};
const edit: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'first', src: 'raw/coffee.mp4', in: 0.5, out: 3.5, speed: 2, muted: true, note: 'different take',
      zoom: {scale: 1.2, x: 0.3, y: 0.7}, blur: [{x: 0, y: 0, w: 0.1, h: 0.1}]},
    {id: 'last', src: 'raw/train.mp4', in: 0, out: 2.25},
  ],
  texts: [{id: 'caption', kind: 'caption', clip: 'first', text: 'morning commute'}],
};

test('quick add starts a new cut with at most 2.5 seconds', () => {
  for (const duration of [1, 8]) {
    const cut = insertSource({edit: emptyEdit(), media: {...media, duration}});
    assert.equal(cut.frame, 0);
    assert.deepEqual(cut.edit.clips, [{id: cut.id, src: media.src, in: 0, out: Math.min(duration, 2.5)}]);
  }
});

test('mark In and Out inserts the range after the sped up first shot', () => {
  const cut = insertSource({edit, media, afterId: 'first', range: {start: 1.75, end: 4.75}});
  assert.equal(cut.frame, 45);
  assert.deepEqual(cut.edit.clips.map(c => c.id), ['first', cut.id, 'last']);
  assert.deepEqual(cut.edit.clips[1], {id: cut.id, src: media.src, in: 1.75, out: 4.75});
  assert.equal(edit.clips.length, 2);
});

test('replace keeps the timeline duration, audio settings, crop, masks and attached caption', () => {
  const cut = insertSource({edit, media, range: {start: 1.25, end: 4.25, replace: edit.clips[0]}});
  assert.equal(totalFrames(cut.edit), totalFrames(edit));
  assert.equal(cut.id, 'first');
  assert.equal(cut.frame, 0);
  assert.equal(cut.edit.texts, edit.texts);
  const old = edit.clips[0];
  assert.equal(old.note, 'different take');
  assert.deepEqual(cut.edit.clips[0], {
    id: 'first', src: media.src, in: 1.25, out: 4.25, muted: true, speed: 2, zoom: old.zoom,
    blur: old.blur!.map(box => ({...box, was: {[old.src]: {}}})), // on for the whole shot there
  });
});

test('never replace a changed clip, change its duration or insert outside the recording', () => {
  for (const range of [
    {start: 0, end: 3, replace: {...edit.clips[0], muted: false}},
    {start: 0, end: 1, replace: edit.clips[0]},
    {start: 1, end: 1}, {start: -1, end: 4}, {start: 4, end: 9}, {start: 0, end: NaN},
  ]) {
    assert.throws(() => insertSource({edit, media, range}), InvalidSourceRange);
  }
});
