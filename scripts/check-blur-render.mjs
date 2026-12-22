// Export a trimmed, 2x clip with a timed blur box over a high-detail checkerboard. Decode the MP4 and
// check the box is soft only while it is on, and the area outside it stays sharp throughout.
// Then export shots of recordings that carry their frame number, each beside trimmed, split and sped versions of
// itself, and check that no source frame hidden in the shot shows in any of them.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-blur-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {boxOn, drawnFrame} from '../shared/blur.ts';
import {clipSpans, splitClip} from '../shared/texts.ts';
import {emptyEdit} from '../shared/types.ts';
import {markBlurTime} from '../src/blurTiming.ts';

checkStub();
assert.notEqual(PORT, 4317);
const base = 'http://' + HOST + ':' + PORT;
const project = 'zz-blur-' + randomUUID().slice(0, 8);
const folder = path.join(VIDEOS, project);
const api = base + '/api/project/' + project;
const file = path.join(folder, 'raw', 'checker.mp4');
const timeout = AbortSignal.timeout(180000);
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
const RATES = {30: '30', 60: '60', 2997: '30000/1001'};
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
  for (const [rate, start, speed] of [['30', 1.35, 1], ['60', 1.349, 1.25], ['2997', 2.0167, 1], ['30', 0.7833, 0.8]]) {
    const bare = {id: `s${clips.length}`, src: `raw/numbered-${rate}.mp4`, in: start, out: start + speed * 0.8, speed};
    const box = mark(bare, 'to', 15, mark(bare, 'from', 8, {x: 0, y: 0.4, w: 1, h: 0.6}));
    const shot = {...bare, blur: [box]};
    add(shot, 'whole', shot);
    add(shot, 'trimmed', {...shot, in: start + 0.0171});
    add(shot, 'earlier', {...shot, in: start - 0.0171});
    if (rate !== '2997') add(shot, 'faster', {...shot, speed: speed * 1.5});
    splitClip({...emptyEdit(), texts: [], clips: [shot]}, shot.id, 11, 'rest', () => 'text').clips.forEach((half, i) => add(shot, `half${i + 1}`, half));
  }
  return {clips, shots};
}

async function checkNumbered() {
  for (const [name, rate] of Object.entries(RATES)) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:size=270x480:rate=${rate}`,
      '-vf', `geq=lum='if(lt(Y,60),255*mod(floor(N/pow(2,floor(X/27))),2),255*mod(floor(X/8)+floor(Y/8),2))':cb=128:cr=128`,
      '-t', '5', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', path.join(folder, 'raw', `numbered-${name}.mp4`)]);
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
  const seen = new Map(); // shot -> piece -> source frame -> blurred?
  for (const {clip, from, len} of spans) {
    const rate = {30: 30, 60: 60, 2997: 30000 / 1001}[/numbered-(\d+)/.exec(clip.src)[1]];
    const {of} = shots.find(({id}) => id === clip.id);
    for (let f = 0; f < len; f++) {
      const at = (from + f) * W * H;
      let number = 0;
      for (let bit = 0; bit < BITS; bit++) if (gray[at + 30 * W + bit * 27 + 13] > 127) number += 2 ** bit;
      let steps = 0;
      for (let y = 300; y < 420; y++) for (let x = 60; x < 209; x++) steps += Math.abs(gray[at + y * W + x + 1] - gray[at + y * W + x]);
      const blurred = steps / (120 * 149) < 6;
      const where = `${clip.id} frame ${f}`;
      const seconds = drawnFrame(clip, 30, f) / 30;
      assert.ok(number / rate < seconds + 1 / 30 && (number + 1) / rate > seconds, `${where}: shows source frame ${number}, expected the one at ${seconds} s`);
      assert.equal(blurred, boxOn(clip, 30, clip.blur[0], f), `${where}: source frame ${number} blurred`);
      if (!seen.has(of)) seen.set(of, {hidden: new Set(), bare: new Set()});
      const shot = seen.get(of);
      if (!blurred) shot.bare.add(number);
      else if (clip.id.endsWith('-whole')) shot.hidden.add(number);
    }
  }
  for (const [id, {hidden, bare}] of seen) {
    assert.ok(hidden.size >= 7, `${id}: ${hidden.size} hidden frames`);
    assert.deepEqual([...hidden].filter((number) => bare.has(number)), [], `${id}: hidden source frames on show in an edited copy`);
  }
  console.log(`Numbered recordings passed · ${gray.length / (W * H)} frames of ${clips.length} shots show the expected source frame, and none hidden in a shot shows after a trim, split or speed change`);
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
} finally {
  fs.rmSync(folder, {recursive: true, force: true});
}
