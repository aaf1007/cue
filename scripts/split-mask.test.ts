// Footage a timed blur box hides stays hidden whatever is done to its shot: split, trimmed, slipped, replaced from the
// same recording or played at another speed. Usage: node --test scripts/split-mask.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {splitClip} from '../shared/texts.ts';
import {clipFrames, clipSpeed, emptyEdit, totalFrames, type Box, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {boxOn} from '../shared/blur.ts';
import {markBlurTime, typeBlurTime} from '../src/blurTiming.ts';
import {insertSource, slipSource} from '../src/mediaEdit.ts';

const AREA = {x: 0.1, y: 0.2, w: 0.3, h: 0.4};
const INTRO: Clip = {id: 'intro', src: 'raw/intro.mp4', in: 0, out: 1};
const SHOT: Clip = {id: 'shot', src: 'raw/desk.mp4', in: 0.5, out: 2.5, speed: 1.25}; // 48 frames at 30 fps
const desk: MediaInfo = {src: SHOT.src, duration: 60, width: 720, height: 1280, rotation: 0, hdr: false, thumb: null, proxy: null};

const docWith = (shot: Clip, blur: Box[], fps: number = 30): EditDoc => ({...emptyEdit(), fps, texts: [], clips: [INTRO, {...shot, blur}]});
const split = (edit: EditDoc, id: string, offset: number, newId: string): EditDoc => splitClip(edit, id, offset, newId, (t) => `${t.id}~${newId}`);
const clipOf = (edit: EditDoc, id: string): Clip => edit.clips.find((c) => c.id === id)!;

// Which picture of a recording with this frame rate the shot's frame `f` shows, and where that falls in the recording,
// in whole frames of the video.
const RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 60];
const instant = (clip: Clip, fps: number, f: number): number => Math.round(clip.in * fps) + f * clipSpeed(clip);
const picture = (at: number, fps: number, rate: number): number => Math.floor((at / fps) * rate + 1e-6);
const isBlurred = (clip: Clip, fps: number, f: number): boolean => (clip.blur ?? []).some((box) => boxOn(clip, fps, box, f));

// What the marked frames of `before` show is not on show in any of these pieces, of whatever recording it is. At
// another speed the frame beside them can blur too: that one is no promise. Nor is footage from outside the shot, or a
// recording slower than the video, which shows one picture on several frames.
function assertStaysHidden(before: Clip, [first, last]: readonly number[], after: readonly Clip[], fps: number, what: string): void {
  const end = clipFrames(before, fps) - 1;
  const [low, high] = [instant(before, fps, 0) - 1e-6, instant(before, fps, end) + 1e-6];
  for (const rate of RATES.filter((each) => each > fps * 0.99)) {
    const hidden = new Set<number>();
    for (let f = first; f <= last; f++) {
      assert.ok(isBlurred(before, fps, f), `${what}: marked frame ${f} is bare`);
      hidden.add(picture(instant(before, fps, f), fps, rate));
    }
    for (const clip of after) {
      for (let f = 0; f < clipFrames(clip, fps); f++) {
        const at = instant(clip, fps, f);
        if (at < low || at > high || !hidden.has(picture(at, fps, rate)) || isBlurred(clip, fps, f)) continue;
        // A recording a hair slower than the video repeats a picture now and then: on show before is no news.
        const neighbours = [first - 1, last + 1].filter((n) => n >= 0 && n <= end && !isBlurred(before, fps, n));
        if (neighbours.some((n) => picture(instant(before, fps, n), fps, rate) === picture(at, fps, rate))) continue;
        assert.fail(`${what}: picture ${picture(at, fps, rate)} of a ${rate.toFixed(2)} fps recording on show at frame ${f}`);
      }
    }
  }
}

// Marked at the playhead, as Properties' Start and End here do.
function marked(clip: Clip, fps: number, first: number, last: number): Box {
  const start = markBlurTime(clip, fps, AREA, 'from', first);
  if ('problem' in start) throw new Error(start.problem);
  const end = markBlurTime(clip, fps, start.box, 'to', last);
  if ('problem' in end) throw new Error(end.problem);
  return end.box;
}

test('a trim, a slip, a split, another In or another speed never shows what a box hides', () => {
  let checked = 0;
  for (const fps of [24, 25, 29.97, 30, 60]) {
    for (const speed of [undefined, 0.5, 0.7, 0.8, 1.25, 1.4, 1.5, 2, 3]) {
      for (const start of [0, 1.349, 1.35, 2.0167]) { // a frame's own time, then between two
        const shot: Clip = {...SHOT, in: start, out: start + (40 / fps) * (speed ?? 1), speed};
        const last = clipFrames(shot, fps) - 1;
        for (const [a, b] of [[0, 5], [9, 9], [12, 21], [last - 3, last]]) {
          const clip: Clip = {...shot, blur: [marked(shot, fps, a, b)]};
          const edit = docWith(clip, clip.blur!, fps);
          const what = `${fps} fps, ${speed ?? 1}x, In ${start}, frames ${a} to ${b}`;
          for (const by of [-0.31, -0.017, 0.009, 0.0167, 0.1, 0.25]) {
            const from = Math.max(0, start + by);
            assertStaysHidden(clip, [a, b], [{...clip, in: from}], fps, `${what}, left edge moved to ${from}`);
            assertStaysHidden(clip, [a, b], [{...clip, out: clip.out + by}], fps, `${what}, right edge moved by ${by}`);
            const range = {start: from, end: from + (clip.out - clip.in), replace: clip};
            assertStaysHidden(clip, [a, b], [clipOf(insertSource({edit, media: desk, range}).edit, 'shot')], fps, `${what}, replaced from ${from}`);
          }
          for (const by of [-1, 1] as const) assertStaysHidden(clip, [a, b], [clipOf(slipSource(edit, 'shot', desk, by), 'shot')], fps, `${what}, slipped by ${by}`);
          for (const other of [0.37, 0.5, 0.9, 1, 1.1, 1.33, 1.75, 2.5]) assertStaysHidden(clip, [a, b], [{...clip, speed: other}], fps, `${what}, played at ${other}x`);
          for (let offset = 1; offset <= last; offset += 2) {
            const after = split(edit, 'shot', offset, 'rest');
            assertStaysHidden(clip, [a, b], [clipOf(after, 'shot'), clipOf(after, 'rest')], fps, `${what}, split at ${offset}`);
            checked++;
          }
        }
      }
    }
  }
  assert.ok(checked > 5_000, `${checked} splits`);
});

test('a time typed for one shot covers the same footage after every trim of it', () => {
  const shot: Clip = {id: 'shot', src: SHOT.src, in: 1, out: 4};
  for (const text of ['1.067', '1.08', '2', '2.0333', '3.017']) {
    const typed = typeBlurTime(shot, 30, AREA, 'from', text);
    assert.ok('box' in typed);
    const clip: Clip = {...shot, blur: [typed.box]};
    const covered = [Math.floor(Number(text) * 30 + 1e-6) - 30, 89]; // the frame the time falls in, and all after it
    for (let by = 0; by < 0.2; by += 0.003) assertStaysHidden(clip, covered, [{...clip, in: 1 + by}], 30, `from ${text}, In ${1 + by}`);
  }
});

test('a shot split again and again, each piece at a speed of its own, never shows what its box hid', () => {
  for (const speed of [1, 0.7, 1.4]) {
    const shot: Clip = {...SHOT, in: 1.349, out: 1.349 + (60 / 30) * speed, speed};
    const clip: Clip = {...shot, blur: [marked(shot, 30, 20, 33)]};
    let edit = docWith(clip, clip.blur!);
    for (const [round, offset] of [31, 25, 21, 9].entries()) edit = split(edit, 'shot', offset, `piece${round}`);
    const pieces = edit.clips.filter(({src}) => src === SHOT.src);
    assert.equal(pieces.length, 5);
    assertStaysHidden(clip, [20, 33], pieces, 30, `${speed}x, in five pieces`);
    assertStaysHidden(clip, [20, 33], pieces.map((piece, i) => ({...piece, speed: [1, 0.5, 1.33, 2, 0.9][i]})), 30, `${speed}x, five pieces at five speeds`);
  }
});

test('at another speed a box is on beside its first and last frames, and nowhere else', () => {
  const box: Box = {...AREA, from: 1, to: 1.5}; // whole frames 30 to 44
  for (const [speed, first, last] of [[1, 15, 29], [2, 8, 14], [0.5, 29, 59], [1.4, 11, 21]] as const) {
    const clip: Clip = {...SHOT, in: 0.5, out: 2.5, speed};
    const on = Array.from({length: clipFrames(clip, 30)}, (_, f) => f).filter((f) => boxOn(clip, 30, box, f));
    assert.deepEqual([on[0], on.at(-1), on.length], [first, last, last - first + 1], `${speed}x`);
  }
  // 45 frames at 1.4x are 63 whole ones, float noise aside: 62.99999999999999.
  const noisy: Clip = {...SHOT, in: 0, out: 7, speed: 1.4};
  assert.deepEqual([44, 45, 46].map((f) => boxOn(noisy, 30, {...AREA, from: 2.1, to: 64 / 30}, f)), [false, true, false]);
});

test('the reported shot keeps local frames 7-12 hidden when split at frame 4', () => {
  const box = marked(SHOT, 30, 7, 12);
  const edit = docWith({...SHOT, volume: 0.8, fadeIn: 0.2, fadeOut: 0.3}, [box]);
  const original = structuredClone(edit);
  const after = split(edit, 'shot', 4, 'rest');
  assert.equal(totalFrames(after), totalFrames(edit));
  assert.deepEqual(edit, original);
  const [intro, first, rest] = after.clips;
  const cut = 0.5 + (4 / 30) * 1.25;
  assert.equal(intro, edit.clips[0]);
  assert.deepEqual(first, {...SHOT, out: cut, volume: 0.8, fadeIn: 0.2, blur: [box]});
  assert.deepEqual(rest, {...SHOT, id: 'rest', in: cut, volume: 0.8, fadeOut: 0.3, blur: [box]});
  // The marked frames, and the one beside them on each side that this speed can't tell apart.
  assert.deepEqual(Array.from({length: 44}, (_, f) => f).filter((f) => boxOn(rest, 30, box, f)), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('both halves of a split keep the very boxes of the shot, whatever they hold', () => {
  const timed: Box[] = [AREA, {...AREA, to: 0.6}, {...AREA, from: 1.01, to: 1.4}];
  for (const blur of [timed, null, {}, 'none', 3, true, [null], [{...AREA, from: '0.8', to: null}]]) {
    for (const shot of [SHOT, {...SHOT, out: 1e16}, {...SHOT, out: 1e300, speed: 1e-10}]) { // too many frames to count
      const after = split(docWith(shot, blur as unknown as Box[]), 'shot', 4, 'rest');
      for (const id of ['shot', 'rest']) assert.equal(clipOf(after, id).blur, blur, JSON.stringify(blur));
    }
  }
  assert.ok(split({...emptyEdit(), texts: [], clips: [INTRO, SHOT]}, 'shot', 4, 'rest').clips.every((c) => !('blur' in c)));
});

test('a one-frame box deep in a ten-hour shot stays on its footage', () => {
  const shot: Clip = {...SHOT, out: 36000.5};
  const clip: Clip = {...shot, blur: [marked(shot, 30, 500_000, 500_000)]};
  const on = (piece: Clip, from: number): boolean[] => [-2, -1, 0, 1, 2].map((by) => boxOn(piece, 30, clip.blur![0], from + by));
  const around = on(clip, 500_000);
  assert.deepEqual([around[0], around[2], around[4]], [false, true, false]);
  for (const offset of [4, 32, 499_996]) { // whole source frames, so the picture doesn't shift
    assert.deepEqual(on(clipOf(split(docWith(shot, clip.blur!), 'shot', offset, 'rest'), 'rest'), 500_000 - offset), around, `split at ${offset}`);
  }
});
