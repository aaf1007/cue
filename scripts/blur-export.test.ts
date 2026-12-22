// The question before an export with a blur box that hides nothing. Run: node --test scripts/blur-export.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceAt} from '../shared/blur.ts';
import {splitClip} from '../shared/texts.ts';
import {clipFrames, emptyEdit, type Box, type Clip, type EditDoc} from '../shared/types.ts';
import {maskExportQuestion} from '../src/blurExport.ts';

const FPS = 30;
const area: Box = {x: 0.1, y: 0.2, w: 0.3, h: 0.4};
const shot: Clip = {id: 'shot', src: 'raw/desk.mp4', in: 0.5, out: 2.5, speed: 1.25}; // 48 frames, 1/24 s of source apart

const cut = (...clips: Clip[]): EditDoc => ({...emptyEdit(), fps: FPS, clips});
const masked = (...boxes: unknown[]): Clip => ({...shot, blur: boxes as Box[]});

function silent(box: unknown): void {
  assert.equal(maskExportQuestion(cut(masked(box))), null, JSON.stringify(box));
}
function reported(box: unknown, reason: RegExp): void {
  assert.match(maskExportQuestion(cut(masked(box))) ?? '', reason, JSON.stringify(box));
}

test('a saved mask that ends before it starts is explained, and the question says what continuing means', () => {
  assert.equal(clipFrames(shot, FPS), 48);
  const question = maskExportQuestion(cut(masked({...area, from: 2.2, to: 2}))) ?? '';
  assert.match(question, /Shot 1 \(desk\.mp4\), box 1 covers no frame: its end \(2 s\) is not after its start \(2\.2 s\)\./);
  assert.match(question, /Properties → Blur boxes/);
  assert.match(question, /Export anyway, without this protection\?$/);
});

test('only the broken box is named, by its place in the cut and its recording', () => {
  const walk: Clip = {...masked(area, {...area, from: 1, to: 1}), id: 'walk', src: 'raw/day 1/walk.mp4'};
  const question = maskExportQuestion(cut(masked(area), walk)) ?? '';
  assert.deepEqual(question.match(/^Shot .*?box \d+/gm), ['Shot 2 (walk.mp4), box 2']);
});

test('masks that blur at least one frame never ask', () => {
  const frame = (offset: number): number => sourceAt(shot, FPS, offset);
  const effective: Partial<Record<keyof Box, unknown>>[] = [
    {}, {from: undefined, to: undefined}, {from: null, to: null}, {from: 0.5, to: 2.5}, {from: 0, to: 9},
    {from: 2}, {to: 1}, {from: 0, to: 0.51}, {from: 2.4, to: 9}, {from: frame(10), to: frame(11)}, {from: frame(47), to: 2.5},
    {x: -0.2}, {y: 0.95}, {x: 0, y: 0, w: 1, h: 1}, {from: '1', to: '2'},
  ];
  for (const change of effective) silent({...area, ...change});
  assert.equal(maskExportQuestion(cut()), null);
  assert.equal(maskExportQuestion(cut(shot, masked())), null);
});

test('masks trimmed out of the shot never ask, whatever their area', () => {
  for (const times of [{from: 3, to: 4}, {from: 2.5}, {from: 2.5, to: 3}, {from: 2.47, to: 3}, {to: 0.5}, {from: 0, to: 0.2}]) {
    silent({...area, ...times});
    silent({...area, ...times, w: 0});
  }
});

test('splitting a masked shot at any frame never asks about the half without the mask', () => {
  // Neither time is a frame's own, so a cut can fall between a time and the frame next to it.
  for (const times of [{from: 1.35, to: 2.1}, {from: 1.35}, {to: 1.35}]) {
    const whole = cut(masked({...area, ...times}));
    for (let offset = 1; offset < clipFrames(shot, FPS); offset++) {
      const halves = splitClip(whole, 'shot', offset, 'second', (text) => `${text.id}-2`);
      assert.equal(halves.clips.length, 2);
      assert.equal(maskExportQuestion(halves), null, `${JSON.stringify(times)} split at ${offset}`);
    }
  }
});

test('times on the shot with no frame between them, and areas under a pixel, are reported', () => {
  reported({...area, from: 1, to: 1}, /covers no frame: its end/);
  reported({...area, from: 4, to: 3}, /covers no frame: its end/); // never valid, so not a trimmed one
  reported({...area, from: 0.64, to: 0.66}, /no video frame falls between/); // inside a source frame this speed skips
  reported({...area, from: 2.47, to: 2.5}, /no video frame falls between/); // after the last frame, before `out`
  for (const change of [{w: 0}, {h: 0.0001}, {w: -0.2}, {x: 1}, {y: -0.4}]) reported({...area, ...change}, /unusable area: .*(nothing|outside the picture)\./);
});

test('damaged boxes are reported without throwing', () => {
  for (const box of [null, 5, 'box', true]) reported(box, /box 1 is not a valid box/);
  for (const box of [{}, [], {...area, x: 'left'}, {...area, x: null}]) reported(box, /x must be a number/);
  for (const time of ['soon', NaN, {}, {valueOf: 1, toString: 1}]) {
    reported({...area, from: time}, /times must be numbers/);
    reported({...area, to: time}, /times must be numbers/);
  }
  for (const blur of [{}, 'all', 1]) assert.match(maskExportQuestion(cut({...shot, blur: blur as unknown as Box[]})) ?? '', /box 1 is not a valid box/);
  assert.equal(maskExportQuestion(cut({...shot, blur: null as unknown as Box[]})), null);
});

test('a frame saved as an image asks only about its own shot', () => {
  const broken: Box = {...area, from: 2, to: 1};
  const edit = cut(masked(area), {...masked(broken), id: 'walk'});
  assert.equal(maskExportQuestion(edit, 0), null);
  assert.equal(maskExportQuestion(edit, 47), null);
  assert.match(maskExportQuestion(edit, 48) ?? '', /may show in this image:[^]*Shot 2 \(desk\.mp4\), box 1/);
  assert.match(maskExportQuestion(edit) ?? '', /may show in this MP4:/);
  assert.equal(maskExportQuestion(cut(), 0), null);
});

test('three issues are named and the rest counted', () => {
  const broken: Box = {...area, from: 2, to: 1};
  const named = (question: string | null): number => question?.match(/^Shot /gm)?.length ?? 0;
  const three = maskExportQuestion(cut(masked(broken, broken), masked(broken)));
  assert.equal(named(three), 3);
  assert.doesNotMatch(three ?? '', /more\./);
  const five = maskExportQuestion(cut(masked(broken, broken), masked(broken, {...area, from: 3, to: 4}, broken, broken)));
  assert.equal(named(five), 3);
  assert.match(five ?? '', /^…and 2 more\.$/m);
});

test('a shot that shows footage another shot blurs is named, with the seconds and the shot that blurs it', () => {
  const at = (id: string, from: number, to: number, more: Partial<Clip> = {}): Clip => ({id, src: 'raw/desk.mp4', in: from, out: to, ...more});
  const badge = at('badge', 0, 3, {blur: [{...area, from: 1, to: 2}]});
  const asks = (...clips: Clip[]): string | null => maskExportQuestion(cut(badge, ...clips));
  assert.match(asks(at('again', 1.5, 4)) ?? '', /Shot 2 \(desk\.mp4\) shows 1\.5–2 s of its recording with no blur box, and shot 1 blurs it there\./);
  assert.match(asks(at('fast', 0.5, 2.5, {speed: 3})) ?? '', /Shot 2 .* shows 1–1\.93 s/); // by the frames it draws
  for (const clear of [
    at('before', 0, 1), at('after', 2, 3), at('covered', 1.2, 1.8, {blur: [area]}), at('timed', 0.5, 2.5, {blur: [{...area, x: 0.6, from: 1, to: 2}]}),
    at('other', 1, 2, {src: 'raw/walk.mp4'}), at('endless', 0, Infinity),
  ]) assert.equal(asks(clear), null, clear.id);
  // A box with no times covers what its own shot shows, no more; one that covers nothing protects nothing.
  const whole = at('whole', 1, 2, {blur: [area]});
  assert.equal(maskExportQuestion(cut(whole, at('next', 2, 3))), null);
  assert.match(maskExportQuestion(cut(whole, at('next', 1.9, 3))) ?? '', /shows 1\.9–2 s/);
  assert.match(maskExportQuestion(cut(whole, at('thin', 1, 2, {blur: [{...area, w: 0}]}))) ?? '', /unusable area[^]*Shot 2 \(desk\.mp4\) shows 1–2 s/);
  // As an image, only the frame saved matters: the second shot is bare from its frame 0 to 14.
  const edit = cut(badge, at('again', 1.5, 4));
  assert.deepEqual([45, 90, 104, 105].map((frame) => maskExportQuestion(edit, frame) !== null), [false, true, true, false]);
});

test('a zoom that crops the blurred part out of the picture is no question, one that keeps some of it is', () => {
  const monitor: Box = {x: 0, y: 0.18, w: 1, h: 0.345};
  const whole: Clip = {id: 'whole', src: 'raw/desk.mp4', in: 0, out: 3, blur: [monitor]};
  const close = (scale: number, y: number): Clip => ({id: 'close', src: 'raw/desk.mp4', in: 1, out: 2, zoom: {scale, x: 0.5, y}});
  assert.equal(maskExportQuestion(cut(whole, close(2.15, 1))), null); // shows the picture from 53.5% down
  assert.match(maskExportQuestion(cut(whole, close(1.8, 1))) ?? '', /Shot 2 .* shows 1–2 s/); // from 44% down
  assert.match(maskExportQuestion(cut(whole, close(2.15, 0))) ?? '', /Shot 2/);
  // Blurred in the close shot: the same monitor is somewhere else in the full one.
  const zoomed: Clip = {...close(2, 0), blur: [{x: 0, y: 0.8, w: 1, h: 0.2}]}; // 40% to 50% of the recording's height
  assert.match(maskExportQuestion(cut(zoomed, {...whole, blur: undefined})) ?? '', /Shot 2 .* shows 1–2 s/);
  assert.equal(maskExportQuestion(cut(zoomed, close(2, 1))), null); // from 50% down
});
