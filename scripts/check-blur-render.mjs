// Export a trimmed, 2x clip with a timed blur box over a high-detail checkerboard. Decode the MP4 and
// check the box is soft only while it is on, and the area outside it stays sharp throughout.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-blur-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {emptyEdit} from '../shared/types.ts';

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
const BOX = {x: 0.25, y: 0.25, w: 0.5, h: 0.5, from: 1.5, to: 2.5};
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
  const ratio = frame => detail(gray, frame, inside) / detail(gray, frame, outside);
  const windows = {
    before: [4, 5, 6, 7, 8, 9, 10],
    during: [18, 19, 20, 21, 22, 23, 24, 25, 26],
    after: [34, 35, 36, 37, 38, 39, 40, 45, 50, 55],
  };
  const measured = {};
  for (const [name, frames] of Object.entries(windows)) {
    measured[name] = frames.map(frame => ({frame, outside: +detail(gray, frame, outside).toFixed(2), ratio: +ratio(frame).toFixed(3)}));
  }
  console.log('Outside detail and inside/outside ratio by window', JSON.stringify(measured));
  // Sharp frames keep the box's ratio near the outside; the blur flattens it. Outside stays sharp in every frame.
  for (const name of ['before', 'after']) {
    for (const {frame, outside: sharp, ratio: r} of measured[name]) {
      assert.ok(r > 0.7, `${name} frame ${frame}: box should be sharp, ratio ${r}`);
      assert.ok(sharp > 2, `${name} frame ${frame}: outside should be sharp, detail ${sharp}`);
    }
  }
  for (const {frame, outside: sharp, ratio: r} of measured.during) {
    assert.ok(r < 0.2, `during frame ${frame}: box should be blurred, ratio ${r}`);
    assert.ok(sharp > 2, `during frame ${frame}: outside should stay sharp, detail ${sharp}`);
  }
  console.log('Blur passed · box soft only on output frames 15–29 (source 1.5–2.5 s at 2x); outside sharp in all sampled frames');
} finally {
  fs.rmSync(folder, {recursive: true, force: true});
}
