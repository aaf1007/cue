import test from 'node:test';
import assert from 'node:assert/strict';
import {blurAreaProblem, blurStatus, markBlurTime, showSide, typeBlurArea, typeBlurTime, wholeShot, type BlurEdge, type BlurSide, type BlurTimingResult} from '../src/blurTiming.ts';
import {clipSpans} from '../shared/texts.ts';
import {clipFrames, clipSpeed, type Box, type Clip} from '../shared/types.ts';

const FPS = 30;
const area: Box = {x: 0.1, y: 0.2, w: 0.3, h: 0.4};
const shot: Clip = {id: 'shot', src: 'raw/desk.mp4', in: 0.5, out: 3.5};
const fast: Clip = {id: 'fast', src: 'raw/walk.mp4', in: 1.2345, out: 3.7, speed: 1.5};
const thirds: Clip = {id: 'thirds', src: 'raw/train.mp4', in: 1 / 3, out: 8 / 3, speed: 4};

// Where the shot's frame falls in the recording, in whole frames, and the shot's frames where a box is on: next to a
// whole frame that any part of the box's range falls in.
const place = (clip: Clip, frame: number, fps: number = FPS): number => Number((Math.round(clip.in * fps) + frame * clipSpeed(clip)).toFixed(6));
const drawn = (clip: Clip, box: Box, fps: number = FPS): number[] =>
  Array.from({length: clipFrames(clip, fps)}, (_, frame) => frame).filter((frame) => {
    const at = place(clip, frame, fps);
    return [Math.floor(at), Math.ceil(at)].some((whole) => whole + 1 - (box.from ?? -Infinity) * fps > 1e-4 && (box.to ?? Infinity) * fps - whole > 1e-4);
  });

function accepted(result: BlurTimingResult): Box {
  if ('problem' in result) throw new Error(result.problem);
  return result.box;
}
function refused(result: BlurTimingResult, reason: RegExp): void {
  assert.ok('problem' in result, 'expected a refusal');
  assert.match(result.problem, reason);
}

test('start and end on one frame blur that frame alone, and at another speed at most the one on either side', () => {
  for (const fps of [24, 29.97, 30, 60]) {
    for (const clip of [shot, fast, thirds, {...shot, speed: 0.5}, {...shot, in: 7.003, out: 9.21, speed: 0.75}]) {
      const last = clipFrames(clip, fps) - 1;
      const whole = [clip, thirds].every(({speed = 1}) => Number.isInteger(speed)) && clip.speed !== 0.5;
      for (let frame = 0; frame <= last; frame++) {
        const from = accepted(markBlurTime(clip, fps, area, 'from', frame));
        const box = accepted(markBlurTime(clip, fps, from, 'to', frame));
        const what = `${clip.id} at ${fps} fps, frame ${frame}`;
        const on = drawn(clip, box, fps);
        assert.ok(on.includes(frame), what);
        const spare = whole ? 0 : Math.ceil(1 / clipSpeed(clip));
        assert.ok(on[0] >= frame - spare && on.at(-1)! <= frame + spare, `${what}: ${on.join()}`);
        assert.deepEqual([frame - 2, frame - 1, frame, frame + 1, frame + 2].filter((f) => blurStatus(clip, fps, box, f) === 'on'), on.filter((f) => Math.abs(f - frame) <= 2), what);
        // Nothing the speed skips next to it is left bare for a later trim or speed to show.
        if (frame > 0) assert.ok(box.from! * fps <= Math.floor(place(clip, frame - 1, fps)) + 1 + 1e-6, what);
        if (frame < last) assert.ok(box.to! * fps >= Math.ceil(place(clip, frame + 1, fps)) - 1e-6, what);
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
  assert.deepEqual(box, {...area, from: 2, to: 61 / 30}); // the whole source frame, past the shot's own end
  assert.deepEqual(drawn(flash, box), [0]);
  refused(markBlurTime(flash, FPS, box, 'to', 1), /playhead/);
});

test('marks that would invert or empty the range are refused, and a repeated mark changes nothing', () => {
  const box = accepted(markBlurTime(fast, FPS, accepted(markBlurTime(fast, FPS, area, 'from', 20)), 'to', 29));
  const on = drawn(fast, box);
  refused(markBlurTime(fast, FPS, box, 'from', on.at(-1)! + 1), /before the end/);
  refused(markBlurTime(fast, FPS, box, 'to', on[0] - 1), /after the start/);
  for (const [edge, frame] of [['from', 29], ['to', 20]] as const) {
    const one = drawn(fast, accepted(markBlurTime(fast, FPS, box, edge, frame)));
    assert.ok(one.includes(frame) && one.length <= 3, one.join());
  }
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
  // At 4x this shot shows the source frames at 1.133 s and 1.267 s: nothing in between is drawn.
  refused(typeBlurTime(thirds, FPS, {...area, from: 1.17}, 'to', '1.26'), /No video frame/);
  refused(typeBlurTime(shot, FPS, area, 'from', '3.5'), /No video frame/);
});

test('a time typed as it is shown, or between two frames, hides the frame it falls in', () => {
  // Source frame 32 starts at 1.0667 s and shows as 1.067: typed again as a new start, it must not begin a frame late.
  assert.equal(drawn(shot, accepted(typeBlurTime(shot, FPS, area, 'from', '1.067')))[0], 32 - 15);
  assert.equal(drawn(shot, accepted(typeBlurTime(shot, FPS, area, 'from', '1.08')))[0], 32 - 15);
  assert.equal(drawn(shot, accepted(typeBlurTime(shot, FPS, area, 'to', '1.08'))).at(-1), 32 - 15);
  assert.deepEqual(drawn(shot, accepted(typeBlurTime(shot, FPS, {...area, from: 1.001}, 'to', '1.02'))), [15]);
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

test('a shot with more frames than 32 bits hold is still timed to the frame', () => {
  const long: Clip = {...shot, in: 0, out: 1e8};
  const last = clipFrames(long, FPS) - 1;
  assert.equal(last, 2_999_999_999);
  for (const frame of [1, 2_500_000_000, last]) {
    const box: Box = {...area, from: place(long, frame) / FPS, to: place(long, frame + 1) / FPS};
    assert.equal(blurStatus(long, FPS, box, frame), 'on', `frame ${frame}`);
    assert.equal(blurStatus(long, FPS, box, frame - 1), 'off', `before frame ${frame}`);
  }
  assert.equal(blurStatus(long, FPS, {...area, from: place(long, last + 1) / FPS}, last), 'never');
});

test('a damaged length never hangs the search for a blurred frame', () => {
  const box: Box = {...area, from: 1, to: 2}; // on from frame 15
  for (const out of [1e300, Number.MAX_VALUE, Infinity]) {
    const endless: Clip = {...shot, out};
    assert.deepEqual([14, 15].map((offset) => blurStatus(endless, FPS, box, offset)), ['off', 'on'], `out ${out}`);
    assert.equal(blurStatus(endless, FPS, {...area, from: Number.MAX_VALUE}, 0), 'never', `out ${out}`);
  }
  assert.equal(blurStatus({...shot, speed: 1e-320}, FPS, box, 0), 'never');
  for (const broken of [{in: NaN}, {out: NaN}]) assert.equal(blurStatus({...shot, ...broken}, FPS, box, 0), 'never');
  // At 1 fps from 0 s a frame's time is its number, so this is the last step the search can take.
  const top = Number.MAX_SAFE_INTEGER - 1;
  assert.equal(blurStatus({...shot, in: 0, out: 1e300}, 1, {...area, from: top}, top), 'on');
});

const PICTURE = {width: 1080, height: 1920};

test('typed numbers that would hide the box are refused and leave it as it was', () => {
  const box: Box = Object.freeze({...area, from: 1, to: 2});
  const cases: [BlurSide, string, RegExp][] = [
    ['w', '0', /w must be at least 0\.001/], ['h', '0', /h must be at least 0\.001/], ['w', '0.0005', /w must be at least/], ['h', '0.0005', /h must be at least/],
    ['x', '1', /x must be at most 0\.999/], ['y', '1', /y must be at most 0\.999/], ['x', '1.5', /outside the picture/], ['y', '40', /outside the picture/], ['x', '0.9999', /outside the picture/],
    ['x', '-0.1', /x can't be negative/], ['y', '-5', /y can't be negative/], ['w', '-0.3', /w can't be negative/], ['h', '-1', /h can't be negative/],
    ['x', '', /number for x/], ['y', ' ', /number for y/], ['w', '-', /number for w/], ['h', '1e999', /number for h/], ['x', 'NaN', /number for x/],
  ];
  for (const [side, text, reason] of cases) refused(typeBlurArea(PICTURE, box, side, text), reason);
  assert.deepEqual(box, {...area, from: 1, to: 2});
});

test('typed numbers change only their own side and keep their precision', () => {
  const box: Box = {...area, from: 1, to: 2};
  assert.deepEqual(accepted(typeBlurArea(PICTURE, box, 'x', '0')), {...box, x: 0});
  assert.deepEqual(accepted(typeBlurArea(PICTURE, box, 'y', '0.95')), {...box, y: 0.95}); // crosses the bottom edge
  assert.deepEqual(accepted(typeBlurArea(PICTURE, box, 'w', '1')), {...box, w: 1}); // crosses the right edge
  assert.deepEqual(accepted(typeBlurArea(PICTURE, box, 'h', '0.12345')), {...box, h: 0.12345});
  const exact: Box = {x: 1 / 3, y: -0.3336, w: 0.12345, h: 0.4};
  for (const [side, text] of [['x', '0.333'], ['y', '-0.334'], ['w', '0.123'], ['w', '0.12345'], ['h', '0.40']] as const) {
    assert.equal(accepted(typeBlurArea(PICTURE, exact, side, text)), exact, `${side} ${text}`);
  }
});

test('a box past the top or left edge moves back in steps, never out of sight', () => {
  const crossing: Box = {x: -0.2, y: -0.3, w: 0.5, h: 0.4};
  assert.equal(blurAreaProblem(PICTURE, crossing), null);
  assert.deepEqual(accepted(typeBlurArea(PICTURE, crossing, 'x', '-0.1')), {...crossing, x: -0.1});
  assert.deepEqual(accepted(typeBlurArea(PICTURE, crossing, 'y', '0')), {...crossing, y: 0});
  assert.deepEqual(accepted(typeBlurArea(PICTURE, crossing, 'w', '0.25')), {...crossing, w: 0.25});
  refused(typeBlurArea(PICTURE, crossing, 'x', '-0.25'), /x can't be negative/);
  refused(typeBlurArea(PICTURE, crossing, 'w', '0.2'), /x \+ w must be at least 0\.001/);
  refused(typeBlurArea(PICTURE, crossing, 'h', '0.1'), /y \+ h must be at least 0\.001/);
  refused(typeBlurArea(PICTURE, {...crossing, x: -0.9}, 'x', '-0.8'), /x \+ w must be/);
});

test('a saved box that covers nothing is put right one number at a time, in any order', () => {
  for (const order of [['x', 'y', 'w', 'h'], ['h', 'w', 'y', 'x'], ['w', 'x', 'h', 'y']] as const) {
    let box: Box = {x: 2, y: 1, w: 0, h: -0.5};
    for (const side of order) {
      assert.ok(blurAreaProblem(PICTURE, box), `${order.join()} before ${side}`);
      box = accepted(typeBlurArea(PICTURE, box, side, String(area[side])));
    }
    assert.equal(blurAreaProblem(PICTURE, box), null);
    assert.deepEqual(box, area);
  }
  const {x: _x, ...rest} = area;
  const missing = rest as Box;
  assert.equal(showSide(missing, 'x'), '');
  assert.match(blurAreaProblem(PICTURE, missing) ?? '', /x must be a number/);
  assert.deepEqual(accepted(typeBlurArea(PICTURE, missing, 'w', '0.5')), {...missing, w: 0.5});
  assert.deepEqual(accepted(typeBlurArea(PICTURE, missing, 'x', '0')), {...area, x: 0});
});

test('a box is reported exactly when it covers less than a pixel of the picture', () => {
  const seen: Partial<Box>[] = [
    {x: 0, y: 0, w: 1, h: 1}, {x: 0.999}, {y: 0.999}, {w: 0.001}, {h: 0.001}, {w: 1 / 1080}, {h: 1 / 1920}, {x: 1079 / 1080}, {y: 1919 / 1920},
    {x: -0.299}, {y: -0.399}, {x: -1, w: 3}, {x: 0.7, w: 0.3}, {y: 0.9, h: 5},
  ];
  for (const sides of seen) assert.equal(blurAreaProblem(PICTURE, {...area, ...sides}), null, JSON.stringify(sides));
  const unseen: Partial<Box>[] = [{x: 1}, {x: 1.2}, {y: 1}, {w: 0}, {h: 0}, {w: -0.2}, {w: 0.0005}, {h: 0.0005}, {x: -0.3}, {y: -0.4}, {x: -2}];
  for (const sides of unseen) assert.ok(blurAreaProblem(PICTURE, {...area, ...sides}), JSON.stringify(sides));
  // Against the insets Vlog.tsx clips the blur to.
  for (let x = -1.5; x < 1.5; x += 0.07) {
    for (let w = -0.5; w < 2; w += 0.09) {
      const [left, right] = [x, 1 - x - w];
      const pixels = (Math.min(1, 1 - right) - Math.max(0, left)) * PICTURE.width;
      assert.equal(blurAreaProblem(PICTURE, {...area, x, w}) === null, pixels >= 1, `x ${x}, w ${w}`);
    }
  }
});
