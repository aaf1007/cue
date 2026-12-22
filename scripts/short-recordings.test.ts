import test from 'node:test';
import assert from 'node:assert/strict';
import {shortRecordingWarning, shortRecordings} from '../src/shortRecordings.ts';
import {emptyEdit, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';

const recording = (duration: number, src = 'raw/short.mp4'): MediaInfo => ({
  src, duration, width: 720, height: 1280, rotation: 0, hdr: false, proxy: null, thumb: null,
});
const cut = (...clips: Partial<Clip>[]): EditDoc => ({
  ...emptyEdit(),
  clips: clips.map((clip, index): Clip => ({id: 'c' + index, src: 'raw/short.mp4', in: 0, out: 1, ...clip})),
});

test('a sped up shot longer than its replaced recording reports the frozen frames', () => {
  // 48 output frames, 1.25 source frames apart from frame 15: the 1 s recording is over from the 13th.
  assert.deepEqual(shortRecordings(cut({in: 0.5, out: 2.5, speed: 1.25}), [recording(1)]), [
    {shot: 1, file: 'short.mp4', ends: 1, out: 2.5, held: 1.2},
  ]);
});

test('the hold is measured on screen for slowed, sped up and very short shots', () => {
  const held = (clip: Partial<Clip>, duration: number): number[] => shortRecordings(cut(clip), [recording(duration)]).map(s => s.held);
  assert.deepEqual(held({out: 1.2, speed: 0.25}, 1), [0.8]);
  assert.deepEqual(held({out: 12, speed: 8}, 8), [0.5]);
  assert.deepEqual(held({in: 1.5, out: 1.56}, 1), [2 / 30]); // two frames, both past the end
  assert.deepEqual(held({in: 3, out: 3.01}, 1), [1 / 30]);
  assert.deepEqual(held({out: 1.2, speed: 4}, 1), []); // one repeated frame at the end of a longer shot
});

test('trims that end with their recording never warn, whatever the rounding', () => {
  for (const fps of [24, 30, 60]) {
    for (const speed of [undefined, 0, 0.25, 0.5, 0.75, 1.25, 1.5, 2, 4, 8]) {
      for (const duration of [0.05, 1, 2.37, 8.508333]) {
        for (const start of [0, 0.013, 0.4, 0.77, 0.99]) {
          // 5 ms over: an Out typed to two decimals.
          for (const out of [duration, duration + 0.005]) {
            const edit = {...cut({in: duration * start, out, speed}), fps};
            assert.deepEqual(shortRecordings(edit, [recording(duration)]), [], JSON.stringify({fps, speed, duration, start, out}));
          }
        }
      }
    }
  }
});

test('recordings with no known duration are left to the existing export flow', () => {
  const edit = cut({out: 5});
  for (const media of [[], [recording(1, 'raw/other.mp4')], [recording(0)], [recording(NaN)]]) {
    assert.deepEqual(shortRecordings(edit, media), []);
    assert.equal(shortRecordingWarning(edit, media), null);
  }
});

test('shots sharing a recording are checked one by one and numbered as in the cut', () => {
  const edit = cut({out: 3}, {}, {src: 'raw/walk.mp4', out: 3}, {in: 0.5, out: 2});
  const before = structuredClone(edit);
  assert.deepEqual(shortRecordings(edit, [recording(1), recording(8, 'raw/walk.mp4')]).map(s => s.shot), [1, 4]);
  assert.deepEqual(edit, before);
});

test('the warning names the shot, its timing and what to do', () => {
  const warning = shortRecordingWarning(cut({}, {in: 0.5, out: 2.5, speed: 1.25}), [recording(1)]) ?? '';
  assert.match(warning, /^A shot runs past/);
  assert.match(warning, /^Shot 2 · short\.mp4: recording ends at 1\.00s, Out is 2\.50s \(frozen for 1\.20s\)$/m);
  assert.match(warning, /Rescan in Media.*shorten or replace/);
  assert.match(warning, /Export anyway\?$/);
  assert.doesNotMatch(warning, /raw\//);
});

test('a long list of short recordings stays short', () => {
  const listed = (count: number): string => shortRecordingWarning(cut(...Array.from({length: count}, (): Partial<Clip> => ({out: 3}))), [recording(1)]) ?? '';
  assert.match(listed(8), /^8 shots run past/);
  assert.equal(listed(8).match(/^Shot \d+ · /gm)?.length, 5);
  assert.match(listed(8), /^…and 3 more$/m);
  assert.equal(listed(5).match(/^Shot \d+ · /gm)?.length, 5);
  assert.doesNotMatch(listed(5), /more$/m);
});
