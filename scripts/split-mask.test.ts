// A split must leave every timed blur box on exactly the output frames it covered before: one frame
// late shows what it hides. Usage: node --test scripts/split-mask.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {clipSpans, splitClip} from '../shared/texts.ts';
import {boxOn, clipFrames, clipSpeed, emptyEdit, totalFrames, type Box, type Clip, type EditDoc} from '../shared/types.ts';

const AREA = {x: 0.1, y: 0.2, w: 0.3, h: 0.4};
const INTRO: Clip = {id: 'intro', src: 'raw/intro.mp4', in: 0, out: 1};
const SHOT: Clip = {id: 'shot', src: 'raw/desk.mp4', in: 0.5, out: 2.5, speed: 1.25}; // 48 frames at 30 fps

// Source seconds of a clip's frame, as ClipVideo in remotion/Vlog.tsx works them out.
const sourceAt = (clip: Clip, frame: number, fps: number): number => clip.in + (frame / fps) * clipSpeed(clip);
const docWith = (shot: Clip, blur: Box[], fps: number = 30): EditDoc => ({...emptyEdit(), fps, texts: [], clips: [INTRO, {...shot, blur}]});
const split = (edit: EditDoc, id: string, offset: number, newId: string): EditDoc => splitClip(edit, id, offset, newId, (t) => `${t.id}~${newId}`);
const clipOf = (edit: EditDoc, id: string): Clip => edit.clips.find((c) => c.id === id)!;

// The frames of the whole video each of the shot's boxes covers, over all the pieces it is split into.
function coveredFrames(edit: EditDoc): number[][] {
  const covered: number[][] = [];
  for (const {clip, from, len} of clipSpans(edit)) {
    (clip.blur ?? []).forEach((box, i) => {
      covered[i] ??= [];
      for (let f = 0; f < len; f++) if (boxOn(box, sourceAt(clip, f, edit.fps))) covered[i].push(from + f);
    });
  }
  return covered;
}

// One box per frame of the shot, on for that frame only. `shift` moves both ends, in frames.
const oneFrameBoxes = (shot: Clip, fps: number, shift: number = 0): Box[] =>
  Array.from({length: clipFrames(shot, fps)}, (_, f) => ({...AREA, from: sourceAt(shot, f + shift, fps), to: sourceAt(shot, f + 1 + shift, fps)}));

// Boxes move by float error, or by the quarter of a frame the cut may move, never more.
function assertSmallMoves(before: Clip, after: Clip, fps: number): void {
  const most = (0.25 / fps) * clipSpeed(before) + 1e-9;
  after.blur!.forEach((box, i) => {
    for (const k of ['from', 'to'] as const) {
      const was = before.blur![i][k];
      if (was == null) assert.equal(box[k], was);
      else assert.ok(Math.abs(box[k]! - was) <= most, `box ${i}: ${k} moved from ${was} to ${box[k]}`);
    }
  });
}

test('the reported shot keeps local frames 7-12 hidden when split at frame 4', () => {
  const box: Box = {...AREA, from: 0.5 + (7 / 30) * 1.25, to: 0.5 + (13 / 30) * 1.25};
  const edit = docWith({...SHOT, volume: 0.8, fadeIn: 0.2, fadeOut: 0.3}, [box]);
  const original = structuredClone(edit);
  const after = split(edit, 'shot', 4, 'rest');
  assert.deepEqual(coveredFrames(edit), [[37, 38, 39, 40, 41, 42]]); // the intro is 30 frames
  assert.deepEqual(coveredFrames(after), coveredFrames(edit));
  assert.equal(totalFrames(after), totalFrames(edit));
  assert.deepEqual(edit, original);

  const [intro, first, rest] = after.clips;
  const cut = 0.5 + (4 / 30) * 1.25;
  assert.equal(intro, edit.clips[0]);
  assert.equal(first.blur, edit.clips[1].blur);
  assert.deepEqual(first, {...SHOT, out: cut, volume: 0.8, fadeIn: 0.2, blur: [box]});
  assert.deepEqual(rest, {...SHOT, id: 'rest', in: cut, volume: 0.8, fadeOut: 0.3, blur: rest.blur});
  assert.deepEqual({...rest.blur![0], from: box.from, to: box.to}, box);
  for (const k of ['from', 'to'] as const) assert.ok(Math.abs(rest.blur![0][k]! - box[k]!) < 1e-12);
});

test('one-frame boxes survive every split point, and splitting the second half again', () => {
  const edit = docWith(SHOT, oneFrameBoxes(SHOT, 30));
  const want = coveredFrames(edit);
  assert.deepEqual(want, Array.from({length: 48}, (_, f) => [30 + f]));
  for (let offset = 1; offset < 48; offset++) {
    const once = split(edit, 'shot', offset, 'rest');
    assert.deepEqual(coveredFrames(once), want, `split at ${offset}`);
    for (let again = 1; again < 48 - offset; again++) {
      assert.deepEqual(coveredFrames(split(once, 'rest', again, 'end')), want, `split at ${offset}, then ${again}`);
    }
  }
});

// Splits whose cut moves by a quarter of a frame, so both halves round the right way.
const MOVED_CUTS: {shot: Clip; offset: number; moved: number}[] = [
  {shot: {...INTRO, id: 'shot', out: 1.25}, offset: 31, moved: -0.25}, // 37.5 frames, shown as 38
  {shot: {...INTRO, id: 'shot', in: 1.3, out: 2.55}, offset: 30, moved: 0.25}, // just under 37.5, shown as 37
];

test('a cut moved for half-frame rounding, either way, keeps the frames', () => {
  for (const {shot, offset, moved} of MOVED_CUTS) {
    for (const shift of [0, -0.1, -0.5, -0.9]) {
      const edit = docWith(shot, oneFrameBoxes(shot, 30, shift));
      const after = split(edit, 'shot', offset, 'rest');
      const rest = clipOf(after, 'rest');
      // Without this the case would no longer reach the fallback.
      assert.ok(Math.abs((rest.in - sourceAt(shot, offset, 30)) * 30 - moved) < 1e-6, `the cut is at ${rest.in}`);
      assert.deepEqual(coveredFrames(edit), Array.from({length: clipFrames(shot, 30)}, (_, f) => [30 + f]));
      assert.deepEqual(coveredFrames(after), coveredFrames(edit), `${shot.in}-${shot.out}, boxes shifted ${shift}`);
      assert.equal(totalFrames(after), totalFrames(edit));
      assertSmallMoves(clipOf(edit, 'shot'), rest, 30);
    }
  }
});

test('a box between two frames keeps its length, and stays off, where both ends would meet', () => {
  for (const {shot, offset, moved} of MOVED_CUTS) {
    const at = (frame: number): number => sourceAt(shot, offset + frame, 30);
    const third = sourceAt(clipOf(split(docWith(shot, []), 'shot', offset, 'rest'), 'rest'), 3, 30); // at(3 + moved)
    const spans = moved < 0
      ? [[at(2.8), at(2.9)], [third, at(2.9)]] // both ends move down to frame 3, or `to` meets `from` there
      : [[at(3.1), at(3.2)], [at(3.1), third * (1 + Number.EPSILON)]]; // both move up past it, or `from` meets `to`
    const boxes: Box[] = spans.map(([from, to]) => ({...AREA, from, to}));
    const edit = docWith(shot, boxes);
    const after = split(edit, 'shot', offset, 'rest');
    assert.deepEqual(coveredFrames(edit), [[], []]);
    assert.deepEqual(coveredFrames(after), [[], []], `cut moved ${moved}`);
    assertSmallMoves(clipOf(edit, 'shot'), clipOf(after, 'rest'), 30);
    clipOf(after, 'rest').blur!.forEach((box, i) => {
      assert.notEqual(box, boxes[i]); // else the case no longer reaches the fix
      assert.ok(box.from! < box.to!, `box ${i}: ${box.from} to ${box.to}`);
      assert.ok(Math.abs(box.to! - box.from! - (boxes[i].to! - boxes[i].from!)) < 1e-12);
    });
  }
});

test('open-ended, one-sided, trimmed and typed times hold across frame rates, speeds and repeated splits', () => {
  for (const fps of [23.976, 25, 29.97, 30, 60]) {
    for (const speed of [undefined, 0.75, 1.25, 1.5, 2]) {
      for (const start of [0, 0.1, 2.9]) {
        for (const frames of [36, 36.5]) {
          const shot: Clip = {...SHOT, in: start, out: start + (frames / fps) * (speed ?? 1), speed};
          const at = (frame: number): number => sourceAt(shot, frame, fps);
          const typed = (frame: number): number => Number(at(frame).toFixed(3));
          const edit = docWith(shot, [
            AREA,
            {...AREA, from: at(7)},
            {...AREA, to: at(13)},
            {...AREA, from: at(0), to: at(3)},
            {...AREA, from: at(30), to: at(34)},
            {...AREA, from: at(9), to: at(10)},
            {...AREA, from: shot.in - 1, to: shot.out + 1}, // the shot was trimmed inside the box
            {...AREA, from: shot.out + 1}, // the shot was trimmed before the box
            {...AREA, from: typed(11), to: typed(20)},
            {...AREA, from: at(6.2), to: at(6.4)}, // between two frames: never on
          ], fps);
          const want = coveredFrames(edit);
          for (let offset = 1; offset < clipFrames(shot, fps); offset++) {
            const label = `${fps} fps, speed ${speed}, ${shot.in}-${shot.out}, split at ${offset}`;
            let after = split(edit, 'shot', offset, 'rest');
            assert.deepEqual(coveredFrames(after), want, label);
            assert.equal(clipOf(after, 'shot').blur, clipOf(edit, 'shot').blur, label);
            assertSmallMoves(clipOf(edit, 'shot'), clipOf(after, 'rest'), fps);
            for (const id of ['shot', 'rest']) {
              const half = Math.floor(clipFrames(clipOf(after, id), fps) / 2);
              if (half > 0) after = split(after, id, half, `${id}-2`);
            }
            assert.deepEqual(coveredFrames(after), want, `${label}, then both halves`);
            assert.equal(totalFrames(after), totalFrames(edit), label);
          }
        }
      }
    }
  }
});

test('boxes that need no correction are the same objects', () => {
  const steady: Box[] = [AREA, {...AREA, to: 0.6}, {...AREA, from: 1.01, to: 1.4}];
  const edit = docWith(SHOT, steady);
  assert.equal(clipOf(split(edit, 'shot', 4, 'rest'), 'rest').blur, steady);

  const mixed: Box[] = [...steady, {...AREA, from: sourceAt(SHOT, 7, 30)}];
  const blur = clipOf(split(docWith(SHOT, mixed), 'shot', 4, 'rest'), 'rest').blur!;
  steady.forEach((box, i) => assert.equal(blur[i], box));
  assert.notEqual(blur[3], mixed[3]);
  assert.ok(!('to' in blur[3]));

  const plain = split({...edit, clips: [INTRO, SHOT]}, 'shot', 4, 'rest');
  assert.ok(plain.clips.every((c) => !('blur' in c)));
});

test('a clip with too many frames to count still splits, with its boxes as they were', () => {
  const boxes: Box[] = [{...AREA, from: 0.7, to: 0.9}];
  for (const shot of [{...SHOT, out: 1e16}, {...SHOT, out: 1e300, speed: 1e-10}]) {
    assert.ok(!Number.isSafeInteger(clipFrames(shot, 30)));
    const rest = clipOf(split(docWith(shot, boxes), 'shot', 4, 'rest'), 'rest');
    assert.equal(rest.blur, boxes);
    assert.equal(rest.out, shot.out);
  }
});

test('malformed boxes are copied as they are, next to good ones', () => {
  for (const blur of [null, {}, 'none', 3, true, [null], [{...AREA, from: String(sourceAt(SHOT, 7, 30)), to: null}]]) {
    const after = split(docWith(SHOT, blur as unknown as Box[]), 'shot', 4, 'rest');
    for (const id of ['shot', 'rest']) assert.equal(clipOf(after, id).blur, blur, JSON.stringify(blur));
  }
  const timed: Box = {...AREA, from: sourceAt(SHOT, 7, 30)}; // moves, so the list is a new one
  const [bad, good] = clipOf(split(docWith(SHOT, [null as unknown as Box, timed]), 'shot', 4, 'rest'), 'rest').blur!;
  assert.equal(bad, null);
  assert.deepEqual(good, clipOf(split(docWith(SHOT, [timed]), 'shot', 4, 'rest'), 'rest').blur![0]);
  assert.notEqual(good, timed);
});

test('a one-frame box deep in a ten-hour shot stays on its frame', () => {
  const shot: Clip = {...SHOT, out: 36000.5};
  const edit = docWith(shot, [{...AREA, from: sourceAt(shot, 500_000, 30), to: sourceAt(shot, 500_001, 30)}]);
  assert.deepEqual(coveredFrames(edit), [[500_030]]);
  for (const offset of [4, 31, 499_999, 500_000, 500_001]) assert.deepEqual(coveredFrames(split(edit, 'shot', offset, 'rest')), [[500_030]], `split at ${offset}`);
});
