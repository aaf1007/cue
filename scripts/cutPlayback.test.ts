// A video in the preview runs on its own clock, and can pass its shot's Out before the next shot is drawn. These move
// that clock by hand, so no timing or load decides them. check-cut-playback.mjs plays cuts for real.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {after, before, test} from 'node:test';
import type {Clip} from '../shared/types.ts';

const require = createRequire(import.meta.url);
const {CHROME} = require('./cdp.mjs');
const {openCut} = require('./cut-page.mjs');
const skip = !existsSync(CHROME) && 'Set STUDIO_CHROME to run the preview fixture';

type Shot = {name: string; clip: Omit<Clip, 'id' | 'src'>; from: number; len: number; last: number; past: number};
// last: the recording's frame on the shot's last frame, the one an export ends it on. past: the first one after its Out.
const shots: Shot[] = [
  {name: 'at normal speed', clip: {in: 0, out: 1}, from: 0, len: 30, last: 29, past: 30},
  {name: 'at double speed', clip: {in: 3, out: 5, speed: 2}, from: 30, len: 30, last: 148, past: 150},
  {name: 'at half speed', clip: {in: 6, out: 6.5, speed: 0.5}, from: 60, len: 30, last: 194, past: 195},
  {name: 'zoomed', clip: {in: 8, out: 9, zoom: {scale: 1.0001, x: 0.5, y: 0.5}}, from: 90, len: 30, last: 269, past: 270},
  {name: 'with its person cut out', clip: {in: 10, out: 11, backdrop: {type: 'grey'}}, from: 120, len: 30, last: 329, past: 330},
  {name: 'before a transition', clip: {in: 12, out: 13}, from: 150, len: 30, last: 389, past: 390},
  {name: 'after a transition', clip: {in: 14, out: 15, transition: {type: 'dissolve', dur: 0.4}}, from: 180, len: 30, last: 449, past: 450},
];
// Its bars are under a blur box. They change the most from frame 511 to 512, so a blurred one is told from the other.
const masked = {from: 210, len: 30, last: 511, past: 512};
const maskedClip: Omit<Clip, 'id' | 'src'> = {in: 482 / 30, out: 512 / 30, blur: [{x: 0, y: 0.35, w: 1, h: 0.3}]};
const [plain, , , , person] = shots;

let cut: Awaited<ReturnType<typeof openCut>>;
before(async () => {
  if (!skip) cut = await openCut([...shots.map(({clip}) => clip), maskedClip].map((clip, i) => ({id: 'c' + i, ...clip})));
});
after(() => cut?.close());

// Every video of the shot at `from`, sent to a moment of the recording, and the picture then on screen.
const settle = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))))';
const seek = async (frame: number): Promise<void> => {
  await cut.evaluate(`player.seekTo(${frame}); ${settle}`);
  await cut.waitFor('[...document.querySelectorAll("video")].every(video => !video.seeking && video.readyState >= 2)');
  await cut.evaluate(settle);
};
const overrun = async (source: number): Promise<void> => {
  await cut.evaluate(`Promise.all([...document.querySelectorAll('video')]
    .filter(video => video.checkVisibility({checkOpacity: true}) || video.style.visibility === 'hidden')
    .map(video => new Promise(done => {
      video.addEventListener('seeked', done, {once: true});
      video.currentTime = ${(source + 0.5) / 30};
    }))).then(() => ${settle})`);
};

for (const {name, from, len, last, past} of shots) {
  test(`a shot ${name} holds its last picture when its video runs past its Out`, {skip}, async () => {
    await cut.evaluate('show(false)');
    await seek(from + len - 1);
    assert.equal(await cut.picture(), last, 'the shot ends on the picture the export ends it on');
    await overrun(past);
    assert.equal(await cut.picture(), last, 'and stays there');
    await overrun(past + 2);
    assert.equal(await cut.picture(), last);
    assert.deepEqual(cut.errors, []);
  });
}

const apart = (one: Uint8Array, other: Uint8Array): number => Math.max(...one.map((level, i) => Math.abs(level - other[i])));

test('a blur box stays on the held picture', {skip}, async () => {
  const {from, len, past} = masked;
  await cut.evaluate('show(false)');
  await seek(from + len - 1);
  const held = Uint8Array.from(await cut.bars());
  assert.equal(await cut.picture(), null, 'the bars are hidden');
  assert.ok(Math.max(...held) > 60, 'by a blur, not by black');
  await overrun(past);
  assert.equal(await cut.picture(), null);
  assert.ok(apart(held, await cut.bars()) < 8, 'the box shows the same blurred picture');
});

const hidden = '[...document.querySelectorAll("video")].filter(video => video.style.visibility === "hidden").length';
const copied = `[...document.querySelectorAll('canvas')].filter(canvas =>
  canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean)).length`;

for (const [name, shot] of Object.entries({plain, person, masked})) {
  test(`a ${name} shot shows its videos again after a step back or a pause`, {skip}, async () => {
    const {from, len, last, past} = shot;
    const readable = shot !== masked;
    await cut.evaluate('show(false)');
    await seek(from + len - 1);
    await overrun(past);
    assert.ok(await cut.evaluate(copied) > 0);
    await seek(from + len - 7);
    assert.deepEqual([await cut.evaluate(hidden), await cut.evaluate(copied)], [0, 0], 'after a step back');
    if (readable) assert.equal(await cut.picture(), last - 6);
    await seek(from + len - 1);
    await overrun(past);
    await cut.evaluate('show(true)'); // the editor pauses, and sends each video to its exact frame
    await seek(from + len - 1);
    assert.deepEqual([await cut.evaluate(hidden), await cut.evaluate(copied)], [0, 0], 'after a pause');
    if (readable) assert.equal(await cut.picture(), last);
  });
}

test('the next shot starts on its own first picture', {skip}, async () => {
  await cut.evaluate('show(false)');
  await seek(plain.len - 1);
  await overrun(plain.past);
  await seek(plain.len);
  assert.equal(await cut.picture(), 90);
});

test('seeking preserves the warmed shot and holds outgoing frames through the transition', {skip}, async () => {
  await cut.evaluate('show(true)');
  await seek(0);
  assert.equal(await cut.evaluate('document.querySelectorAll("video").length'), 2);
  await cut.evaluate('window.warmed = document.querySelectorAll("video")[1]; void 0');
  await seek(30);
  assert.ok(await cut.evaluate('warmed.isConnected && warmed.checkVisibility({checkOpacity:true})'));
  await seek(170);
  await cut.evaluate('window.outgoing = document.querySelector("video"); void 0');
  // Shot 6 ends at 180. Its 12-frame dissolve and two extra held frames finish at 194.
  for (const frame of [180, 191, 193]) {
    await seek(frame);
    assert.ok(await cut.evaluate('outgoing.isConnected'), 'outgoing shot on frame ' + frame);
  }
  await seek(194);
  assert.equal(await cut.evaluate('outgoing.isConnected'), false);
  await seek(0);
  assert.equal(await cut.picture(), 0);
});

test('a decoded frame lost during a seek does not break the next picture', {skip}, async () => {
  await cut.evaluate('show(false)');
  await seek(plain.len - 3);
  await cut.evaluate(`
    window.dropped = 0;
    const Frame = window.VideoFrame;
    window.VideoFrame = function (...args) {
      window.VideoFrame = Frame;
      window.dropped++;
      throw new DOMException('Picture no longer available', 'InvalidStateError');
    };
    true
  `);
  await seek(plain.len - 2);
  await seek(plain.len - 1);
  await overrun(plain.past);
  assert.equal(await cut.evaluate('window.dropped'), 1);
  assert.equal(await cut.picture(), plain.last);
  assert.deepEqual(cut.errors, []);
});
