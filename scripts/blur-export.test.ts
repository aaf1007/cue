// The question before an export with a blur box that hides nothing. Run: node --test scripts/blur-export.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {splitClip} from '../shared/texts.ts';
import {clipFrames, emptyEdit, type Box, type Clip, type EditDoc} from '../shared/types.ts';
import {maskExportQuestion, sharedFootage} from '../src/blurExport.ts';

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
  assert.match(question, /select the shot and check its Blur boxes/);
  assert.match(question, /Export anyway, without this protection\?$/);
});

test('only the broken box is named, by its place in the cut and its recording', () => {
  const walk: Clip = {...masked(area, {...area, from: 1, to: 1}), id: 'walk', src: 'raw/day 1/walk.mp4'};
  const question = maskExportQuestion(cut(masked(area), walk)) ?? '';
  assert.deepEqual(question.match(/^Shot .*?box \d+/gm), ['Shot 2 (walk.mp4), box 2']);
});

test('masks that blur at least one frame never ask', () => {
  const frame = (offset: number): number => (15 + offset * 1.25) / FPS;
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
  for (const times of [{from: 3, to: 4}, {from: 2.5}, {from: 2.5, to: 3}, {to: 0.5}, {from: 0, to: 0.2}]) {
    silent({...area, ...times});
    silent({...area, ...times, w: 0});
  }
  // From after the last frame drawn, although that is before `out`.
  assert.equal(maskExportQuestion(cut({...shot, out: 2.51, speed: 1, blur: [{...area, from: 2.502, to: 3, w: 0}]})), null);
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
  // After the last frame drawn, before `out`.
  const long: Clip = {...shot, out: 2.51, speed: 1, blur: [{...area, from: 2.502, to: 2.508}]};
  assert.match(maskExportQuestion(cut(long)) ?? '', /no video frame falls between/);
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
  assert.match(maskExportQuestion(edit) ?? '', /may show in this video:/);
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
  assert.match(asks(at('again', 1.5, 4)) ?? '', /Shot 2 \(desk\.mp4\) shows 1\.5–2 s of its recording without the blur that shot 1 has there\./);
  assert.match(asks(at('fast', 0.5, 2.5, {speed: 3})) ?? '', /Shot 2 .* shows 1–1\.93 s/); // by the frames it draws
  for (const clear of [
    at('before', 0, 1), at('after', 2, 3), at('covered', 1.2, 1.8, {blur: [area]}), at('timed', 0.5, 2.5, {blur: [{...area, x: 0.12, from: 1, to: 2}]}),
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

test('a zoom around a point off the diagonal carries a box to the right place', () => {
  const whole: Clip = {id: 'whole', src: 'raw/desk.mp4', in: 0, out: 3, blur: [{x: 0.1, y: 0.7, w: 0.2, h: 0.2}]};
  const close = (own: Partial<Box>): Clip => ({id: 'close', src: 'raw/desk.mp4', in: 1, out: 2, zoom: {scale: 2, x: 0.2, y: 0.8}, blur: [{...area, w: 0.4, h: 0.4, ...own}]});
  assert.equal(maskExportQuestion(cut(whole, close({x: 0, y: 0.6}))), null); // twice as big, around the zoom's own point
  assert.match(maskExportQuestion(cut(whole, close({x: 0.6, y: 0}))) ?? '', /Shot 2 .* shows 1–2 s/);
});

test('footage blurred in one shot is asked about by what its box says, and only that', () => {
  const at = (id: string, from: number, to: number, more: Partial<Clip> = {}): Clip => ({id, src: 'raw/desk.mp4', in: from, out: to, ...more});
  const timed: Box = {...area, from: 1, to: 2};
  // Trimmed or split before the end of its box: the rest of those seconds are still private.
  assert.match(maskExportQuestion(cut(at('badge', 0, 1.2, {blur: [timed]}), at('rest', 1.2, 3))) ?? '', /Shot 2 .* shows 1\.2–2 s/);
  assert.match(maskExportQuestion(cut(at('badge', 0, 0.8, {blur: [timed]}), at('rest', 0.8, 3))) ?? '', /Shot 2 .* shows 1–2 s/);
  // A small box somewhere else is no protection for this one.
  assert.match(maskExportQuestion(cut(at('badge', 0, 3, {blur: [timed]}), at('corner', 0, 3, {blur: [{x: 0.9, y: 0.9, w: 0.1, h: 0.1}]}))) ?? '', /Shot 2 .* shows 1–2 s/);
  // Nor is a sliver on the middle of it, or a box over less than half of it, there or not. Several can add up.
  const over = (...blur: Partial<Box>[]): string | null =>
    maskExportQuestion(cut(at('badge', 0, 3, {blur: [timed]}), at('mine', 0, 3, {blur: blur.map((box) => ({...timed, ...box}))})));
  for (const bare of [[{x: 0.249, w: 0.002}], [{x: 0.249, y: 0.399, w: 0.002, h: 0.002}], [{w: 0.14}], [{h: 0.19}], [{w: 0.16, h: 0.3}], [{w: 0.1}, {w: 0.12}]]) {
    assert.match(over(...bare) ?? '', /Shot 2 .* shows 1–2 s/, JSON.stringify(bare));
  }
  for (const enough of [[{}], [{w: 0.16}], [{w: 0.1495}, {x: 0.2505, w: 0.1495}], [{h: 0.2}, {y: 0.4, h: 0.2}]]) {
    assert.equal(over(...enough), null, JSON.stringify(enough));
  }
  // Two boxes far apart are two stretches, not one.
  const two = at('two', 0, 9, {blur: [{...area, from: 1, to: 1.2}, {...area, from: 8, to: 8.2}]});
  assert.match(maskExportQuestion(cut(two, at('long', 0, 9))) ?? '', /shows 1–1\.2 s and 8–8\.2 s of its recording without the blur that shot 1 has there\./);
  // Sped up past everything its box covers: nothing to hide, nothing to ask.
  assert.equal(maskExportQuestion(cut(at('sped', 0, 3, {speed: 3, blur: [{...area, from: 31 / 30, to: 32 / 30}]}))), null);
  // At another speed, an instant between the box's last frame and the next can show either: 46 + 11 × 1.25 is 59.75.
  const between = cut(at('badge', 0, 3, {blur: [timed]}), at('quick', 46 / 30, 3, {speed: 1.25}));
  assert.deepEqual([90 + 11, 90 + 12].map((frame) => maskExportQuestion(between, frame) !== null), [true, false]);
  // The same file, spelled another way by hand.
  for (const [one, other] of [['raw/Desk.MP4', 'raw/desk.mp4'], ['raw/caf\u00e9.mp4', 'raw/cafe\u0301.mp4']]) {
    assert.match(maskExportQuestion(cut(at('badge', 0, 3, {src: one, blur: [timed]}), at('bare', 0, 3, {src: other}))) ?? '', /Shot 2 .* shows 1–2 s/, other);
  }
});

// Recordings by when their frames start. The phone's: 29.97 fps in 1/600 s; the uneven one's gaps are 19, 20 or 21 of those.
const steady = (rate: number): number[] => Array.from({length: Math.round(rate * 9)}, (_, n) => n / rate);
const phone = Array.from({length: 270}, (_, n) => Math.round(n * 20.02) / 600);
const uneven = Array.from({length: 270}, (_, n) => (n * 20 + (n % 5 === 3 ? 1 : 0) + Math.floor(n / 31)) / 600);

test('after a slowed shot, footage right behind its last picture is a question only when that picture shows again', () => {
  const slow: Clip = {id: 'slow', src: 'raw/desk.mp4', in: 1, out: 2, speed: 0.5, blur: [area]};
  const {clips} = splitClip(cut(slow), 'slow', 30, 'rest', () => 'text');
  const edit = cut(clips[0], {...clips[1], blur: undefined}); // the first half ends on 1.4833 s, the second starts on 1.5 s
  assert.deepEqual(sharedFootage(edit), ['raw/desk.mp4']);
  const asks = (starts?: number[]): boolean => maskExportQuestion(edit, undefined, starts && new Map([['raw/desk.mp4', starts]])) !== null;
  assert.deepEqual([undefined, steady(30), steady(60), steady(30000 / 1001), phone].map(asks), [true, false, false, true, true]);
  assert.deepEqual(sharedFootage(cut(slow, {...slow, id: 'walk', src: 'raw/walk.mp4'})), []);
});

test('a picture that stays on past the marked frames is a question there too', () => {
  const asks = (starts: number[] | undefined, ...clips: Clip[]): boolean =>
    maskExportQuestion(cut(...clips), undefined, starts && new Map([['raw/desk.mp4', starts]])) !== null;
  const at = (id: string, from: number, to: number, more: Partial<Clip> = {}): Clip => ({id, src: 'raw/desk.mp4', in: from / FPS, out: to / FPS, ...more});
  const marked = (from: number, to: number): Partial<Clip> => ({blur: [{...area, from: from / FPS, to: to / FPS}]});
  const next = [at('hidden', 28, 31, marked(28, 31)), at('bare', 31, 34)];
  assert.deepEqual([steady(24), steady(25), steady(30), steady(60)].map((starts) => asks(starts, ...next)), [true, true, false, false]);
  const quick = [at('hidden', 30, 60, marked(46, 50)), at('bare', 38, 38 + 1.25 * 7, {speed: 1.25})]; // up to 45.5: picture 45, also on frame 46
  assert.deepEqual([steady(30000 / 1001), steady(30)].map((starts) => asks(starts, ...quick)), [true, false]);
});

test('with the frame times, it is a question exactly when another shot shows a picture or a moment a box hides', () => {
  let seed = 7;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const instants = (clip: Clip): number[] => Array.from({length: clipFrames(clip, FPS)}, (_, offset) => Math.round(clip.in * FPS) + offset * (clip.speed ?? 1));
  const answers = [0, 0];
  for (let i = 0; i < 3000; i++) {
    const starts = [steady(30), steady(60), steady(30000 / 1001), phone, uneven, steady(24)][i % 6];
    const picture = (frame: number): number => starts.filter((start) => start <= frame / FPS + 1e-6).length - 1;
    const make = (id: string, from: number): Clip => {
      const speed = [0.25, 0.5, 0.7, 1, 1.25, 2][Math.floor(random() * 6)];
      return {id, src: 'raw/desk.mp4', in: from, out: from + speed * (0.2 + random() * 0.5), speed};
    };
    const hidden = make('hidden', 2 + random());
    const from = random() < 0.5 ? undefined : hidden.in + random() * 0.2;
    const to = random() < 0.5 ? undefined : (from ?? hidden.in) + 0.04 + random() * 0.3;
    hidden.blur = [{...area, from, to}];
    const bare = make('bare', random() < 0.6 ? (to ?? hidden.out) - 0.1 + random() * 0.15 : 1.5 + random() * 2);
    // What the box hides, as instants in frames: the whole ones its times touch, and the shot's own on a side without.
    const shown = instants(hidden);
    const touched = (frame: number): boolean => (from === undefined ? frame >= shown[0] : frame + 1 > from * FPS + 1e-4)
      && (to === undefined ? frame <= shown[shown.length - 1] : frame < to * FPS - 1e-4);
    const under = [...Array.from({length: 270}, (_, frame) => frame), ...(to === undefined ? shown.slice(-1) : [])].filter(touched);
    if (!under.length) continue;
    const range = [picture(under[0]), picture(under[under.length - 1])];
    const shows = instants(bare).some((frame) => (picture(frame) >= range[0] && picture(frame) <= range[1])
      || (to !== undefined && touched(Math.floor(frame + 1e-6))));
    const asked = maskExportQuestion(cut(hidden, bare), undefined, new Map([['raw/desk.mp4', starts]]))?.includes('Shot 2') ?? false;
    assert.equal(asked, shows, JSON.stringify({hidden, bare, rate: i % 6}));
    answers[Number(asked)]++;
  }
  assert.ok(answers.every((count) => count > 400), String(answers));
});
