// Parity stills: the same frames rendered by the frozen version 1 Studio (from each project's
// .studio/edit.v1.json) and by this Studio (from the migrated edit.json), compared pixel for pixel
// with ffmpeg framemd5. Any difference blocks the cut-over.
// Frames per project: each text's first frame and the 8 after it (the pop, rise or fade-in), its last
// frame and the one after it, the first and last 4 frames of the title and end-card fades, every frame
// of a title's sub typing on and each blink of its cursor, a popup's cursor, click and close, every
// clip's first frame, and the frames around each blur box switching on or off.
//
// Two things make renders repeatable, so a difference means the code differs (--control renders
// version 1 on both sides to show the test itself is stable):
// - CPU rasterization: the default GPU path draws large text with +-1/255 noise from run to run.
// - One page per side: with several pages, the order they ask the video decoder for frames varies,
//   and a 29.97 fps clip asked for a frame on an exact boundary can get either neighbour.
// Any differing frame fails the run. It is then rendered once more on both sides, only to say more:
// whether the difference came back, and which side's own two renders differ (a side that changed
// between its renders decoded a video frame differently once; a difference that comes back, or a
// change on the new side alone, is for a person to look at). --control has no second render.
//
// Usage: node scripts/stills.ts --videos <dir> [--v1 <dir>] [--out <dir>] [--projects a,b] [--parallel 2] [--keep]
//   --videos    a videos/ folder already migrated by migrate-texts.ts (a sandbox, never the live one)
//   --v1        the frozen version 1 studio/ (default: <videos>/../studio-v1)
//   --out       where the stills go (default: <videos>/../checks/stills-<time>); identical pairs are
//               deleted unless --keep
//   --parallel  projects rendered at once (default 1; each renders its two sides in turn, one page each)
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openBrowser, renderFrames, selectComposition} from '@remotion/renderer';
import {clipSpans} from '../shared/texts.ts';
import {boxOn, type EditDoc, type EditDocV1} from '../shared/types.ts';
import {browserOpts, bundleOf, pool, renderUrls, serveVideos} from './render-lib.ts';
import {v1Texts} from './v1-windows.ts';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
if (!opt('--videos')) throw new Error('usage: node scripts/stills.ts --videos <sandbox>/videos [--v1 <dir>] [--projects a,b]');
const videos = path.resolve(opt('--videos')!);
const v1Dir = path.resolve(opt('--v1') ?? path.join(videos, '../studio-v1'));
const out = path.resolve(opt('--out') ?? path.join(videos, `../checks/stills-${new Date().toISOString().replace(/[:.]/g, '-')}`));
const parallel = Number(opt('--parallel') ?? 1);
const keep = args.includes('--keep');
const only = opt('--projects')?.split(',');
// v2's types.ts keeps the v1 shape (EditDocV1) too, so the v1 Studio is the one without shared/texts.ts.
if (!fs.readFileSync(path.join(v1Dir, 'shared/types.ts'), 'utf8').includes('version: 1;') || fs.existsSync(path.join(v1Dir, 'shared/texts.ts'))) {
  throw new Error(`${v1Dir} is not the version 1 Studio`);
}

const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const projects = fs
  .readdirSync(videos)
  .filter((n) => fs.existsSync(path.join(videos, n, '.studio/edit.v1.json')) && readJson(path.join(videos, n, 'edit.json')).version === 2)
  .filter((n) => !only || only.includes(n))
  .sort();
if (!projects.length) throw new Error(`no migrated projects (edit.json v2 + .studio/edit.v1.json) in ${videos}`);

const graphemes = (s: string) => Array.from(new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(s)).length;

function framesFor(v1: EditDocV1): number[] {
  const spans = clipSpans(v1);
  const total = spans.reduce((n, s) => n + s.len, 0);
  const set = new Set<number>();
  const add = (f: number) => f >= 0 && f < total && set.add(f);
  const fps = v1.fps;
  for (const t of v1Texts(v1)) {
    if (!t.len) continue;
    for (let i = 0; i <= 8; i++) add(t.from + i);
    add(t.from + t.len - 1);
    add(t.from + t.len);
    if (t.kind === 'title' || t.kind === 'end') for (let i = 0; i < 4; i++) add(t.from + t.len - 1 - i);
    if (t.kind === 'title') {
      // The sub types on one character (grapheme) per round(0.035 fps) frames from round(0.2 fps)
      // (remotion/text.tsx), and the cursor blinks every half second.
      const start = Math.round(0.2 * fps);
      const per = Math.max(1, Math.round(0.035 * fps));
      const n = graphemes(t.words.sub ?? '');
      for (let f = start; f <= start + (n + 2) * per && f < t.len; f++) add(t.from + f);
      for (let k = 1; (k * fps) / 2 < t.len; k++) {
        const f = Math.ceil((k * fps) / 2);
        add(t.from + f - 1);
        add(t.from + f);
      }
    }
    if (t.kind === 'popup') {
      // The cursor sets off, the button goes down, the dialog closes and the cursor fades (Popup.tsx).
      const click = Math.max(8, t.len - Math.round(0.4 * fps));
      const close = click + 4;
      const t0 = Math.min(Math.round(0.3 * fps), Math.max(0, click - 14));
      // The glide runs from t0 to click - 3 with an easing: its quarter points and middle, besides its
      // ends (where any easing gives 0 and 1), catch a change to the easing or to where it goes.
      const glide = [1, 2, 3].map((q) => t0 + Math.round(((click - 3 - t0) * q) / 4));
      for (const f of [t0 - 1, t0, t0 + 1, ...glide, click - 4, click - 3, click - 1, click, click + 1, close - 1, close, close + 1, close + 2, close + 4, close + 6]) {
        if (f >= 0 && f < t.len) add(t.from + f);
      }
    }
  }
  // Each frame a blur box switches on or off (and either side), as the composition decides it: the
  // source time in + (frame / fps) * speed against the box's from and to.
  for (const s of spans) {
    add(s.from);
    const c = s.clip;
    const speed = c.speed && c.speed > 0 ? c.speed : 1;
    for (const b of c.blur ?? []) {
      if (b.from == null && b.to == null) continue;
      let was: boolean | null = null;
      for (let f = 0; f < s.len; f++) {
        const on = boxOn(b, c.in + (f / fps) * speed);
        if (was !== null && on !== was) [f - 1, f, f + 1].forEach((g) => g < s.len && add(s.from + g));
        was = on;
      }
    }
  }
  return [...set].sort((a, b) => a - b);
}

// framemd5 of every PNG in a folder (one hash of the decoded pixels per file), by file name.
function md5s(dir: string): Map<string, string> {
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
  if (!names.length) return new Map();
  const text = execFileSync('ffmpeg', ['-v', 'error', '-pattern_type', 'glob', '-i', path.join(dir, '*.png'), '-f', 'framemd5', '-'], {encoding: 'utf8', maxBuffer: 16 << 20});
  const hashes = text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim());
  if (hashes.length !== names.length) throw new Error(`framemd5 gave ${hashes.length} hashes for ${names.length} files in ${dir}`);
  return new Map(names.map((n, i) => [n, hashes[i]]));
}

const rgb = (f: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {maxBuffer: 64 << 20});
function pixelDiff(a: string, b: string, width: number) {
  const x = rgb(a);
  const y = rgb(b);
  let n = 0;
  let max = 0;
  const box = {x0: Infinity, y0: Infinity, x1: -1, y1: -1};
  for (let i = 0; i < x.length; i += 3) {
    const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
    if (!d) continue;
    n++;
    max = Math.max(max, d);
    const p = i / 3;
    const px = p % width;
    const py = Math.floor(p / width);
    box.x0 = Math.min(box.x0, px);
    box.y0 = Math.min(box.y0, py);
    box.x1 = Math.max(box.x1, px);
    box.y1 = Math.max(box.y1, py);
  }
  return `${n} pixels differ (max ${max}/255) in x ${box.x0}–${box.x1}, y ${box.y0}–${box.y1}`;
}

const t0 = Date.now();
console.log(`stills: bundling ${v1Dir} and ${STUDIO}`);
// One at a time: two webpack builds at once in one process can leave a bundle that never loads.
const v1Url = await bundleOf(v1Dir);
const control = args.includes('--control');
const nextUrl = control ? v1Url : await bundleOf(STUDIO);
const media = await serveVideos(videos);
// Software GL: the default GPU path rasterizes large text with ±1/255 noise from one render to the
// next (a version 1 vs version 1 control run shows it), which would hide real differences.
const gl = (opt('--gl') ?? 'swangle') as 'swangle' | 'swiftshader' | 'angle';
const flags: Record<string, string | boolean> = args.includes('--gpu-raster') ? {} : {'disable-gpu-rasterization': true, 'num-raster-threads': '1'};
const browser = await openBrowser('chrome', {...browserOpts, chromiumOptions: {gl, flags}});
let same = 0;
let all = 0;
const failures: string[] = [];
const onBrowserLog = (l: {type: string; text: string}) => l.type === 'error' && console.log(`      browser: ${l.text.slice(0, 200)}`);
try {
  await pool(projects, parallel, async (name) => {
    const v1 = readJson(path.join(videos, name, '.studio/edit.v1.json')) as EditDocV1;
    const v2 = readJson(path.join(videos, name, 'edit.json')) as EditDoc;
    const urls = await renderUrls(videos, name, v2, media.origin);
    const frames = framesFor(v1);
    const sides = [
      {side: 'v1', serveUrl: v1Url, inputProps: {edit: v1, urls}},
      control ? {side: 'next', serveUrl: v1Url, inputProps: {edit: v1, urls}} : {side: 'next', serveUrl: nextUrl, inputProps: {edit: v2, urls}},
    ];
    const p0 = Date.now();
    const png = (frame: number) => `${String(frame).padStart(6, '0')}.png`;
    // Renders `list` on one side into <out>/<project>/<dir>. Each renderFrames call has its own media
    // server and decoder; concurrency 1 = one page.
    const render = async (sd: (typeof sides)[number], composition: Awaited<ReturnType<typeof selectComposition>>, list: number[], dir: string) => {
      fs.mkdirSync(path.join(out, name, dir), {recursive: true});
      await renderFrames({
        composition, serveUrl: sd.serveUrl, inputProps: sd.inputProps, frames: list, outputDir: null, imageFormat: 'png',
        onFrameBuffer: (buf, frame) => fs.writeFileSync(path.join(out, name, dir, png(frame)), buf),
        onStart: () => {}, onFrameUpdate: () => {},
        puppeteerInstance: browser, concurrency: 1, timeoutInMilliseconds: 120000, logLevel: 'error', onBrowserLog, ...browserOpts,
      });
    };
    // One side after the other: pages of two render calls loading at once timed out on a busy machine.
    const comps: Awaited<ReturnType<typeof selectComposition>>[] = [];
    for (const sd of sides) {
      const composition = await selectComposition({serveUrl: sd.serveUrl, id: 'Vlog', inputProps: sd.inputProps, puppeteerInstance: browser, timeoutInMilliseconds: 120000, logLevel: 'error', onBrowserLog, ...browserOpts});
      await render(sd, composition, frames, sd.side);
      comps.push(composition);
    }
    const meta = comps.map((c) => `${c.width}x${c.height} ${c.fps}fps ${c.durationInFrames}f`);
    if (meta[0] !== meta[1]) failures.push(`${name}: compositions differ (v1 ${meta[0]}, next ${meta[1]})`);
    const compare = (frame: number, da: string, db: string, ha: Map<string, string>, hb: Map<string, string>) => {
      const f = png(frame);
      const [pa, pb] = [path.join(out, name, da, f), path.join(out, name, db, f)];
      const same = !!ha.get(f) && ha.get(f) === hb.get(f);
      return {same, pa, pb, why: same ? '' : `${ha.get(f) && hb.get(f) ? pixelDiff(pa, pb, comps[0].width) : 'not rendered'} (${pa} vs ${pb})`};
    };
    const a = md5s(path.join(out, name, 'v1'));
    const b = md5s(path.join(out, name, 'next'));
    let ok = 0;
    const differ: {frame: number; why: string}[] = [];
    for (const frame of frames) {
      const c = compare(frame, 'v1', 'next', a, b);
      if (!c.same) differ.push({frame, why: c.why});
      else {
        ok++;
        if (!keep) {
          fs.rmSync(c.pa);
          fs.rmSync(c.pb);
        }
      }
    }
    // A frame that differs fails. Outside --control it is rendered once more on both sides, to report
    // whether the difference comes back and which side's two renders differ (round 8: diml-v4 frame
    // 257, a cut's first frame, came out one video frame off once, while the machine was deep in swap).
    // The first and second renders are kept.
    let repeat = 0;
    if (differ.length && !control) {
      const list = differ.map((d) => d.frame);
      for (const [i, sd] of sides.entries()) await render(sd, comps[i], list, `${sd.side}-again`);
      const a2 = md5s(path.join(out, name, 'v1-again'));
      const b2 = md5s(path.join(out, name, 'next-again'));
      for (const d of differ) {
        const c = compare(d.frame, 'v1-again', 'next-again', a2, b2);
        const f = png(d.frame);
        const moved = [a.get(f) !== a2.get(f) ? 'v1' : '', b.get(f) !== b2.get(f) ? 'next' : ''].filter(Boolean);
        const side = moved.length ? `changed between its two renders: ${moved.join(' and ')}` : 'neither side changed between its two renders';
        if (!c.same) repeat++;
        failures.push(`${name} frame ${d.frame}: ${d.why}; rendered again: ${c.same ? 'identical' : c.why}; ${side}`);
      }
    } else for (const d of differ) failures.push(`${name} frame ${d.frame}: ${d.why}`);
    same += ok;
    all += frames.length;
    console.log(`${ok === frames.length ? 'ok  ' : 'FAIL'}  ${name.padEnd(26)} ${ok}/${frames.length} frames pixel-identical (framemd5)${differ.length && !control ? ` (${repeat} of ${differ.length} differing again on a second render)` : ''}, ${meta[1]}, ${((Date.now() - p0) / 1000).toFixed(0)} s`);
  });
} finally {
  await browser.close({silent: true});
  media.close();
}
for (const f of failures) console.log(`      ${f}`);
console.log(`stills: ${failures.length ? 'FAILED' : 'passed'}, ${same}/${all} frames pixel-identical across ${projects.length} projects in ${((Date.now() - t0) / 60000).toFixed(1)} min${failures.length || keep ? `; stills in ${out}` : ''}`);
process.exit(failures.length ? 1 : 0);
