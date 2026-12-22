import test from 'node:test';
import assert from 'node:assert/strict';
import {blurStatus, markBlurTime, sourceAt, typeBlurTime, wholeShot, type BlurEdge, type BlurTimingResult} from '../src/blurTiming.ts';
import {clipSpans} from '../shared/texts.ts';
import {boxOn, clipFrames, clipSpeed, type Box, type Clip} from '../shared/types.ts';

const FPS = 30;
const area: Box = {x: 0.1, y: 0.2, w: 0.3, h: 0.4};
const shot: Clip = {id: 'shot', src: 'raw/desk.mp4', in: 0.5, out: 3.5};
const fast: Clip = {id: 'fast', src: 'raw/walk.mp4', in: 1.2345, out: 3.7, speed: 1.5};
const thirds: Clip = {id: 'thirds', src: 'raw/train.mp4', in: 1 / 3, out: 8 / 3, speed: 4};

// The frames Vlog.tsx blurs, with its own expression for the source time.
const drawn = (clip: Clip, box: Box, fps: number = FPS): number[] =>
  Array.from({length: clipFrames(clip, fps)}, (_, frame) => frame).filter((frame) => boxOn(box, clip.in + (frame / fps) * clipSpeed(clip)));

function accepted(result: BlurTimingResult): Box {
  if ('problem' in result) throw new Error(result.problem);
  return result.box;
}
function refused(result: BlurTimingResult, reason: RegExp): void {
  assert.ok('problem' in result, 'expected a refusal');
  assert.match(result.problem, reason);
}

test('start and end on one frame blur exactly that frame, at any speed, trim and frame rate', () => {
  for (const fps of [24, 29.97, 30, 60]) {
    for (const clip of [shot, fast, thirds, {...shot, in: 7.003, out: 9.21, speed: 0.75}]) {
      const last = clipFrames(clip, fps) - 1;
      for (let frame = 0; frame <= last; frame++) {
        const from = accepted(markBlurTime(clip, fps, area, 'from', frame));
        const box = accepted(markBlurTime(clip, fps, from, 'to', frame));
        assert.deepEqual(drawn(clip, box, fps), [frame], `${clip.id} at ${fps} fps, frame ${frame}`);
        assert.equal(box.from, clip.in + (frame / fps) * clipSpeed(clip));
        assert.equal(box.to, frame === last ? clip.out : clip.in + ((frame + 1) / fps) * clipSpeed(clip));
      }
    }
  }
});

test('a later shot is marked from its own first frame and never from its neighbours', () => {
  const {from, len} = clipSpans({clips: [shot, fast, thirds], fps: FPS})[1];
  assert.equal(from, 90);
  const [first, last] = [97, 101]; // playhead frames of the whole video
  const started = accepted(markBlurTime(fast, FPS, area, 'from', first - from));
  const box = accepted(markBlurTime(fast, FPS, started, 'to', last - from));
  assert.deepEqual(drawn(fast, box), [7, 8, 9, 10, 11]);
  assert.deepEqual([6, 7, 11, 12].map((offset) => blurStatus(fast, FPS, box, offset)), ['off', 'on', 'on', 'off']);
  for (const playhead of [from - 1, from + len]) {
    assert.equal(blurStatus(fast, FPS, box, playhead - from), 'outside');
    for (const edge of ['from', 'to'] as const) refused(markBlurTime(fast, FPS, box, edge, playhead - from), /playhead/);
  }
});

test('a single-frame shot can be marked on its only frame', () => {
  const flash: Clip = {...shot, in: 2, out: 2.01};
  assert.equal(clipFrames(flash, FPS), 1);
  const box = accepted(markBlurTime(flash, FPS, accepted(markBlurTime(flash, FPS, area, 'to', 0)), 'from', 0));
  assert.deepEqual(box, {...area, from: 2, to: 2.01});
  assert.deepEqual(drawn(flash, box), [0]);
  refused(markBlurTime(flash, FPS, box, 'to', 1), /playhead/);
});

test('marks that would invert or empty the range are refused, and a repeated mark changes nothing', () => {
  const box: Box = {...area, from: sourceAt(fast, FPS, 20), to: sourceAt(fast, FPS, 30)};
  refused(markBlurTime(fast, FPS, box, 'from', 30), /before the end/);
  refused(markBlurTime(fast, FPS, box, 'to', 19), /after the start/);
  assert.deepEqual(drawn(fast, accepted(markBlurTime(fast, FPS, box, 'from', 29))), [29]);
  assert.deepEqual(drawn(fast, accepted(markBlurTime(fast, FPS, box, 'to', 20))), [20]);
  assert.equal(accepted(markBlurTime(fast, FPS, box, 'from', 20)), box);
  assert.equal(accepted(markBlurTime(fast, FPS, box, 'to', 29)), box);
});

test('typed times that would switch the box off are refused and leave it as it was', () => {
  const box: Box = Object.freeze({...area, from: 1, to: 2});
  const cases: [BlurEdge, string, RegExp][] = [
    ['from', '2.2', /before the end \(2 s\)/], ['from', '2', /before the end/], ['to', '0.9', /after the start \(1 s\)/],
    ['to', '', /Type a time/], ['to', ' ', /Type a time/], ['to', '-', /Type a time/], ['from', 'NaN', /Type a time/], ['to', '1e999', /Type a time/],
    ['from', '0.4', /0\.5–3\.5 s/], ['from', '-1', /0\.5–3\.5 s/], ['to', '3.6', /0\.5–3\.5 s/],
  ];
  for (const [edge, text, reason] of cases) refused(typeBlurTime(shot, FPS, box, edge, text), reason);
  assert.deepEqual(box, {...area, from: 1, to: 2});
  // Frames sit at 1 s and 1.0333 s: nothing is drawn in between.
  refused(typeBlurTime(shot, FPS, {...area, from: 1.001}, 'to', '1.02'), /No video frame/);
  refused(typeBlurTime(shot, FPS, area, 'from', '3.5'), /No video frame/);
});

test('typed times keep their precision, and the rounded time on show never replaces the exact one', () => {
  assert.deepEqual(accepted(typeBlurTime(shot, FPS, {...area, to: 2}, 'from', '1.23456')), {...area, from: 1.23456, to: 2});
  const exact: Box = {...area, from: 1, to: 2 + 4 / 15};
  assert.equal(accepted(typeBlurTime(shot, FPS, exact, 'to', '2.267')), exact);
  assert.equal(accepted(typeBlurTime(shot, FPS, area, 'from', '0.5')), area);
  // The edges of this shot show as 0.333 and 2.667, both just outside it.
  const inside: Box = {...area, from: 1, to: 2};
  assert.equal(accepted(typeBlurTime(thirds, FPS, inside, 'from', '0.333')).from, thirds.in);
  assert.equal(accepted(typeBlurTime(thirds, FPS, inside, 'to', '2.667')).to, thirds.out);
});

test('a box trimmed out of its shot is reported, and the whole shot drops only its times', () => {
  const trimmed: Clip = {...shot, in: 3, out: 5};
  const box: Box = {...area, from: 1, to: 2};
  assert.equal(blurStatus(trimmed, FPS, box, 0), 'never');
  assert.equal(blurStatus(trimmed, FPS, box, -1), 'never');
  const reset = wholeShot(box);
  assert.deepEqual(reset, area);
  assert.equal(drawn(trimmed, reset).length, clipFrames(trimmed, FPS));
  assert.deepEqual(box, {...area, from: 1, to: 2});
  assert.equal(wholeShot(area), area);
});

test('the status matches what is drawn for any saved range', () => {
  for (let from = 1; from < 4; from += 0.037) {
    for (let to = 1; to < 4; to += 0.041) {
      const box: Box = {...area, from, to};
      const frames = drawn(fast, box);
      assert.equal(blurStatus(fast, FPS, box, 0) === 'never', frames.length === 0, `${from}–${to}`);
      if (frames.length) assert.equal(blurStatus(fast, FPS, box, frames[0]), 'on');
    }
  }
});
