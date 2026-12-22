// Open the real editor on a small practice project, painted here and kept in a new temporary library.
// Nothing is deleted on exit, so an export made while practicing is still there afterwards.
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import {createServer, type AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import type {EditDoc, IdeasDoc} from '../shared/types.ts';

const PROJECT = 'follow-the-light';
// Painted at half size, then scaled up by FFmpeg. The shapes are soft enough and it starts sooner.
const WIDTH = 270;
const HEIGHT = 480;
const FPS = 30;
const SECONDS = 4;

const INK = 0x17142f;
const NIGHT = 0x0d0b1c;
const DUSK = 0x33204a;
const PLUM = 0x5a2f6b;
const ROSE = 0xa64f63;
const CORAL = 0xe8694f;
const AMBER = 0xffc069;
const CREAM = 0xfff1d6;
const TEAL = 0x1f7f8c;

// A shot sets up a frame, then a column of it, then returns each pixel as 0xRRGGBB.
type Shot = (frame: number) => (x: number) => (y: number) => number;
type Source = {name: string; shot: Shot; pitch: number};

// An amount outside 0 to 1 is all one color. A distance in pixels therefore gives a smooth edge.
function mix(from: number, to: number, amount: number): number {
  if (amount <= 0) return from;
  if (amount >= 1) return to;
  const channel = (shift: number): number => {
    const start = from >> shift & 255;
    return Math.round(start + ((to >> shift & 255) - start) * amount) << shift;
  };
  return channel(16) | channel(8) | channel(0);
}

function distance(x: number, y: number, centerX: number, centerY: number): number {
  return Math.sqrt((x - centerX) ** 2 + (y - centerY) ** 2);
}

// The same value every time for a seed, so a building keeps its height and windows as it passes.
function random(seed: number): number {
  const value = Math.sin(seed * 127.1) * 43758.5453;
  return value - Math.floor(value);
}

// One round light runs through every shot.
function light(under: number, reach: number, radius: number, glow: number): number {
  return mix(mix(under, AMBER, glow * (1 - (reach - radius) / 110)), CREAM, radius - reach);
}

const sunrise: Shot = frame => x => {
  const far = 312 + 20 * Math.sin((x + frame * 0.4) / 36);
  const middle = 368 + 26 * Math.sin((x + frame * 1.2) / 52 + 2);
  const near = 428 + 18 * Math.sin((x + frame * 2.4) / 40 + 4);
  return y => {
    const sky = mix(mix(PLUM, CORAL, (y - 90) / 170), AMBER, (y - 230) / 110);
    const sun = light(sky, distance(x, y, 155, 350 - frame * 1.1), 40, 0.6);
    return mix(mix(mix(sun, ROSE, y - far), PLUM, y - middle), INK, y - near);
  };
};

const ribbons: Shot = frame => {
  const colors = [PLUM, CORAL, TEAL, INK];
  const orbX = 135 + 70 * Math.cos(frame / 24);
  const orbY = 222 + 30 * Math.sin(frame / 24);
  return x => {
    const wave = 26 * Math.sin((x + frame * 2) / 44) + 12 * Math.sin((x - frame * 3) / 21) + frame * 1.5;
    return y => {
      const band = Math.floor((y + wave) / 60);
      const depth = y + wave - band * 60;
      // Each ribbon lies in the shadow of the one above it.
      const ribbon = mix(mix(colors[band & 3], INK, 0.5), colors[band & 3], depth / 26);
      return light(mix(colors[band - 1 & 3], ribbon, depth), distance(x, y, orbX, orbY), 30, 0.25);
    };
  };
};

const night: Shot = frame => x => {
  const street = x + frame;
  const roof = Math.round(340 + 80 * random(Math.floor(street / 36)));
  const distantRoof = 290 + 60 * random(90 + Math.floor((x + frame / 2) / 23));
  const pane = Math.abs(street % 9 - 4) < 3;
  const star = Math.floor(270 * random(200 + x));
  const twinkle = random(600 + x) < 0.4 ? 0.6 + 0.4 * Math.sin(frame / 8 + x) : 0;
  return y => {
    if (y >= roof) {
      const glass = pane && Math.abs((y - roof) % 13 - 7) < 3;
      const lit = glass && random(Math.floor(street / 9) * 31 + Math.floor((y - roof) / 13)) > 0.6;
      return lit ? AMBER : NIGHT;
    }
    if (y >= distantRoof) return DUSK;
    const sky = mix(mix(INK, PLUM, (y - 110) / 260), CREAM, y === star ? twinkle : 0);
    return light(sky, distance(x, y, 222 - frame * 0.6, 78 - frame * 0.1), 22, 0.3);
  };
};

const ripples: Shot = frame => x => y => {
  const reach = distance(x, y, 135 + 20 * Math.sin(frame / 30), 210);
  const wave = Math.sin(reach / 8 - frame / 4);
  const water = mix(mix(TEAL, INK, (y - 40) / 460), CREAM, wave * 0.4 * (1 - reach / 330));
  return light(water, reach + wave * 3, 34, 0.35);
};

// Even pitches start each note at zero, without a click.
const sources: Source[] = [
  {name: 'sunrise', shot: sunrise, pitch: 220},
  {name: 'ribbons', shot: ribbons, pitch: 294},
  {name: 'night', shot: night, pitch: 196},
  {name: 'ripples', shot: ripples, pitch: 262}, // left out of the cut, ready to add
];

function* frames(shot: Shot): Generator<Buffer> {
  for (let frame = 0; frame < FPS * SECONDS; frame++) {
    const pixels = Buffer.allocUnsafe(WIDTH * HEIGHT * 3);
    const column = shot(frame);
    for (let x = 0; x < WIDTH; x++) {
      const paint = column(x);
      for (let y = 0; y < HEIGHT; y++) {
        const color = paint(y);
        const at = (y * WIDTH + x) * 3;
        pixels[at] = color >> 16;
        pixels[at + 1] = color >> 8 & 255;
        pixels[at + 2] = color & 255;
      }
    }
    yield pixels;
  }
}

async function film({name, shot, pitch}: Source, raw: string): Promise<void> {
  // Two quiet plucked notes a second, so the waveform has a shape to trim and mute against.
  const tone = `aevalsrc=0.06*(sin(2*PI*${pitch}*t)+sin(3*PI*${pitch}*t))*exp(-4*(2*t-floor(2*t))):s=48000:d=${SECONDS}`;
  const encoder = spawn('ffmpeg', [
    '-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', WIDTH + 'x' + HEIGHT, '-framerate', String(FPS), '-i', 'pipe:0',
    '-f', 'lavfi', '-i', tone,
    '-vf', `scale=${WIDTH * 2}:${HEIGHT * 2}:flags=lanczos:out_color_matrix=bt709,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '15', // close keyframes keep scrubbing quick
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', path.join(raw, name + '.mp4'),
  ], {stdio: ['pipe', 'ignore', 'pipe']});
  let problem = '';
  encoder.stderr.setEncoding('utf8').on('data', (text: string) => { problem += text; });
  const painted = pipeline(frames(shot), encoder.stdin);
  // If FFmpeg stops early the pipe breaks too. FFmpeg's own message is the useful one.
  const [[code]] = await Promise.all([once(encoder, 'close'), painted.catch(() => {})]);
  if (code !== 0) throw new Error(problem.trim() || 'FFmpeg exited with ' + code);
  await painted;
}

const cut: EditDoc = {
  version: 2,
  fps: FPS,
  width: 1080,
  height: 1920,
  style: 'serif',
  clips: [
    {id: 'c1', src: 'raw/sunrise.mp4', in: 0.3, out: 3.7, fadeIn: 0.4},
    {id: 'c2', src: 'raw/ribbons.mp4', in: 0.2, out: 3.2},
    {id: 'c3', src: 'raw/night.mp4', in: 0.4, out: 3.9, fadeOut: 0.8},
  ],
  texts: [
    {id: 'c2.caption', kind: 'caption', clip: 'c2', text: 'let the *color*\ndo the talking'},
    {id: 'c3.label', kind: 'label', clip: 'c3', dur: 1.8, time: '11:48 pm', text: 'one last look'},
    {id: 'title', kind: 'title', dur: 2.4, text: 'follow\nthe light', sub: 'a small practice cut', y: 0.14},
    {id: 'end', kind: 'end', dur: 1.5, text: 'now make it yours'},
  ],
  notes: 'Practice project. Trim, reword and rearrange anything.',
};
const [opening, middle, closing] = cut.clips;
const earlierCut: EditDoc = {
  ...cut,
  clips: [{...middle, out: 3.8}, opening, closing],
  texts: cut.texts.map(text => text.id === 'title' ? {...text, text: 'morning\nto midnight'} : text),
};
const board: IdeasDoc = {version: 1, ideas: [{
  id: PROJECT,
  title: 'Follow the light',
  pillar: 'practice',
  template: 'Three shots, one mood',
  hook: 'The sun lifts as the title lands',
  status: 'editing',
  script: 'Open on the sunrise.\nLet color carry the middle.\nEnd on a quiet skyline.',
  shots: [
    {text: 'Sunrise over the hills', done: true},
    {text: 'Ribbons of color', done: true},
    {text: 'City lights at night', done: true},
    {text: 'Try the ripples as a cutaway', done: false},
  ],
  project: 'videos/' + PROJECT,
  created: new Date().toISOString().slice(0, 10),
}]};

const save = (file: string, value: EditDoc | IdeasDoc): Promise<void> => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const {port} = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  return port === 4317 ? freePort() : port;
}

if (!existsSync(path.join(import.meta.dirname, '../node_modules/vite'))) fail('Run npm ci first, then npm run demo.');
for (const tool of ['ffmpeg', 'ffprobe']) {
  if (spawnSync(tool, ['-version'], {stdio: 'ignore'}).status !== 0) {
    fail(`The demo needs ${tool}. Install FFmpeg, check that "${tool} -version" works in this terminal, then run npm run demo again.`);
  }
}

console.log('Painting four short shots for the practice project.');
const library = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-demo-'));
const project = path.join(library, 'videos', PROJECT);
const history = path.join(project, '.studio', 'history');
const raw = path.join(project, 'raw');
await fs.mkdir(history, {recursive: true});
await fs.mkdir(raw);
await Promise.all(sources.map(source => film(source, raw)))
  .catch((error: Error) => fail('FFmpeg could not make the practice footage. ' + error.message));
await save(path.join(history, `edit-${Date.now() - 15 * 60_000}.json`), earlierCut);
await save(path.join(project, 'edit.json'), cut);
await save(path.join(library, 'videos', 'ideas.json'), board);

// The server reads these as it loads. Replace every one, so a shell set up for a real library stays out of this.
Object.assign(process.env, {
  STUDIO_REPO: library,
  STUDIO_PORT: String(await freePort()),
  STUDIO_STATE: path.join(library, '.state'),
  STUDIO_TIMELINE_CACHE: path.join(library, '.state', 'timeline-media'),
  STUDIO_CHAT_STUB: '1',
});
console.log(`Practice project in ${project}
This folder is temporary and your system may clear it. Copy anything you want to keep to another folder.
Chat is simulated. Its replies are canned and no model is called.
Open the address below to start. Press Ctrl+C here to stop.
`);
await import('../server/index.ts');
