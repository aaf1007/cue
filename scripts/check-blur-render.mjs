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
} finally {
  fs.rmSync(folder, {recursive: true, force: true});
}
