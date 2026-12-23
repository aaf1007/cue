import test from 'node:test';
import assert from 'node:assert/strict';
import {blurredFrames} from '../shared/blur.ts';
import {splitClip} from '../shared/texts.ts';
import {InvalidSourceRange, insertSource, replaceSource, slippedIn, slipSource} from '../src/mediaEdit.ts';
import {clipFrames, clipSpeed, emptyEdit, totalFrames, type Box, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';

const recording = (src: string, duration: number): MediaInfo => ({
  src, duration, width: 720, height: 1280, rotation: 0, hdr: false, thumb: null, proxy: null,
});
const walk = recording('raw/walk.mp4', 8.5);
const coffee = recording('raw/coffee.mp4', 8.5);
const place = {x: 0.1, y: 0.2, w: 0.3, h: 0.1};
const shot: Clip = {
  id: 'shot', src: coffee.src, in: 1, out: 4, speed: 2, volume: 0.5, note: 'best pour',
  zoom: {scale: 1.2, x: 0.3, y: 0.7}, blur: [place, {...place, from: 2, to: 3.02}, {...place, from: 3.4}],
};
const cut = (clip: Clip): EditDoc => ({
  ...emptyEdit(),
  clips: [{id: 'before', src: walk.src, in: 0, out: 1}, clip, {id: 'after', src: walk.src, in: 2, out: 4.25}],
  texts: [{id: 'words', kind: 'caption', clip: clip.id, text: 'morning coffee', start: 0.5}],
});
const edit = cut(shot);

// For each output frame, which masks are on: those with any part of a whole source frame next to it in their range.
const masksByFrame = (clip: Clip): boolean[][] => Array.from({length: clipFrames(clip, edit.fps)}, (_, frame) => {
  const at = Number((Math.round(clip.in * edit.fps) + frame * clipSpeed(clip)).toFixed(6));
  return (clip.blur ?? []).map(box => [Math.floor(at), Math.ceil(at)].some(source =>
    source + 1 - (box.from ?? -Infinity) * edit.fps > 1e-4 && (box.to ?? Infinity) * edit.fps - source > 1e-4));
});
// The source frames a normal-speed shot shows, and those of them under a mask.
const shownFrames = (clip: Clip): number[] => Array.from({length: clipFrames(clip, edit.fps)}, (_, frame) => Math.round(clip.in * edit.fps) + frame);
const hiddenFrames = (clip: Clip): number[] => {
  const masks = masksByFrame(clip);
  return shownFrames(clip).filter((_, frame) => masks[frame].some(Boolean));
};
const replacedShot = (clip: Clip, start: number, media = coffee): Clip =>
  insertSource({edit: cut(clip), media, range: {start, end: start + (clip.out - clip.in), replace: clip}}).edit.clips[1];
const slippedShot =(clip: Clip, by: 1 | -1, media = coffee): Clip => slipSource(cut(clip), clip.id, media, by).clips[1];
const refusal = (words: RegExp) => (error: unknown): boolean => error instanceof InvalidSourceRange && words.test(error.message);

test('a swap keeps In when it fits, and everything but the recording and its note', () => {
  const original = structuredClone(edit);
  const swapped = replaceSource(edit, 'shot', walk);
  const {note: _note, ...kept} = shot;
  const {blur, ...rest} = swapped.clips[1];
  assert.deepEqual({...rest, blur: blur?.map(({was: _was, ...box}) => box)}, {...kept, src: walk.src});
  assert.equal(swapped.clips[0], edit.clips[0]);
  assert.equal(swapped.clips[2], edit.clips[2]);
  assert.equal(swapped.texts, edit.texts);
  assert.deepEqual(edit, original);
});

test('a swap moves In earlier only when the recording needs it, with the masks on the same frames', () => {
  const swapped = replaceSource(edit, 'shot', recording(walk.src, 3.25));
  assert.equal(swapped.clips[1].in, 0.25);
  assert.equal(swapped.clips[1].out, 3.25);
  assert.equal(totalFrames(swapped), totalFrames(edit));
  assert.deepEqual(masksByFrame(swapped.clips[1]), masksByFrame(shot));
});

test('a recording exactly as long as the shot swaps in from zero with the same frames', () => {
  const exact = recording(walk.src, 3);
  const swapped = replaceSource(edit, 'shot', exact);
  assert.equal(swapped.clips[1].in, 0);
  assert.equal(swapped.clips[1].out, 3);
  assert.equal(totalFrames(swapped), totalFrames(edit));
});

test('a recording that cannot cover the shot is refused with the reason', () => {
  assert.throws(() => replaceSource(edit, 'shot', recording(walk.src, 2)), refusal(/walk\.mp4 is 2\.00 s, but this shot uses 3\.00 s/));
  for (const duration of [0, -1, NaN, Infinity]) {
    const broken = recording(walk.src, duration);
    assert.throws(() => replaceSource(edit, 'shot', broken), refusal(/length of walk\.mp4 could not be read/));
    assert.throws(() => insertSource({edit, media: broken, range: {start: 1, end: 4, replace: shot}}), refusal(/could not be read/));
  }
});

test('another recording replaces at any In with timed masks on the same frames', () => {
  for (const start of [0, 0.1, 0.37, 1.1, 2.3, 5.5]) {
    const replaced = replacedShot(shot, start, walk);
    assert.deepEqual(masksByFrame(replaced), masksByFrame(shot), `In ${start}`);
    assert.deepEqual(replaced.blur?.[0], {...place, was: {[coffee.src]: {}}});
  }
});

test('swapping between recordings again and again does not drift the masks', () => {
  let clip = shot;
  for (let i = 0; i < 20; i++) clip = replacedShot(replacedShot(clip, 0.37, walk), 1);
  assert.deepEqual(masksByFrame(clip), masksByFrame(shot));
  assert.ok(Math.abs(clip.blur![1].from! - 2) < 0.00001);
  assert.ok(Math.abs(clip.blur![1].to! - 3.02) < 0.00001);
});

test('another range of the same recording keeps its private seconds masked', () => {
  const source = recording('raw/a.mp4', 8.5);
  const blur: Box[] = [{...place, from: 1, to: 2}];
  const clip: Clip = {id: 'shot', src: source.src, in: 0, out: 3, note: 'desk', blur};
  const replaced = replacedShot(clip, 1, source);
  assert.deepEqual(replaced.blur, blur);
  assert.deepEqual(hiddenFrames(replaced), hiddenFrames(clip));
  assert.equal(replaced.note, 'desk');
  assert.equal(clipFrames(replaced, edit.fps), 90);
});

test('no masked source frame shows from any In of the same recording', () => {
  for (const from of [1, 1.016, 1.0167]) { // on a frame, then rounding down and up to one
    const clip: Clip = {id: 'shot', src: coffee.src, in: from, out: from + 3, blur: [{...place, from: 2, to: 3}]};
    const hidden = hiddenFrames(clip);
    for (const start of [0, 0.37, 0.99, 1.01, 1.49, 2.3, 2.99, 5.4]) {
      const replaced = replacedShot(clip, start);
      const bare = shownFrames(replaced).filter(frame => !hiddenFrames(replaced).includes(frame));
      assert.deepEqual(bare.filter(frame => hidden.includes(frame)), [], `In ${from} to ${start}`);
      assert.equal(Math.round(replaced.in * edit.fps), Math.round(start * edit.fps));
      assert.equal(clipFrames(replaced, edit.fps), clipFrames(clip, edit.fps));
    }
    const slipped = slippedShot(clip, -1);
    assert.deepEqual(hidden.filter(frame => !hiddenFrames(slipped).includes(frame)), [], `slip from In ${from}`);
  }
});

test('replacing within one recording again and again leaves its masks as they were', () => {
  const blur: Box[] = [{...place, from: 2, to: 3.01}];
  let clip: Clip = {id: 'shot', src: coffee.src, in: 1, out: 4, blur};
  for (let i = 0; i < 40; i++) clip = replacedShot(clip, [0.37, 0.99, 1.01, 1.49, 1.77][i % 5]);
  assert.deepEqual(clip.blur, blur);
});

test('a mask on the first or last frame covers what the same recording brings in there', () => {
  const clip: Clip = {id: 'shot', src: coffee.src, in: 2, out: 5, blur: [{...place, from: 2, to: 3}, {...place, from: 4, to: 5}]};
  assert.ok(masksByFrame(replacedShot(clip, 1)).slice(0, 60).every(([first]) => first));
  assert.ok(masksByFrame(replacedShot(clip, 3)).slice(30).every(([, last]) => last));
});

test('a masked shot at the very end of its recording stays inside it', () => {
  const short = recording(coffee.src, 8.49);
  const replaced = replacedShot(shot, 5.49, short);
  assert.ok(replaced.out <= short.duration + 0.00001);
  assert.equal(clipFrames(replaced, edit.fps), clipFrames(shot, edit.fps));
});

test('a shot a hair too long for the chosen range is refused, never moved before the start', () => {
  const trimmed: Clip = {id: 'shot', src: walk.src, in: 0, out: 1.000016, blur: [{x: 0, y: 0, w: 0.5, h: 0.5, from: 0.1, to: 0.4}]};
  const range = {start: 0.000001, end: 1.000009, replace: trimmed};
  for (const src of [walk.src, coffee.src]) {
    assert.throws(() => insertSource({edit: cut(trimmed), media: recording(src, 1), range}), refusal(/leave room for the selected shot/), src);
  }
  assert.equal(replacedShot({...trimmed, out: 1.000005}, 0, recording(coffee.src, 1)).in, 0);
});

test('a masked shot may end exactly where its recording does', () => {
  for (const span of [1 / 3, 0.7, 1, 2.25, 8.4, 8.5]) {
    const clip: Clip = {id: 'shot', src: coffee.src, in: 0, out: span, blur: [{...place, from: 0.1, to: 0.4}]};
    for (const media of [coffee, walk]) {
      const replaced = replacedShot(clip, 8.5 - span, media);
      assert.ok(replaced.in >= 0 && replaced.out <= 8.5 + 0.00001, `${span} s of ${media.src}`);
      assert.equal(clipFrames(replaced, edit.fps), clipFrames(clip, edit.fps));
    }
  }
});

test('the first and last masked frames are the ones the composition masks', () => {
  const clips: Clip[] = [
    {id: 'shot', src: coffee.src, in: 1, out: 4},
    {id: 'shot', src: coffee.src, in: 0.37, out: 2.62, speed: 1.7},
    {id: 'shot', src: coffee.src, in: 2, out: 2.001},
  ];
  for (const clip of clips) {
    const lastFrame = clipFrames(clip, edit.fps) - 1;
    const onFrames = [0, 1, 20, lastFrame].map(frame => clip.in + (frame / edit.fps) * clipSpeed(clip));
    const edges = [undefined, NaN, -1, 0, ...onFrames, ...onFrames.map(time => time + 0.001), clip.out, 99];
    for (const from of edges) {
      for (const to of edges) { // also empty and backwards windows
        const box: Box = {...place, from, to};
        const frames = masksByFrame({...clip, blur: [box]}).flatMap(([on], frame) => on ? [frame] : []);
        const expected = frames.length ? [frames[0], frames[frames.length - 1]] : null;
        assert.deepEqual(blurredFrames(clip, edit.fps, box), expected, `${from} to ${to} from In ${clip.in}`);
      }
    }
  }
});

test('finding the masked frames does not list every frame of the shot', () => {
  const endless: Clip = {id: 'shot', src: coffee.src, in: 0, out: 200_000_000}; // more frames than an array can hold
  assert.deepEqual(blurredFrames(endless, 30, {...place, from: 50_000_000, to: 50_000_001}), [1_500_000_000, 1_500_000_029]);
});

test('a mask that would end before the recording starts is off there, and back on its footage after', () => {
  const blur: Box[] = [{...place, from: 0.2, to: 0.5}, {...place, from: 0.5, to: 2}];
  const masked: Clip = {...shot, blur};
  const swapped = replacedShot(masked, 0, walk);
  assert.deepEqual(masksByFrame(swapped), masksByFrame(masked));
  assert.deepEqual(swapped.blur?.map(({from, to}) => [from, to]), [[-0.8, -0.5], [0, 1]]);
  assert.deepEqual(timesAt(replacedShot(swapped, 1)), timesAt(masked));
});

const timesAt = (clip: Clip): (number | undefined)[][] => (clip.blur ?? []).map(({from, to}) => [from, to]);

test('a swap to another recording and back hides the same footage, whatever In each fits', () => {
  // The desk shows from 3 to 6 s. The other recording is so short that the shot comes back two seconds earlier.
  const desk: Clip = {id: 'shot', src: coffee.src, in: 5, out: 7, blur: [{...place, from: 3, to: 6}, {...place, from: 8}, place]};
  const short = recording(walk.src, 2);
  const away = replaceSource(cut(desk), 'shot', short);
  assert.equal(away.clips[1].in, 0);
  assert.deepEqual(masksByFrame(away.clips[1]), masksByFrame(desk));
  const back = replaceSource(away, 'shot', coffee).clips[1];
  assert.equal(back.in, 0);
  // On the shot's first frame then, so also on the footage that is there now.
  assert.deepEqual(timesAt(back), [[0, 6], [8, undefined], [undefined, undefined]]);
  assert.deepEqual(timesAt(replacedShot(away.clips[1], 5)), timesAt(desk));
  // Through a third recording, and split while away.
  const third = replacedShot(replacedShot(away.clips[1], 1, recording('raw/bus.mp4', 8.5)), 5);
  assert.deepEqual(timesAt(third), timesAt(desk));
  for (const half of splitClip(away, 'shot', 20, 'rest', () => 'text').clips.slice(1, 3)) {
    assert.ok(replacedShot(half, half.in).blur!.every((box, i) => (box.from ?? 0) <= (desk.blur![i].from ?? 0) && (box.to ?? 99) >= (desk.blur![i].to ?? 99)));
  }
});

test('blur times set on one recording stay with it, and a whole shot stays whole', () => {
  const away = replacedShot({...shot, blur: [{...place, from: 2, to: 3}, {...place, from: 2, to: 3}, place]}, 0.5, walk);
  // While away: other times and another place, then the whole shot, then times on what was whole.
  const {from: _from, to: _to, ...whole} = away.blur![1];
  const edited: Clip = {...away, blur: [{...away.blur![0], x: 0.4, from: 1.6, to: 1.8}, whole, {...away.blur![2], from: 1.6, to: 1.8}]};
  const back = replacedShot(edited, 1);
  assert.deepEqual(timesAt(back), [[2, 3], [undefined, undefined], [undefined, undefined]]);
  assert.equal(back.blur![0].x, 0.4);
  assert.deepEqual(timesAt(replacedShot(back, 0.5, walk)), [[1.6, 1.8], [undefined, undefined], [undefined, undefined]]);
  // Written by hand: what can't be read as times counts for nothing.
  const damaged = {...away, blur: [{...away.blur![0], was: {[coffee.src]: 'soon'}}, {...away.blur![0], was: 7}]} as unknown as Clip;
  for (const box of replacedShot(damaged, 1).blur!) assert.deepEqual([box.from, box.to], [2, 3]);
});

test('a shot whose length ends in half a frame keeps its frame count from every In', () => {
  const half: Clip = {id: 'half', src: coffee.src, in: 0, out: 2.25};
  const project = cut(half);
  for (let i = 0; i <= 600; i++) {
    const start = i / 100;
    const replaced = insertSource({edit: project, media: walk, range: {start, end: start + 2.25, replace: half}}).edit;
    assert.equal(totalFrames(replaced), totalFrames(project), `In ${start}`);
  }
});

test('a slip moves the picture one frame and keeps the length, speed, note and words', () => {
  for (const start of [1, 1.01, 1.05, 1.333, 2.15]) {
    for (const by of [-1, 1] as const) {
      const clip: Clip = {...shot, in: start, out: start + 3};
      const project = cut(clip);
      const slipped = slipSource(project, 'shot', coffee, by);
      const {in: from, out: to, blur: _blur, ...rest} = slipped.clips[1];
      const {in: _in, out: _out, blur: _old, ...before} = clip;
      assert.equal(Math.round(from * edit.fps), Math.round(start * edit.fps) + by);
      assert.ok(Math.abs(to - from - 3) < 0.00001);
      assert.deepEqual(rest, before);
      assert.equal(totalFrames(slipped), totalFrames(project));
      assert.equal(slipped.texts, project.texts);
    }
  }
});

test('timed masks stay on the footage they hide through a run of slips', () => {
  const blur: Box[] = [{...place, from: 2, to: 3.01}];
  let clip: Clip = {id: 'shot', src: coffee.src, in: 1, out: 4, blur};
  const hidden = Array.from({length: 31}, (_, i) => 60 + i); // source frames from 2 s to 3 s
  for (const by of [...Array<1>(20).fill(1), ...Array<-1>(40).fill(-1)]) {
    clip = slippedShot(clip, by);
    assert.deepEqual(hiddenFrames(clip), hidden, `In ${clip.in}`);
  }
  assert.deepEqual(clip.blur, blur);
});

test('a mask on the first or last frame covers the frame a slip brings in', () => {
  const clip: Clip = {id: 'shot', src: coffee.src, in: 1, out: 4, blur: [{...place, from: 1, to: 4}, {...place, from: 1, to: 2}, {...place, from: 3, to: 4}, place]};
  const earlier = masksByFrame(slippedShot(clip, -1));
  const later = masksByFrame(slippedShot(clip, 1));
  assert.deepEqual(earlier[0], [true, true, false, true]);
  assert.deepEqual(later.at(-1), [true, false, true, true]);
  for (const frames of [earlier, later]) assert.ok(frames.every(([whole]) => whole));
});

test('a slip stops at the ends of the recording and never applies to another one', () => {
  const exact = recording(coffee.src, 3);
  const whole: Clip = {...shot, in: 0, out: 3};
  assert.equal(slippedIn(whole, exact, edit.fps, -1), null);
  assert.equal(slippedIn(whole, exact, edit.fps, 1), null);
  assert.equal(slippedIn(shot, recording(coffee.src, NaN), edit.fps, 1), null);
  assert.equal(slippedIn({...shot, in: 1 / 30, out: 3 + 1 / 30}, coffee, edit.fps, -1), 0);
  const project = cut(whole);
  assert.equal(slipSource(project, 'shot', exact, 1), project);
  assert.equal(slipSource(edit, 'shot', walk, 1), edit);
  assert.equal(slipSource(edit, 'missing', coffee, 1), edit);
});

test('no slip either way without a readable length and a range inside it', () => {
  for (const by of [-1, 1] as const) {
    for (const duration of [0, -1, NaN, Infinity]) {
      const broken = recording(coffee.src, duration);
      assert.equal(slippedIn(shot, broken, edit.fps, by), null, `${duration} s`);
      assert.equal(slipSource(edit, 'shot', broken, by), edit);
    }
    for (const range of [{in: 6, out: 9}, {in: 3, out: 3}, {in: 4, out: 3}, {in: NaN, out: 3}]) {
      assert.equal(slippedIn({...shot, ...range}, coffee, edit.fps, by), null, `${range.in} to ${range.out}`);
    }
  }
});
