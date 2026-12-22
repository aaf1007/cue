// Checks the timeline's filmstrips and waveforms (server/timelineMedia.ts, src/components/TimelineMedia.tsx)
// and clip volume and fades (shared/types.ts, shared/texts.ts, remotion/Vlog.tsx) on synthetic footage in a
// temp folder. It never reads the real videos/ and never starts Studio: the timeline routes run on a free
// port of their own, with their cache in the temp folder.
//
//   server   sources in raw/, proxies/, mezz/ and capcut/shots/; every filmstrip cell against the frame at
//            its reported time (colours that change off the sampling grid); which copy the frames and the
//            audio come from; peak levels, the first audio stream, audio that starts late; missing, bad and
//            non-video paths; one job per source however many ask; at most STUDIO_TIMELINE_JOBS at once;
//            the low-disk guard; the cache cap; a file changed in place; the file route.
//   editor   the component's own code, bundled: filmstrip tiles (times at any zoom and speed, cells, sprite
//            offsets read back from the real sprite) and waveform bars (trim, speed, volume, fades).
//   model    clip gain (volume and fades), normalizing and clamping, split and duplicate, validate.
//   render   a short cut rendered with Remotion (--no-render skips it): its loudness against the gain curve
//            the preview plays (clipGain), fades in output seconds at speed 2, muted frames silent.
//
// Usage: node scripts/check-timeline-media.ts [--no-render] [--keep]
//   --keep   leave the temp folder (its path is printed)
// Exits 1 on any failure.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Clip, EditDoc} from '../shared/types.ts';

const args = process.argv.slice(2);
const KEEP = args.includes('--keep');
const RENDER = !args.includes('--no-render');
const MB = 1024 * 1024;

// The sandbox, in the environment before any Studio module reads it.
const sandbox = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tm-check-')));
const CACHE = path.join(sandbox, 'cache');
Object.assign(process.env, {
  STUDIO_REPO: sandbox,
  STUDIO_STATE: path.join(sandbox, '.state'),
  STUDIO_TIMELINE_CACHE: CACHE,
  STUDIO_TIMELINE_CACHE_MB: '256',
  STUDIO_TIMELINE_MIN_FREE_MB: '0',
  STUDIO_TIMELINE_JOBS: '2',
});
const {STUDIO, VIDEOS} = await import('../server/paths.ts');
if (!VIDEOS.startsWith(sandbox + path.sep)) throw new Error(`videos/ is ${VIDEOS}, not in the sandbox ${sandbox}`);
const express = (await import('express')).default;
const tm = await import('../server/timelineMedia.ts');
const T = await import('../shared/types.ts');
const {clipSpans, duplicateClip, normalizeEdit, splitClip} = await import('../shared/texts.ts');
const {validate} = await import('../server/validate.ts');

let passed = 0;
let failed = 0;
async function check(name: string, fn: () => unknown): Promise<void> {
  try {
    const info = await fn();
    passed++;
    console.log(`ok    ${name.padEnd(48)} ${typeof info === 'string' ? info : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${String((e as Error)?.message ?? e).split('\n').slice(0, 12).join('\n      ')}`);
  }
}
const skip = (name: string, why: string) => console.log(`skip  ${name.padEnd(48)} ${why}`);
const near = (got: number, want: number, tol: number, what = '') => assert.ok(Math.abs(got - want) <= tol, `${what} ${got} is not ${want} ± ${tol}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- fixtures ----------
const P = 'tm';
const proj = (rel = '') => path.join(VIDEOS, P, rel);
type Seg = [colour: string, seconds: number];
const RGB: Record<string, [number, number, number]> = {red: [255, 0, 0], lime: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255]};

function ffmpeg(a: string[]): Buffer {
  return execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', ...a], {maxBuffer: 256 * MB, stdio: ['ignore', 'pipe', 'pipe']});
}

// A 440 Hz tone, `db` dBFS at its peaks, over each [from, to) seconds and silent elsewhere.
const tone = (parts: [number, number, number][]) => `'(${parts.map(([a, b, db]) => `gte(t,${a})*lt(t,${b})*${(10 ** (db / 20)).toFixed(6)}`).join('+')})*sin(2*PI*440*t)'`;
type Track = {expr: string; layout?: 'mono' | 'stereo' | '4.0'; delay?: number};

// Flat colour segments (H.264, no B-frames) and audio tracks (PCM in .mov, AAC in .mp4).
function video(rel: string, segs: Seg[], o: {size?: string; fps?: number; audio?: Track[]} = {}): string {
  const out = proj(rel);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  const total = segs.reduce((a, [, d]) => a + d, 0);
  const a: string[] = [];
  for (const [c, d] of segs) a.push('-f', 'lavfi', '-i', `color=c=${c}:s=${o.size ?? '72x128'}:r=${o.fps ?? 30}:d=${d}`);
  const maps = ['-map', '[v]'];
  (o.audio ?? []).forEach((t, k) => {
    if (t.delay) a.push('-itsoffset', String(t.delay));
    a.push('-f', 'lavfi', '-i', `aevalsrc=${t.expr}:s=48000:c=${t.layout ?? 'mono'}:d=${total - (t.delay ?? 0)}`);
    maps.push('-map', `${segs.length + k}:a`);
  });
  const concat = `${segs.map((_, i) => `[${i}:v]`).join('')}concat=n=${segs.length}:v=1:a=0[v]`;
  const acodec = o.audio?.length ? ['-c:a', rel.endsWith('.mov') ? 'pcm_s16le' : 'aac'] : [];
  ffmpeg([...a, '-filter_complex', concat, ...maps, '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-pix_fmt', 'yuv420p', ...acodec, '-y', out]);
  return out;
}

// The colour on screen at t seconds (a frame on a boundary belongs to the segment it starts).
function colourAt(segs: Seg[], t: number): string {
  let start = 0;
  for (const [c, d] of segs) {
    if (t < start + d - 1e-6) return c;
    start += d;
  }
  return segs[segs.length - 1][0];
}
const nearCut = (segs: Seg[], t: number, within: number) => {
  let start = 0;
  return segs.some(([, d]) => Math.abs(t - (start += d)) < within);
};

const RGB_SEGS: Seg[] = [['red', 0.7], ['lime', 1.2], ['blue', 1.1]]; // changes off the 0.1 s grid
const YCM_SEGS: Seg[] = [['yellow', 0.7], ['cyan', 1.2], ['magenta', 1.1]];
const LONG_SEGS: Seg[] = [['red', 5], ['lime', 5], ['blue', 5], ['yellow', 5]];
const G_SEGS: Seg[] = [['magenta', 1], ['cyan', 1]];

const t0 = Date.now();
video('raw/a.mov', RGB_SEGS, {audio: [{expr: tone([[1, 2, -6], [2, 3, -26]])}]});
video('raw/b.mov', RGB_SEGS);
video('proxies/b.mp4', YCM_SEGS); // made after its original, same length and shape: used
video('raw/c.mov', RGB_SEGS);
video('proxies/c.mp4', YCM_SEGS);
const old = new Date(Date.now() - 60_000);
fs.utimesSync(proj('proxies/c.mp4'), old, old); // older than its original (the take was replaced): not used
video('raw/d.mov', RGB_SEGS);
video('proxies/d.mp4', [['yellow', 2]]); // another length: not used
video('raw/e.mov', RGB_SEGS, {audio: [{expr: tone([[0, 3, -26]])}]});
video('mezz/e.mp4', YCM_SEGS, {audio: [{expr: tone([[0, 3, -12]])}]}); // frames and audio from here
video('raw/f.mov', RGB_SEGS, {audio: [{expr: tone([[0, 3, -6]])}]});
video('mezz/f.mp4', RGB_SEGS); // renders play this: no sound, so no waveform
video('capcut/shots/g.mp4', G_SEGS, {size: '128x72'}); // a pre-cut shot, wide, no audio
// A stale mezzanine and one belonging to an unrelated raw file cannot supply
// the new recording's frames or make a silent source appear to have sound.
fs.copyFileSync(proj('mezz/e.mp4'), proj('mezz/c.mp4'));
fs.utimesSync(proj('mezz/c.mp4'), old, old);
fs.copyFileSync(proj('mezz/e.mp4'), proj('mezz/g.mp4'));
video('raw/h.mov', [['red', 2]], {audio: [{expr: tone([[0, 2, -30]])}, {expr: tone([[0, 2, -3]]), layout: '4.0'}]});
video('raw/i.mov', [['blue', 3]], {audio: [{expr: tone([[0, 2, -6]]), delay: 1}]}); // sound from 1 s
video('raw/long.mov', LONG_SEGS, {fps: 10});
video('raw/j.mov', [['red', 1]]);
fs.writeFileSync(proj('raw/notes.txt'), 'not a video');
console.log(`fixtures in ${sandbox} (${Date.now() - t0} ms)`);

// ---------- the routes ----------
const app = express();
tm.registerTimelineMedia(app);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Film = {status: 'ready'; url: string; from: string; duration: number; step: number; cols: number; rows: number; cellW: number; cellH: number; pad: number; times: number[]};
type Peaks = {status: 'ready'; url: string; from: string; duration: number; rate: number; count: number; floorDb: number};
type Kind = {status: string; reason?: string; error?: string} & Partial<Film> & Partial<Peaks>;
type Status = {src: string; status: string; duration?: number; error?: string; film: Kind; peaks: Kind};
type Answer = {sources: Record<string, Status>; retryMs: number | null; error?: string};
type Item = {src: string; film?: boolean; peaks?: boolean};

async function ask(items: unknown, project = P): Promise<{code: number; body: Answer}> {
  const r = await fetch(`${base}/api/timeline/${encodeURIComponent(project)}/status`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({items})});
  return {code: r.status, body: (await r.json()) as Answer};
}
async function settle(items: Item[], timeoutMs = 120_000): Promise<Record<string, Status>> {
  const start = Date.now();
  for (;;) {
    const {code, body} = await ask(items);
    assert.equal(code, 200, body.error);
    if (!body.retryMs) return body.sources;
    if (Date.now() - start > timeoutMs) throw new Error(`still pending after ${timeoutMs} ms: ${JSON.stringify(body.sources).slice(0, 600)}`);
    await sleep(120);
  }
}
const both = (srcs: string[]): Item[] => srcs.map((src) => ({src, film: true, peaks: true}));
const stats = async () => (await (await fetch(`${base}/api/timeline/stats`)).json()) as ReturnType<typeof tm.timelineMediaStats>;
const film = (s: Status) => {
  assert.equal(s.film.status, 'ready', `${s.src}: film ${JSON.stringify(s.film)}`);
  return s.film as Film;
};
const peaksOf = (s: Status) => {
  assert.equal(s.peaks.status, 'ready', `${s.src}: peaks ${JSON.stringify(s.peaks)}`);
  return s.peaks as Peaks;
};

type Img = {w: number; h: number; px: Buffer};
let nImg = 0;
async function sprite(f: Film): Promise<Img> {
  const r = await fetch(base + f.url);
  assert.equal(r.status, 200, `${f.url}: ${r.status}`);
  const file = path.join(sandbox, `sprite-${nImg++}.jpg`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).toString().trim().split(',').map(Number);
  return {w, h, px: ffmpeg(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])};
}
// The test colour nearest the mean of the 5x5 pixels around (x, y).
function colourOf(img: Img, x: number, y: number): string {
  const sum = [0, 0, 0];
  let n = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const xx = Math.round(x) + dx;
      const yy = Math.round(y) + dy;
      if (xx < 0 || yy < 0 || xx >= img.w || yy >= img.h) continue;
      const i = (yy * img.w + xx) * 3;
      for (let k = 0; k < 3; k++) sum[k] += img.px[i + k];
      n++;
    }
  }
  const mean = sum.map((s) => s / Math.max(1, n));
  const dist = (c: [number, number, number]) => c.reduce((a, v, k) => a + (v - mean[k]) ** 2, 0);
  const [name, rgb] = Object.entries(RGB).sort((p, q) => dist(p[1]) - dist(q[1]))[0];
  return dist(rgb) < 90 ** 2 * 3 ? name : `rgb(${mean.map(Math.round).join(',')})`;
}
const cellCentre = (f: Film, k: number): [number, number] => [(k % f.cols) * (f.cellW + f.pad) + f.cellW / 2, Math.floor(k / f.cols) * (f.cellH + f.pad) + f.cellH / 2];

// Each cell is the first frame at or after its tick (k × step), at the time the meta gives, and shows that
// frame's colour.
function checkFilm(f: Film, img: Img, segs: Seg[], fps: number): string {
  const total = segs.reduce((a, [, d]) => a + d, 0);
  const frames = Math.round(total * fps);
  const want = Math.floor(((frames - 1) / fps + 0.001) / f.step) + 1;
  assert.equal(f.times.length, want, `${f.times.length} cells, want ${want}`);
  assert.equal(img.w, f.cols * f.cellW + (f.cols - 1) * f.pad, 'sprite width');
  assert.equal(img.h, f.rows * f.cellH + (f.rows - 1) * f.pad, 'sprite height');
  assert.ok(f.cols * f.rows >= f.times.length);
  const bad: string[] = [];
  f.times.forEach((t, k) => {
    const frameT = Math.ceil((k * f.step - 0.001) * fps - 1e-9) / fps;
    if (Math.abs(t - frameT) > 0.0011) bad.push(`cell ${k}: time ${t}, want ${frameT.toFixed(3)}`);
    const got = colourOf(img, ...cellCentre(f, k));
    const exp = colourAt(segs, t);
    if (got !== exp) bad.push(`cell ${k} (t=${t}): ${got}, want ${exp}`);
  });
  assert.deepEqual(bad, []);
  return `${f.times.length} cells ${f.cellW}x${f.cellH}, step ${f.step}, from ${f.from}`;
}

async function peakData(p: Peaks): Promise<Uint8Array> {
  const r = await fetch(base + p.url);
  assert.equal(r.status, 200);
  const j = (await r.json()) as {data: string; count: number};
  const data = new Uint8Array(Buffer.from(j.data, 'base64'));
  assert.equal(data.length, j.count, 'peaks data length');
  return data;
}
const slice = (d: Uint8Array, rate: number, a: number, b: number) => [...d.subarray(Math.round(a * rate), Math.round(b * rate))];
const medianDb = (d: Uint8Array, p: Peaks, a: number, b: number) => {
  const xs = slice(d, p.rate, a, b).sort((x, y) => x - y);
  return p.floorDb + (xs[xs.length >> 1] / 255) * -p.floorDb;
};
const silent = (d: Uint8Array, p: Peaks, a: number, b: number) => assert.equal(Math.max(...slice(d, p.rate, a, b)), 0, `not silent over ${a}–${b} s`);

const SRCS = ['raw/a.mov', 'raw/b.mov', 'raw/c.mov', 'raw/d.mov', 'raw/e.mov', 'raw/f.mov', 'capcut/shots/g.mp4', 'raw/h.mov', 'raw/i.mov', 'raw/long.mov', 'raw/j.mov'];
const BAD = ['raw/missing.mov', '../escape.mov', 'raw/notes.txt'];
let S: Record<string, Status> = {};

await check('status answers at once, work pending', async () => {
  const start = Date.now();
  const {code, body} = await ask(both([...SRCS, ...BAD]));
  const took = Date.now() - start;
  assert.equal(code, 200);
  assert.ok(took < 2000, `took ${took} ms`);
  assert.ok(body.retryMs === 500 || body.retryMs === 1500, `retryMs ${body.retryMs}`);
  assert.ok(Object.values(body.sources).some((s) => s.status === 'pending'));
  return `${took} ms, retry in ${body.retryMs} ms`;
});
await check('every source settles', async () => {
  const start = Date.now();
  S = await settle(both([...SRCS, ...BAD]));
  for (const src of SRCS) assert.equal(S[src]?.status, 'ready', `${src}: ${JSON.stringify(S[src])}`);
  return `${Date.now() - start} ms`;
});

const imgs: Record<string, Img> = {};
await check('raw/a.mov: frames at their times', async () => {
  const f = film(S['raw/a.mov']);
  assert.equal(f.from, 'original');
  near(S['raw/a.mov'].duration!, 3, 0.01, 'duration');
  return checkFilm(f, (imgs.a = await sprite(f)), RGB_SEGS, 30);
});
await check('raw/a.mov: peaks', async () => {
  const p = peaksOf(S['raw/a.mov']);
  assert.equal(p.from, 'original');
  assert.equal(p.rate, 100);
  near(p.count, 300, 2, 'count');
  const d = await peakData(p);
  silent(d, p, 0.02, 0.98);
  near(medianDb(d, p, 1.1, 1.9), -6.02, 0.5, '1–2 s at');
  near(medianDb(d, p, 2.1, 2.9), -26.02, 0.5, '2–3 s at');
  return `silent, ${medianDb(d, p, 1.1, 1.9).toFixed(1)} dB, ${medianDb(d, p, 2.1, 2.9).toFixed(1)} dB`;
});
await check('raw/b.mov: frames from its proxy', async () => {
  assert.equal(film(S['raw/b.mov']).from, 'proxy');
  return checkFilm(film(S['raw/b.mov']), await sprite(film(S['raw/b.mov'])), YCM_SEGS, 30);
});
await check('raw/c.mov: ignore the old proxy and mezzanine after replacing a recording', async () => {
  assert.equal(film(S['raw/c.mov']).from, 'original');
  assert.equal(S['raw/c.mov'].peaks.status, 'none');
  return checkFilm(film(S['raw/c.mov']), await sprite(film(S['raw/c.mov'])), RGB_SEGS, 30);
});
await check('raw/d.mov: proxy of another length, not used', async () => {
  assert.equal(film(S['raw/d.mov']).from, 'original');
  return checkFilm(film(S['raw/d.mov']), await sprite(film(S['raw/d.mov'])), RGB_SEGS, 30);
});
await check('raw/e.mov: frames and audio from mezz/', async () => {
  const f = film(S['raw/e.mov']);
  assert.equal(f.from, 'mezz');
  const info = checkFilm(f, await sprite(f), YCM_SEGS, 30);
  const p = peaksOf(S['raw/e.mov']);
  assert.equal(p.from, 'mezz');
  const d = await peakData(p);
  near(medianDb(d, p, 0.2, 2.8), -12.04, 1, 'mezz level (AAC)');
  return `${info}; peaks ${medianDb(d, p, 0.2, 2.8).toFixed(1)} dB from mezz`;
});
await check('raw/f.mov: mezz/ has no audio, no waveform', () => {
  assert.equal(film(S['raw/f.mov']).from, 'mezz');
  assert.equal(S['raw/f.mov'].peaks.status, 'none');
  assert.match(S['raw/f.mov'].peaks.reason ?? '', /mezz/);
  return S['raw/f.mov'].peaks.reason;
});
await check('capcut/shots/g.mp4: wide shot, no audio', async () => {
  const f = film(S['capcut/shots/g.mp4']);
  assert.equal(f.from, 'original');
  assert.ok(f.cellW > f.cellH, `cell ${f.cellW}x${f.cellH}`);
  assert.equal(S['capcut/shots/g.mp4'].peaks.status, 'none');
  assert.equal(S['capcut/shots/g.mp4'].peaks.reason, 'no audio stream');
  return checkFilm(f, await sprite(f), G_SEGS, 30);
});
await check('raw/h.mov: the first audio stream', async () => {
  const p = peaksOf(S['raw/h.mov']);
  const d = await peakData(p);
  near(medianDb(d, p, 0.1, 1.9), -30, 0.7, 'level (the loud second stream is -3)');
  return `${medianDb(d, p, 0.1, 1.9).toFixed(1)} dB`;
});
await check('raw/i.mov: audio starting late stays aligned', async () => {
  const p = peaksOf(S['raw/i.mov']);
  const d = await peakData(p);
  silent(d, p, 0.02, 0.95);
  near(medianDb(d, p, 1.1, 2.9), -6.02, 0.5, 'tone from 1 s');
  near(p.count, 300, 3, 'count');
  return 'silent to 1 s, then the tone';
});
await check('raw/long.mov: 20 s, sampled every 0.167 s', async () => {
  const f = film(S['raw/long.mov']);
  near(f.step, 0.167, 1e-9, 'step');
  assert.ok(f.times.some((t, k) => Math.abs(t - k * f.step) > 0.02), 'every cell on its tick: times not read from the frames?');
  return checkFilm(f, await sprite(f), LONG_SEGS, 10);
});
await check('missing, escaping and non-video paths', () => {
  assert.equal(S['raw/missing.mov'].status, 'missing');
  assert.equal(S['../escape.mov'].status, 'error');
  assert.match(S['../escape.mov'].error ?? '', /escapes/);
  assert.equal(S['raw/notes.txt'].status, 'error');
  assert.match(S['raw/notes.txt'].error ?? '', /not a video/);
  for (const src of BAD) assert.equal(S[src].film.status, 'skipped');
});
await check('one job per source, two at a time', async () => {
  const s = await stats();
  // 11 filmstrips; peaks for a, e (mezz), h and i. Probes: 11 originals, 3 proxies, 2 mezz copies.
  assert.equal(s.ffmpeg.spawned, 15, `ffmpeg ran ${s.ffmpeg.spawned} times`);
  assert.equal(s.ffprobe.spawned, 16, `ffprobe ran ${s.ffprobe.spawned} times`);
  assert.ok(s.ffmpeg.maxActive <= 2, `${s.ffmpeg.maxActive} at once`);
  assert.equal(s.ffmpeg.active + s.ffmpeg.queued, 0);
  return `15 ffmpeg, 16 ffprobe, at most ${s.ffmpeg.maxActive} at once`;
});
await check('five asking at once make one job', async () => {
  video('raw/k.mov', [['lime', 1]], {audio: [{expr: tone([[0, 1, -10]])}]});
  const before = await stats();
  await Promise.all(Array.from({length: 5}, () => ask(both(['raw/k.mov']))));
  const k = await settle(both(['raw/k.mov']));
  film(k['raw/k.mov']);
  peaksOf(k['raw/k.mov']);
  const after = await stats();
  assert.equal(after.ffmpeg.spawned - before.ffmpeg.spawned, 2);
  assert.equal(after.ffprobe.spawned - before.ffprobe.spawned, 1);
});
await check('a cached source is answered without work', async () => {
  const before = await stats();
  const {body} = await ask(both(['raw/a.mov', 'raw/e.mov']));
  assert.equal(body.retryMs, null);
  assert.equal(body.sources['raw/a.mov'].film.url, S['raw/a.mov'].film.url);
  assert.equal((await stats()).ffmpeg.spawned, before.ffmpeg.spawned);
});
await check('low disk: nothing new made, then recovers', async () => {
  video('raw/l.mov', [['blue', 1]]);
  process.env.STUDIO_TIMELINE_MIN_FREE_MB = String(1e9);
  const before = await stats();
  const low = await settle([{src: 'raw/l.mov', film: true}]);
  assert.equal(low['raw/l.mov'].film.status, 'error');
  assert.match(low['raw/l.mov'].film.error ?? '', /low disk space/);
  assert.equal((await stats()).ffmpeg.spawned, before.ffmpeg.spawned);
  process.env.STUDIO_TIMELINE_MIN_FREE_MB = '0';
  const ok = await settle([{src: 'raw/l.mov', film: true}]);
  film(ok['raw/l.mov']);
  return low['raw/l.mov'].film.error;
});
await check('a file changed in place is made again', async () => {
  const before = film(S['raw/j.mov']);
  video('raw/j.mov', [['blue', 1]]);
  const after = film((await settle(both(['raw/j.mov'])))['raw/j.mov']);
  assert.notEqual(after.url, before.url);
  checkFilm(after, await sprite(after), [['blue', 1]], 30);
  assert.equal((await fetch(base + before.url)).status, 404, 'the old sprite is still served');
  const oldFp = path.basename(before.url).split('.')[0];
  assert.deepEqual(fs.readdirSync(CACHE).filter((n) => n.startsWith(oldFp)), [], 'the old files are still on disk');
});
await check('file route', async () => {
  const f = film(S['raw/a.mov']);
  const r = await fetch(base + f.url);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.match(r.headers.get('cache-control') ?? '', /immutable/);
  const p = await fetch(base + peaksOf(S['raw/a.mov']).url);
  assert.match(p.headers.get('content-type') ?? '', /json/);
  const fp = path.basename(f.url).split('.')[0];
  for (const name of [`${fp}.film.json`, 'x.film.jpg', `${'0'.repeat(24)}.film.jpg`, `..%2F..%2Fedit.json`, `${fp}.film.jpg.tmp`]) {
    assert.equal((await fetch(`${base}/api/timeline/file/${name}`)).status, 404, name);
  }
});
await check('bad requests', async () => {
  assert.equal((await ask(both(['raw/a.mov']), 'bad name')).code, 400);
  assert.equal((await ask(both(['raw/a.mov']), '.state')).code, 400);
  assert.equal((await ask('raw/a.mov')).code, 400);
  assert.equal((await ask([{film: true}])).code, 400);
  assert.equal((await ask(Array.from({length: 501}, () => ({src: 'raw/a.mov'})))).code, 400);
  const other = await ask(both(['raw/a.mov']), 'no-such-project');
  assert.equal(other.code, 200);
  assert.equal(other.body.sources['raw/a.mov'].status, 'missing');
});

// ---------- the editor's math, from the component itself ----------
const esbuild = await import('esbuild');
const bundled = path.join(sandbox, 'timeline-media.mjs');
await esbuild.build({
  entryPoints: [path.join(STUDIO, 'src/components/TimelineMedia.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundled,
  jsx: 'automatic',
  loader: {'.css': 'empty'},
  define: {'process.env.NODE_ENV': '"production"'},
  logLevel: 'error',
});
const ui = (await import(pathToFileURL(bundled).href)) as typeof import('../src/components/TimelineMedia.tsx');

await check('editor: nearest cell', () => {
  const times = [0, 0.1, 0.2, 0.3];
  assert.deepEqual([-1, 0.04, 0.06, 0.14, 0.16, 0.3, 9].map((t) => ui.nearestCell(times, t)), [0, 0, 1, 1, 2, 3, 3]);
  assert.equal(ui.nearestCell([], 1), 0);
  assert.equal(ui.nearestCell([0.2, 0.4], 0.3), 0);
});
await check('editor: filmstrip tiles on the real sprite', () => {
  const f = film(S['raw/a.mov']);
  const img = imgs.a;
  assert.ok(img, 'no sprite');
  const clip: Clip = {id: 'x', src: 'raw/a.mov', in: 0.4, out: 2.8};
  const distinct: number[] = [];
  for (const pps of [40, 120, 480]) {
    const width = (T.clipFrames(clip, 30) / 30) * pps;
    const height = 47;
    const {tiles, size} = ui.filmTiles({inS: clip.in, speed: 1, pps, width, height, film: f});
    const scale = size[0] / img.w;
    near(size[1], img.h * scale, 1e-6, 'sprite height');
    near(tiles[tiles.length - 1].left + tiles[tiles.length - 1].width, width, 1e-6, 'tiles end');
    for (const [i, t] of tiles.entries()) {
      near(t.time, clip.in + ((i + 0.5) * t.width) / pps, 1e-9, `tile ${i} time`);
      assert.ok(f.cellW * scale >= t.width - 1e-6 && f.cellH * scale >= height - 1e-6, 'cell does not cover its tile');
      assert.ok(Math.abs(f.times[t.cell] - t.time) <= f.step / 2 + 1e-9, `tile ${i}: cell at ${f.times[t.cell]} for ${t.time}`);
      // The sprite pixel under the tile's middle, through its background offset: inside its cell, and the
      // source's colour at the tile's time.
      const sx = (t.width / 2 - t.bx) / scale;
      const sy = (height / 2 - t.by) / scale;
      assert.equal(Math.floor(sy / (f.cellH + f.pad)) * f.cols + Math.floor(sx / (f.cellW + f.pad)), t.cell, `tile ${i}: offset lands on another cell`);
      if (!nearCut(RGB_SEGS, t.time, f.step)) assert.equal(colourOf(img, sx, sy), colourAt(RGB_SEGS, t.time), `tile ${i} at ${t.time.toFixed(2)} s`);
    }
    distinct.push(new Set(tiles.map((t) => t.cell)).size);
  }
  assert.ok(distinct[0] >= 2 && distinct[1] > distinct[0] && distinct[2] > distinct[1], `distinct frames by zoom: ${distinct}`);
  const fast = ui.filmTiles({inS: 0, speed: 2, pps: 100, width: 150, height: 47, film: f});
  near(fast.tiles[1].time - fast.tiles[0].time, (2 * fast.tiles[0].width) / 100, 1e-9, 'speed 2 tile spacing');
  return `distinct frames at 40/120/480 px/s: ${distinct.join('/')}`;
});
await check('editor: waveform bars', async () => {
  const p = peaksOf(S['raw/a.mov']);
  const data = await peakData(p);
  const bars = (d: string) => [...d.matchAll(/M([\d.]+) ([\d.]+)v([\d.]+)/g)].map((m) => ({x: Number(m[1]), h: Number(m[3])}));
  const hAt = (bs: {x: number; h: number}[], a: number, b: number) => {
    const hs = bs.filter((v) => v.x >= a && v.x < b).map((v) => v.h).sort((x, y) => x - y);
    assert.ok(hs.length, `no bars in ${a}–${b} px`);
    return hs[hs.length >> 1];
  };
  const tall = (db: number) => ((db + 60) / 60) * 92;
  const draw = (c: Partial<Clip>, width: number) => ui.waveBars({clip: {id: 'w', src: 'raw/a.mov', in: 0, out: 3, ...c}, fps: 30, pps: 100, width, data, rate: p.rate, floorDb: p.floorDb});
  const whole = draw({}, 300);
  const wb = bars(whole.bars);
  assert.ok(wb.every((b) => b.x >= 99), 'bars in the silent first second');
  near(hAt(wb, 110, 190), tall(-6.02), 1.5, '-6 dB bars');
  near(hAt(wb, 210, 290), tall(-26.02), 1.5, '-26 dB bars');
  assert.deepEqual([whole.hot, whole.shade, whole.line], ['', '', '']);
  // Trimmed to 1.2–2.6 s at speed 2: 0.7 s on the timeline, source 2.0 s at 40 px.
  const fast = bars(draw({in: 1.2, out: 2.6, speed: 2}, 70).bars);
  near(hAt(fast, 0, 36), tall(-6.02), 1.5, 'fast, before 2 s');
  near(hAt(fast, 44, 70), tall(-26.02), 1.5, 'fast, after 2 s');
  // Volume 2: the -6 dB second reaches full scale (hot), the -26 dB second is drawn 6 dB taller.
  const loud = draw({volume: 2}, 300);
  assert.ok(bars(loud.hot).length > 40 && bars(loud.hot).every((b) => b.x >= 99 && b.x < 201), 'hot bars');
  near(hAt(bars(loud.bars), 210, 290), tall(-26.02 + 6.02), 1.5, 'volume 2');
  // A 1 s fade in from 1 s: halfway (gain 0.5, -6 dB) the bars are 6 dB shorter, and the envelope shows.
  const fade = draw({in: 1, out: 3, fadeIn: 1}, 200);
  const fb = bars(fade.bars);
  near(hAt(fb, 48, 52), tall(-6.02 - 6.02), 2, 'mid fade');
  assert.ok(hAt(fb, 0, 10) < hAt(fb, 40, 60) && hAt(fb, 40, 60) < hAt(fb, 80, 98), 'fade does not rise');
  assert.ok(fade.shade && fade.line, 'no envelope for a fade');
  assert.deepEqual(draw({muted: true}, 300), whole, 'muted changes the drawing');
  return `${wb.length} bars, ${bars(loud.hot).length} hot at volume 2`;
});

// ---------- the cache cap (last: it empties the cache) ----------
await check('cache cap: least recently used out', async () => {
  video('raw/m.mov', [['red', 1]]);
  video('raw/n.mov', [['lime', 1]]);
  process.env.STUDIO_TIMELINE_CACHE_MB = '0.001';
  const before = await stats();
  const m = film((await settle([{src: 'raw/m.mov', film: true}]))['raw/m.mov']);
  film((await settle([{src: 'raw/n.mov', film: true}]))['raw/n.mov']);
  const s = await stats();
  assert.ok(s.cache.evicted > before.cache.evicted, 'nothing evicted');
  assert.ok(s.cache.files <= 2, `${s.cache.files} files kept`);
  assert.equal(fs.readdirSync(CACHE).filter((n) => !n.includes('.tmp')).length, s.cache.files, 'disk and index disagree');
  assert.equal((await fetch(base + m.url)).status, 404, 'an evicted sprite is served');
  // Asked again, an evicted source is made again at the same address.
  const again = film((await settle([{src: 'raw/m.mov', film: true}]))['raw/m.mov']);
  assert.equal(again.url, m.url);
  assert.equal((await fetch(base + again.url)).status, 200);
  process.env.STUDIO_TIMELINE_CACHE_MB = '256';
  return `${s.cache.evicted - before.cache.evicted} evicted, ${s.cache.files} files, ${s.cache.bytes} bytes`;
});
server.close();

await check('cache start: half filmstrips and old temp files go', () => {
  // A cache left by a process that stopped mid-write, opened by a fresh Studio (a child process).
  const dir2 = path.join(sandbox, 'cache2');
  fs.mkdirSync(dir2);
  const [lone, pair] = ['a'.repeat(24), 'b'.repeat(24)];
  const put = (name: string, ageMs = 0) => {
    fs.writeFileSync(path.join(dir2, name), '{}');
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(path.join(dir2, name), t, t);
  };
  put(`${lone}.film.json`); // its sprite is gone
  put(`${pair}.film.jpg`);
  put(`${pair}.film.json`);
  put(`${pair}.peaks.json.1-dead.tmp`, 2 * 3600_000); // a job that died two hours ago
  put(`${pair}.peaks.json.2-live.tmp`); // a job running now
  const mod = pathToFileURL(path.join(STUDIO, 'server/timelineMedia.ts')).href;
  const code = `const express = (await import('express')).default; const tm = await import(${JSON.stringify(mod)});
    const app = express(); tm.registerTimelineMedia(app);
    const s = app.listen(0, '127.0.0.1', async () => {
      const r = await fetch('http://127.0.0.1:' + s.address().port + '/api/timeline/x/status', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"items":[]}'});
      process.stdout.write(String(r.status)); process.exit(0);
    });`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {cwd: STUDIO, env: {...process.env, STUDIO_TIMELINE_CACHE: dir2}}).toString();
  assert.equal(out, '200');
  assert.deepEqual(fs.readdirSync(dir2).sort(), [`${pair}.film.jpg`, `${pair}.film.json`, `${pair}.peaks.json.2-live.tmp`]);
});

// ---------- the model ----------
const clip0: Clip = {id: 'c', src: 'raw/a.mov', in: 0, out: 2};
await check('model: clip gain', () => {
  assert.equal(T.clipGainAt(clip0, 30, 1), 1);
  const v: Clip = {...clip0, volume: 0.5, fadeIn: 0.5, fadeOut: 1};
  near(T.clipGainAt(v, 30, 0.25), 0.25, 1e-9, 'mid fade in');
  near(T.clipGainAt(v, 30, 0.75), 0.5, 1e-9, 'flat');
  near(T.clipGainAt(v, 30, 1.5), 0.25, 1e-9, 'mid fade out');
  assert.equal(T.clipGainAt(v, 30, -0.01), 0);
  assert.equal(T.clipGainAt(v, 30, 2.01), 0);
  near(T.clipGainAt({...clip0, out: 1, fadeIn: 1, fadeOut: 1}, 30, 0.5), 0.25, 1e-9, 'overlapping fades multiply');
  near(T.clipGainAt({...clip0, out: 4, speed: 2, fadeOut: 0.5}, 30, 1.75), 0.5, 1e-9, 'fades in output seconds');
  near(T.clipGain(v, 30, 0), T.clipGainAt(v, 30, 0.5 / 30), 1e-12, 'frame 0');
  assert.equal(T.clipGain(v, 30, 60), 0);
  assert.equal(T.clipGain(v, 30, -1), 0);
  assert.deepEqual([5, -1, NaN, 1.5].map((x) => T.clipVolume({...clip0, volume: x})), [2, 0, 1, 1.5]);
  assert.deepEqual([T.clipHasGain(clip0), T.clipHasGain({...clip0, volume: 1, fadeIn: 0}), T.clipHasGain({...clip0, fadeOut: 0.1}), T.clipHasGain({...clip0, volume: 0})], [false, false, true, true]);
});
await check('model: normalize and clamp', () => {
  const clean = {...T.emptyEdit(), clips: [{...clip0, volume: 0.25, fadeIn: 0.5, fadeOut: 0.5}]};
  const r0 = normalizeEdit(clean);
  assert.equal(r0.edit, clean, 'a clean doc came back changed');
  assert.deepEqual(r0.warnings, []);
  const messy = {
    ...T.emptyEdit(),
    clips: [
      {...clip0, id: 'a', volume: 3, fadeIn: -1, fadeOut: '0.5'},
      {...clip0, id: 'b', volume: 'loud', fadeIn: null},
      {...clip0, id: 'c', volume: 0},
    ],
  };
  const copy = structuredClone(messy);
  const r = normalizeEdit(messy);
  assert.deepEqual(messy, copy, 'the input was changed');
  const [a, b, c] = r.edit.clips;
  assert.deepEqual([a.volume, a.fadeIn, a.fadeOut], [2, 0, 0.5]);
  assert.ok(!('volume' in b) && !('fadeIn' in b), JSON.stringify(b));
  assert.equal(c.volume, 0);
  assert.deepEqual(r.warnings.filter((w) => /volume|fade/.test(w)), [
    'clip a: "volume" was 3; set to 2',
    'clip a: "fadeIn" was -1; set to 0',
    'clip a: "fadeOut" was "0.5"; read as 0.5',
    'clip b: "volume" was "loud"; left out (full volume)',
    'clip b: "fadeIn" was null; left out (no fade)',
  ]);
  validate(r.edit);
});
await check('model: split and duplicate', () => {
  const doc: EditDoc = {...T.emptyEdit(), texts: [], clips: [{...clip0, volume: 0.5, fadeIn: 0.3, fadeOut: 0.4}]};
  const s = splitClip(doc, 'c', 30, 'c2', (t) => `${t.id}-2`);
  assert.deepEqual(s.clips, [
    {id: 'c', src: 'raw/a.mov', in: 0, out: 1, volume: 0.5, fadeIn: 0.3},
    {id: 'c2', src: 'raw/a.mov', in: 1, out: 2, volume: 0.5, fadeOut: 0.4},
  ]);
  // The halves play as the whole did: the same gain on every frame.
  const whole = Array.from({length: 60}, (_, f) => T.clipGain(doc.clips[0], 30, f));
  const halves = clipSpans(s).flatMap(({clip, len}) => Array.from({length: len}, (_, f) => T.clipGain(clip, 30, f)));
  const off = whole.map((g, f) => Math.abs(g - halves[f])).reduce((x, y) => Math.max(x, y), 0);
  assert.ok(off < 1e-9, `split changes the gain by up to ${off}`);
  const d = duplicateClip(doc, 'c', 'c3', (t) => `${t.id}-3`);
  const dup = d.clips.find((c) => c.id === 'c3');
  assert.deepEqual(dup && [dup.volume, dup.fadeIn, dup.fadeOut], [0.5, 0.3, 0.4]);
  validate(s);
  validate(d);
});

// ---------- a render ----------
async function renderCheck() {
  const name = 'render: gain curve, speed, mute';
  if (!RENDER) return skip(name, '--no-render');
  const {browserOpts, renderUrls, serveVideos} = await import('./render-lib.ts');
  if (!fs.existsSync(browserOpts.browserExecutable)) return skip(name, `no Chrome at ${browserOpts.browserExecutable}`);
  const free = fs.statfsSync(os.tmpdir());
  if (free.bavail * free.bsize < 1024 * MB) return skip(name, 'less than 1 GB free (a bundle is ~45 MB)');
  await check(name, async () => {
    video('raw/tone.mov', [['blue', 4]], {size: '108x192', audio: [{expr: tone([[0, 4, -12]])}]});
    const edit: EditDoc = {
      ...T.emptyEdit(),
      width: 108,
      height: 192,
      texts: [],
      clips: [
        {id: 'fades', src: 'raw/tone.mov', in: 0, out: 1.5, volume: 0.5, fadeIn: 0.5, fadeOut: 0.5}, // frames 0–44
        {id: 'double', src: 'raw/tone.mov', in: 0.5, out: 1.5, volume: 2}, // 45–74
        {id: 'muted', src: 'raw/tone.mov', in: 0, out: 0.5, muted: true}, // 75–89
        {id: 'fast', src: 'raw/tone.mov', in: 0, out: 2, speed: 2, fadeOut: 0.5}, // 90–119: fade over 15 frames
      ],
    };
    validate(edit);
    const {renderMedia, selectComposition} = await import('@remotion/renderer');
    const {cachedBundle} = await import('../server/bundle.ts');
    const started = Date.now();
    const serveUrl = await cachedBundle(STUDIO);
    const media = await serveVideos(VIDEOS);
    const out = path.join(sandbox, 'render.mp4');
    try {
      const inputProps = {edit, urls: await renderUrls(VIDEOS, P, edit, media.origin)};
      const composition = await selectComposition({serveUrl, id: 'Vlog', inputProps, ...browserOpts, logLevel: 'error'});
      await renderMedia({composition, serveUrl, codec: 'h264', outputLocation: out, inputProps, ...browserOpts, logLevel: 'error'});
    } finally {
      media.close();
    }
    const SR = 24000;
    const pcm = ffmpeg(['-i', out, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', 'pipe:1']);
    const per = SR / 30;
    const rms = (f0: number, f1: number) => {
      let sum = 0;
      const a = Math.round(f0 * per);
      const b = Math.min(pcm.length / 4, Math.round(f1 * per));
      for (let i = a; i < b; i++) sum += pcm.readFloatLE(i * 4) ** 2;
      return Math.sqrt(sum / Math.max(1, b - a));
    };
    // What the preview plays on each frame: clipGain of the clip under it (0 when muted).
    const gains: number[] = [];
    for (const {clip, len} of clipSpans(edit)) for (let f = 0; f < len; f++) gains.push(clip.muted ? 0 : T.clipGain(clip, 30, f));
    assert.equal(gains.length, 120);
    const ref = 10 ** (-12 / 20) / Math.SQRT2; // the tone's RMS at gain 1
    const expect = (f0: number, f1: number) => ref * Math.sqrt(gains.slice(f0, f1).reduce((a, g) => a + g * g, 0) / (f1 - f0));
    const db = (x: number) => 20 * Math.log10(x);
    const rows: string[] = [];
    const bad: string[] = [];
    // Windows of 3 frames: the flat parts, the middle of each fade, volume 2, mute.
    for (const [label, f] of [['fade in', 7], ['flat 50%', 22], ['fade out', 37], ['volume 2', 60], ['speed 2', 97], ['speed 2 fade', 112]] as const) {
      const got = rms(f - 1, f + 2);
      const want = expect(f - 1, f + 2);
      rows.push(`${label} ${db(got / ref).toFixed(1)}/${db(want / ref).toFixed(1)} dB`);
      if (Math.abs(db(got / want)) > 1) bad.push(`${label} (frame ${f}): ${db(got / ref).toFixed(2)} dB, want ${db(want / ref).toFixed(2)} dB`);
    }
    // Every frame of loud enough sound, away from the cuts: within 2 dB of the preview's gain.
    const spans = clipSpans(edit);
    for (let f = 0; f < 120; f++) {
      const sp = spans.find((x) => f >= x.from && f < x.from + x.len)!;
      if (f - sp.from < 1 || sp.from + sp.len - f <= 1 || gains[f] < 0.2) continue;
      const d = db(rms(f, f + 1) / (ref * gains[f]));
      if (Math.abs(d) > 2) bad.push(`frame ${f} (${sp.clip.id}): ${d.toFixed(2)} dB off`);
    }
    const mutedRms = rms(76, 89);
    if (mutedRms > 1e-3) bad.push(`muted frames at ${db(mutedRms).toFixed(1)} dBFS`);
    assert.deepEqual(bad, [], rows.join(', '));
    return `${((Date.now() - started) / 1000).toFixed(0)} s; ${rows.join(', ')}; muted ${mutedRms ? db(mutedRms).toFixed(0) : '-inf'} dBFS`;
  });
}
await renderCheck();

console.log(`\n${passed} passed, ${failed} failed`);
if (KEEP) console.log(`kept ${sandbox}`);
else fs.rmSync(sandbox, {recursive: true, force: true});
process.exit(failed ? 1 : 0);
