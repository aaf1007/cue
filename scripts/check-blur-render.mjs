// Export a trimmed, 2x clip with a timed blur box over a high-detail checkerboard. Decode the MP4 and
// check the box is soft only while it is on, and the area outside it stays sharp throughout.
// Then export shots of recordings that carry their frame number, each beside trimmed, split and sped versions of
// itself, and check that no source frame hidden in the shot shows in any of them, and that the paused editor shows the
// same source frame as the export.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-blur-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {boxOn, firstFrame} from '../shared/blur.ts';
import {clipSpans, splitClip} from '../shared/texts.ts';
import {emptyEdit} from '../shared/types.ts';
import {markBlurTime} from '../src/blurTiming.ts';
import {launch} from './cdp.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const base = 'http://' + HOST + ':' + PORT;
const project = 'zz-blur-' + randomUUID().slice(0, 8);
const folder = path.join(VIDEOS, project);
const api = base + '/api/project/' + project;
const file = path.join(folder, 'raw', 'checker.mp4');
const timeout = AbortSignal.timeout(300000);
const WIDTH = 1080;
const HEIGHT = 1920;
// Source 0.5 s to 4.5 s at 2x: 60 output frames. The box is on for source 1.5 s to 2.5 s, output frames 15 to 29.
// The box also touches the top and bottom edges, so the frame-edge bands below must be blurred too.
const BOX = {x: 0.25, y: 0, w: 0.5, h: 1, from: 1.5, to: 2.5};
const doc = {
  ...emptyEdit(),
  notes: project,
  texts: [],
  clips: [{id: 'blurred', src: 'raw/checker.mp4', in: 0.5, out: 4.5, speed: 2, blur: [BOX]}],
};

async function render() {
  const started = await fetch(api + '/render', {method: 'POST', signal: timeout}).then(r => r.json());
  assert.equal(started.started, true);
  for (;;) {
    const status = await fetch(api + '/render', {signal: timeout}).then(r => r.json());
    if (status?.stage === 'done') return status.out;
    if (status?.stage === 'error') throw new Error('Render failed: ' + status.error);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

// Mean absolute horizontal luma step inside a rectangle of one gray frame. A 32 px checker gives a large
// step at every cell edge; a 28 px blur flattens those edges.
function detail(gray, frame, rect) {
  const frameBytes = WIDTH * HEIGHT;
  let sum = 0;
  let count = 0;
  for (let y = rect.y0; y < rect.y1; y++) {
    const row = frame * frameBytes + y * WIDTH;
    for (let x = rect.x0; x < rect.x1 - 1; x++) {
      sum += Math.abs(gray[row + x + 1] - gray[row + x]);
      count++;
    }
  }
  return sum / count;
}

const inside = {x0: Math.round(WIDTH * 0.36), x1: Math.round(WIDTH * 0.64), y0: Math.round(HEIGHT * 0.36), y1: Math.round(HEIGHT * 0.64)};
const outside = {x0: 0, x1: Math.round(WIDTH * 0.2), y0: 0, y1: HEIGHT};
// The first and last four rows, on the same centered x interval as inside, where a blur can lose its edge.
const edges = {
  top: {x0: inside.x0, x1: inside.x1, y0: 0, y1: 4},
  bottom: {x0: inside.x0, x1: inside.x1, y0: HEIGHT - 4, y1: HEIGHT},
};

// 10 bars across the top spell the frame number; the rest is the checkerboard, blurred from 40% down.
const BITS = 10;
// phone: 29.97 fps with times in 1/600 s, as an iPhone writes them, so a frame can start up to 0.8 ms early or late.
const RATES = {30: '30', 60: '60', 120: '120', 2997: '30000/1001', phone: '30000/1001'};
const startOf = {30: (n) => n / 30, 60: (n) => n / 60, 120: (n) => n / 120, 2997: (n) => n * 1001 / 30000, phone: (n) => Math.round(n * 20.02) / 600};
const frameAt = (rate, seconds) => {
  let number = 0;
  while (startOf[rate](number + 1) <= seconds + 1e-6) number++;
  return number;
};
const [FIRST, LAST] = [8, 15]; // the frames of each shot marked to be blurred
const mark = (clip, edge, frame, box) => {
  const result = markBlurTime(clip, 30, box, edge, frame);
  assert.ok(result.box, result.problem);
  return result.box;
};
function numberedShots() {
  const clips = [];
  const shots = [];
  const add = (shot, name, clip) => {
    const id = `${shot.id}-${name}`;
    clips.push({...clip, id});
    shots.push({id, of: shot.id});
  };
  for (const [rate, start, speed] of [['30', 1.35, 1], ['60', 1.349, 1.25], ['2997', 2.0167, 1], ['30', 0.7833, 0.8], ['2997', 1.1, 1.25], ['phone', 0.1, 1], ['120', 1, 0.25]]) {
    const bare = {id: `s${clips.length}`, src: `raw/numbered-${rate}.mp4`, in: start, out: start + speed * 0.8, speed};
    const box = mark(bare, 'to', LAST, mark(bare, 'from', FIRST, {x: 0, y: 0.4, w: 1, h: 0.6}));
    const shot = {...bare, blur: [box]};
    add(shot, 'whole', shot);
    add(shot, 'trimmed', {...shot, in: start + 0.0171});
    add(shot, 'earlier', {...shot, in: start - 0.0171});
    add(shot, 'faster', {...shot, speed: speed * 1.5});
    add(shot, 'slower', {...shot, speed: speed * 0.7});
    splitClip({...emptyEdit(), texts: [], clips: [shot]}, shot.id, 11, 'rest', () => 'text').clips.forEach((half, i) => add(shot, `half${i + 1}`, half));
  }
  return {clips, shots};
}

async function checkNumbered() {
  for (const [name, rate] of Object.entries(RATES)) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:size=270x480:rate=${rate}`,
      '-vf', `geq=lum='if(lt(Y,60),255*mod(floor(N/pow(2,floor(X/27))),2),255*mod(floor(X/8)+floor(Y/8),2))':cb=128:cr=128`,
      '-t', '5', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', ...(name === 'phone' ? ['-video_track_timescale', '600'] : []),
      path.join(folder, 'raw', `numbered-${name}.mp4`)]);
  }
  for (const rate of Object.keys(RATES)) {
    const {times} = await fetch(`${api}/frame-times?src=raw/numbered-${rate}.mp4`, {signal: timeout}).then(r => r.json());
    assert.ok(times.length > 100 && times.every((time, n) => Math.abs(time - startOf[rate](n)) < 2e-6), `frame times of ${rate}`);
  }
  const {clips, shots} = numberedShots();
  const edit = {...emptyEdit(), notes: project, texts: [], clips};
  fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(edit));
  const out = path.join(folder, await render());
  const [W, H] = [270, 480];
  const gray = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-vf', `scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    {maxBuffer: 256 * 1024 * 1024});
  const spans = clipSpans(edit);
  assert.equal(gray.length, W * H * spans.reduce((sum, {len}) => sum + len, 0));
  const seen = new Map(); // shot -> the source frames marked in it, on show in it, and on show in its copies
  const drawn = []; // per output frame, the source frame in the export
  for (const {clip, from, len} of spans) {
    const rate = /numbered-(\w+)/.exec(clip.src)[1];
    const {of} = shots.find(({id}) => id === clip.id);
    for (let f = 0; f < len; f++) {
      const at = (from + f) * W * H;
      let number = 0;
      for (let bit = 0; bit < BITS; bit++) if (gray[at + 30 * W + bit * 27 + 13] > 127) number += 2 ** bit;
      let steps = 0;
      for (let y = 300; y < 420; y++) for (let x = 60; x < 209; x++) steps += Math.abs(gray[at + y * W + x + 1] - gray[at + y * W + x]);
      const blurred = steps / (120 * 149) < 6;
      const where = `${clip.id} frame ${f}`;
      const seconds = (firstFrame(clip, 30) + f * clip.speed) / 30;
      assert.equal(number, frameAt(rate, seconds), `${where}: the source frame at ${seconds} s`);
      drawn.push(number);
      assert.equal(blurred, boxOn(clip, 30, clip.blur[0], f), `${where}: source frame ${number} blurred`);
      if (!seen.has(of)) seen.set(of, {hidden: new Set(), before: new Set(), bare: new Set()});
      const shot = seen.get(of);
      if (!clip.id.endsWith('-whole')) blurred || shot.bare.add(number);
      else if (f >= FIRST && f <= LAST) shot.hidden.add(number);
      else if (!blurred) shot.before.add(number); // a 29.97 fps recording shows one frame twice now and then
    }
  }
  for (const [id, {hidden, before, bare}] of seen) {
    assert.ok(hidden.size >= 7, `${id}: ${hidden.size} hidden frames`);
    assert.deepEqual([...hidden].filter((number) => bare.has(number) && !before.has(number)), [], `${id}: hidden source frames on show in an edited copy`);
  }
  console.log(`Numbered recordings passed · ${gray.length / (W * H)} frames of ${clips.length} shots show the expected source frame, and none hidden in a shot shows after a trim, split or speed change`);
  const whole = spans.filter(({clip}) => clip.id.endsWith('-whole'));
  await checkPaused(whole, drawn, 'raw');
  await makeProxies(edit);
  await checkPaused(whole, drawn, 'proxies');
}

async function makeProxies({clips}) {
  await fetch(api + '/proxies', {method: 'POST', signal: timeout});
  const used = new Set(clips.map(({src}) => src));
  for (;;) {
    const {media} = await fetch(api, {signal: timeout}).then(r => r.json());
    if (media.filter(({src, proxy}) => used.has(src) && proxy).length === used.size) return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
}

// Stop the editor on each frame of these shots and read the number off the video on screen, playing from this folder.
async function checkPaused(spans, drawn, folderName) {
  const page = await launch();
  let checked = 0;
  const wrong = [];
  try {
    await page.goto(base + '/api/projects');
    await page.evaluate(`localStorage.setItem('studio.tab', 'edit'); localStorage.setItem('studio.project', ${JSON.stringify(project)}); true`);
    await page.goto(base);
    await page.waitFor('!!window.__studio?.player && __studio.edit?.clips.length > 1', {timeout: 30000, what: 'the editor'});
    for (const {clip, from, len} of spans) {
      // Then after playing for a moment, wherever that stops.
      const stops = Array.from({length: 8}, (_, i) => ({frame: from + (i * 5) % (len - 8), play: 120 + i * 17}));
      for (const {frame, play} of [...Array.from({length: len}, (_, i) => ({frame: from + i, play: 0})), ...stops]) {
        const [number, at] = await page.evaluate(`(async () => {
          const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const shown = (video) => {
            for (let el = video; el; el = el.parentElement) {
              const {opacity, visibility, display} = getComputedStyle(el);
              if (opacity === '0' || visibility === 'hidden' || display === 'none') return false;
            }
            return true;
          };
          const current = () => [...document.querySelectorAll('.__remotion-player video')].filter(shown).at(-1);
          __studio.player.seekTo(${frame});
          await wait(60);
          const ready = async () => {
            for (let i = 0; i < 300 && !(current()?.readyState >= 2 && !current().seeking); i++) await wait(10);
            await wait(40);
          };
          await ready();
          if (${play}) {
            __studio.player.play();
            await wait(${play});
            __studio.player.pause();
            await wait(60);
            await ready();
          }
          const video = current();
          if (!decodeURIComponent(video.currentSrc).includes('/${folderName}/')) return [video.currentSrc];
          const canvas = Object.assign(document.createElement('canvas'), {width: 270, height: 1});
          const context = canvas.getContext('2d');
          context.drawImage(video, 0, video.videoHeight / 16, video.videoWidth, 1, 0, 0, 270, 1);
          const {data} = context.getImageData(0, 0, 270, 1);
          return [Array.from({length: ${BITS}}, (_, bit) => (data[(bit * 27 + 13) * 4] > 127 ? 2 ** bit : 0)).reduce((sum, value) => sum + value, 0), __studio.player.getCurrentFrame()];
        })()`);
        if (number === drawn[at ?? frame]) checked++;
        else wrong.push(`${clip.id} paused at its frame ${(at ?? frame) - from}${play ? ' after playing' : ''}: ${number}, not ${drawn[at ?? frame]}`);
      }
    }
  } finally {
    await page.close();
  }
  assert.deepEqual(wrong, []);
  console.log(`Paused preview from ${folderName}/ passed · ${checked} frames show the source frame the export has`);
}

// Export while an autosave is out, and take a blur off before it is answered: the cut saved then is one nobody was
// asked about, so it isn't exported.
async function checkAsked() {
  const blurred = (id, start) => ({id, src: 'raw/numbered-30.mp4', in: start, out: start + 0.8, blur: [{x: 0, y: 0.4, w: 1, h: 0.6}]});
  fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify({...emptyEdit(), texts: [], clips: [blurred('first', 1), blurred('second', 1)]}));
  const page = await launch();
  try {
    await page.goto(base + '/api/projects');
    await page.evaluate(`localStorage.setItem('studio.tab', 'edit'); localStorage.setItem('studio.project', ${JSON.stringify(project)}); true`);
    await page.goto(base);
    await page.waitFor('!!window.__studio?.player && __studio.edit?.clips.length === 2', {timeout: 30000, what: 'the editor'});
    await page.evaluate(`(() => {
      const send = window.fetch;
      Object.assign(window, {asked: [], exported: 0, answer: null});
      let card = null;
      new MutationObserver(() => {
        const last = card;
        card = document.querySelector('.export-ask');
        if (card && card !== last) window.asked.push(card.textContent);
      }).observe(document.body, {childList: true, subtree: true});
      window.fetch = async (url, options) => {
        if (options?.method === 'PUT' && !window.answer) await new Promise((resolve) => { window.answer = resolve; });
        if (options?.method === 'POST' && String(url).endsWith('/render')) {
          window.exported++;
          return Response.json({error: 'stopped by the check'}, {status: 400});
        }
        return send(url, options);
      };
      return true;
    })()`);
    await page.evaluate('document.querySelector("[data-clip-id=second]").click(); true');
    await page.key('d', 4);
    await page.waitFor('!!window.answer', {what: 'the autosave'});
    await page.evaluate('document.querySelector("[data-render]").click(); true');
    await new Promise((resolve) => setTimeout(resolve, 500)); // past the question, which has nothing to ask
    await page.evaluate('document.querySelector(".strip-btn[aria-label=\\"Blur boxes\\"]").click(); true');
    await page.waitFor('!!document.querySelector("[aria-label=\\"Remove blur box 1\\"]")', {what: 'the copy\'s blur box'});
    await page.evaluate('document.querySelector("[aria-label=\\"Remove blur box 1\\"]").click(); window.answer(); true');
    await page.waitFor('document.body.textContent.includes("The cut changed while it was being saved")', {what: 'the export given up'});
    assert.deepEqual(await page.evaluate('[window.asked.length, window.exported]'), [0, 0]);
    await page.waitFor('!document.querySelector("[data-render]").disabled', {what: 'the export button'});
    await page.evaluate('document.querySelector("[data-render]").click(); true');
    await page.waitFor('window.asked.length === 1', {what: 'the question about the bare shot'});
    assert.match(await page.evaluate('window.asked[0]'), /Shot 3 \(numbered-30\.mp4\) shows 1–1\.8 s/);
    await page.evaluate('[...document.querySelectorAll(".export-ask button")].find((b) => b.textContent === "Cancel").click(); true');
    await page.waitFor('!document.querySelector(".export-ask") && !document.querySelector("[data-render]").disabled', {what: 'the question answered'});
    assert.equal(await page.evaluate('window.exported'), 0);
  } finally {
    await page.close();
  }
  console.log('Export question passed · a cut changed after it is not exported until it is asked about');
}

fs.mkdirSync(folder);
try {
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(doc));
  assert.equal((await fetch(api, {signal: timeout}).then(r => r.json())).edit.notes, project, 'Sandbox mismatch');
  // Per-pixel checker: 8 source px cells (32 px in the 1080x1920 export), black and white.
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=270x480:rate=30',
    '-vf', "geq=lum='255*mod(floor(X/8)+floor(Y/8),2)':cb=128:cr=128", '-t', '4.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  const out = path.join(folder, await render());
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames',
    '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', out]));
  const [stream] = info.streams;
  assert.deepEqual([stream.width, stream.height, Number(stream.nb_read_frames)], [WIDTH, HEIGHT, 60]);
  const gray = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    {maxBuffer: 256 * 1024 * 1024});
  assert.equal(gray.length, WIDTH * HEIGHT * 60);
  const sharp = [];
  const masked = [];
  const edgeMasked = [];
  const edgeSharp = [];
  for (let frame = 0; frame < 60; frame++) {
    const reference = detail(gray, frame, outside);
    assert.ok(reference > 2, `frame ${frame}: outside should be sharp, detail ${reference}`);
    const ratio = detail(gray, frame, inside) / reference;
    const edgeRatios = Object.entries(edges).map(([name, rect]) => [name, detail(gray, frame, rect) / reference]);
    // The first active frame and the first clear frame catch one-frame timing errors.
    if (frame >= 15 && frame < 30) {
      assert.ok(ratio < 0.2, `frame ${frame}: box should be blurred, ratio ${ratio}`);
      for (const [name, edge] of edgeRatios) assert.ok(edge < 0.2, `frame ${frame}: ${name} edge should be blurred, ratio ${edge}`);
      masked.push(ratio);
      edgeMasked.push(...edgeRatios.map(([, edge]) => edge));
    } else {
      assert.ok(ratio > 0.7, `frame ${frame}: box should be sharp, ratio ${ratio}`);
      for (const [name, edge] of edgeRatios) assert.ok(edge > 0.7, `frame ${frame}: ${name} edge should be sharp, ratio ${edge}`);
      sharp.push(ratio);
      edgeSharp.push(...edgeRatios.map(([, edge]) => edge));
    }
  }
  console.log('Blur passed · all 60 frames, masked only on frames 15–29. Maximum masked detail ratio',
    Math.max(...masked).toFixed(3), 'and minimum clear ratio', Math.min(...sharp).toFixed(3),
    '· frame-edge masked maximum', Math.max(...edgeMasked).toFixed(3), 'and clear minimum', Math.min(...edgeSharp).toFixed(3));
  await checkNumbered();
  await checkAsked();
} finally {
  fs.rmSync(folder, {recursive: true, force: true});
}
