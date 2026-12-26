// node scripts/check-cut-playback.mjs [--stall]
// Plays a 15 s cut of a numbered recording in the preview and reads every picture Chrome's compositor puts out: none may
// come from outside its shot or be blank, and no shot's sound may stop before its cut. --stall also blocks the page for 90 ms at the
// end of every shot. It needs no Studio, build or footage. A busy Mac makes it miss pictures, which it reports.
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {clipSpans} from '../shared/texts.ts';
import {openCut, readBars} from './cut-page.mjs';
import {decodeMarker} from './desktopPlayback.ts';

const {values: {stall}} = parseArgs({options: {stall: {type: 'boolean'}}});
const FPS = 30;
const clips = Array.from({length: 10}, (_, i) => {
  const speed = [1, 1, 2, 1, 0.5][i % 5];
  const start = (i * 7 % 10) * 4;
  return {id: 'c' + i, in: start, out: start + 1.5 * speed, speed, ...(i % 5 === 3 ? {transition: {type: 'dissolve', dur: 0.4}} : {})};
});
const spans = clipSpans({clips, fps: FPS});
const inShot = (source) => spans.findIndex(({clip, len}) =>
  source >= clip.in * FPS && source <= Math.floor(clip.in * FPS + (len - 1) * clip.speed));

function watch(ends, block) {
  const blocked = new Set();
  const seen = new Set();
  window.played = {origin: performance.timeOrigin, start: performance.now(), stopped: [], frames: []};
  const tick = () => {
    const frame = player.getCurrentFrame();
    played.frames.push([performance.now(), frame]);
    for (const video of document.querySelectorAll('video')) {
      if (seen.has(video)) continue;
      const shot = seen.size;
      seen.add(video);
      video.addEventListener('pause', () => {
        if (player.isPlaying() && player.getCurrentFrame() < ends[shot] - 1) played.stopped.push({shot, frame: player.getCurrentFrame()});
      });
    }
    if (block && ends.includes(frame + 2) && !blocked.has(frame)) {
      blocked.add(frame);
      for (const end = performance.now() + block; performance.now() < end;);
    }
    if (!played.end) requestAnimationFrame(tick);
  };
  player.addEventListener('ended', () => {played.end = performance.now();});
  tick();
  player.play();
}

const page = await openCut(clips);
try {
  const shots = [];
  page.on('Page.screencastFrame', ({metadata, sessionId, data}) => {
    shots.push({at: metadata.timestamp * 1000, data: Buffer.from(data, 'base64')});
    void page.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  await page.send('Page.startScreencast', {format: 'jpeg', quality: 75, everyNthFrame: 1});
  await page.send('Runtime.evaluate', {expression: `(${watch})(${JSON.stringify(spans.map(({from, len}) => from + len))}, ${stall ? 90 : 0})`, userGesture: true});
  await page.waitFor('played.end', {timeout: 60000, interval: 300, what: 'the end of the cut'});
  await page.send('Page.stopScreencast');
  const {origin, start, end, stopped, frames} = await page.evaluate('played');
  const bars = readBars(shots.map(({data}) => data), 'mjpeg');
  // Chrome can hand its captures over out of order.
  const pictures = shots.map(({at}, i) => ({at: Math.round(at - origin - start), source: decodeMarker(bars[i])}))
    .filter(({at}) => at >= 0 && at <= end - start).sort((a, b) => a.at - b.at);
  const read = pictures.filter(({source}) => source !== null);
  // A dissolve shows two pictures at once, which can't be read. Nothing else may be unreadable.
  const dissolving = (at) => {
    const frame = frames.findLast(([time]) => time - start <= at)?.[1] ?? 0;
    return spans.some(({clip, from}) => clip.transition && frame >= from - 1 && frame <= from + 14);
  };
  const blank = pictures.filter(({at, source}) => source === null && !dissolving(at));
  const outside = read.filter(({source}) => inShot(source) < 0);
  const back = read.filter(({source}, i) => i && inShot(source) === inShot(read[i - 1].source) && source < read[i - 1].source);
  const inCut = read.filter(({source}) => inShot(source) >= 0);
  const longest = (list) => list.reduce((most, {at}, i) => (i && at - list[i - 1].at > most.ms ? {ms: at - list[i - 1].at, at} : most), {ms: 0, at: 0});
  console.log(JSON.stringify({cuts: clips.length, stall: !!stall, pictures: pictures.length, read: read.length,
    seen: new Set(inCut.map(({source}) => source)).size,
    longestGap: longest(pictures), longestHold: longest(inCut.filter(({source}, i) => source !== inCut[i - 1]?.source)),
    outside, blank, back, stopped}));
  assert.ok(read.length > 200, `Chrome handed over only ${read.length} pictures: run it again when the Mac is less busy`);
  assert.deepEqual(outside, [], 'pictures from outside the cut were on screen');
  assert.deepEqual(blank, [], 'the picture was blank');
  assert.deepEqual(stopped, [], 'the sound of a shot stopped before its cut');
  assert.deepEqual(page.errors, []);
  console.log('ok    every picture came from its shot');
} finally {
  await page.close();
}
