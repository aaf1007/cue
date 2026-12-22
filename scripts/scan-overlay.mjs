// Looks through every frame of an mp4 for the editor's overlay, which a render must never contain:
//   lines    thin straight lines in its outline colour (OUTLINE #18E0FF, cyan: the selection outline)
//            or its guide colour (GUIDE #FF3DD8, magenta: snap guides, the flash ring)
//   handles  the 7 px resize handles: small near-white squares with a cyan-tinted rim. The overlay
//            draws them only as a set of six (the corners and side middles of the selection), so a
//            frame has handles when two or more handle-like spots share a row or a column at least
//            40 px apart. A lone handle-like spot is natural (a sign's edge, a stage light), counted
//            and listed but not a handle.
// After h264 a thin line loses saturation, so colours are matched by hue, not exactly. Only thin lines
// count (the pixels 4 px to either side must not match), so a patch of sky is not a line, and only
// squares whose border is mostly cyan, whose core is bright and whose surroundings are mostly not
// cyan count as handles.
//
// Usage (with STUDIO_REPO and STUDIO_STATE set to the sandbox):
//   node scripts/scan-overlay.mjs <file.mp4> [--self-test] [--probe <project> <text id> <frame>]
//   --self-test  also draws an outline, handles and guides like the editor's onto a copy of the
//                first second (in a temp folder) and checks the scan finds them
//   --probe      also renders the real overlay (scripts/overlay-probe/: the editor's canvas with that
//                text selected) for 30 frames from <frame>, and checks the scan finds its outline
//                and its handles
import {execFileSync, spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// px: a line at least this long, straight across or down. Footage has thin bright edges too (a green
// LED bar, stage lights: up to 78 px in v6); the overlay's outline round a text and its full-frame
// guides are far longer.
export const MIN_RUN = 120;
const SIDE = 4; // px: the pixels this far to either side of a line must not match

// 1: cyan-ish (the outline and the handles' border), 2: magenta-ish (the guides and the flash ring)
function classify(r, g, b) {
  if (b >= 150 && g >= 130 && r <= 120 && b - r >= 90 && g - r >= 70) return 1;
  if (r >= 150 && b >= 110 && g <= 130 && r - g >= 80 && b - g >= 50) return 2;
  return 0;
}

// A handle centred near (x, y): what the editor's 7 px resize handle (white, with a 1.5 px OUTLINE
// border) becomes in an h264 render. A small near-white core (G and B at least 220 over 3x3), a rim
// s px from the centre that is mostly cyan-tinted (G and B well above R), nothing bright 2 px outside
// the rim, and not much cyan there either (the selection outline runs out of a handle in two
// directions).
const bright = (buf, p) => buf[3 * p + 1] >= 230 && buf[3 * p + 2] >= 230;
const tinted = (buf, p) => {
  const r = buf[3 * p];
  const g = buf[3 * p + 1];
  const b = buf[3 * p + 2];
  return g >= 120 && b >= 120 && g - r >= 40 && b - r >= 40;
};
function ringFrac(buf, w, x, y, d, test) {
  let hit = 0;
  let n = 0;
  for (let i = -d; i <= d; i++) {
    for (const [dx, dy] of [[i, -d], [i, d], [-d, i], [d, i]]) {
      n++;
      if (test(buf, (y + dy) * w + x + dx)) hit++;
    }
  }
  return hit / n;
}
function isHandle(buf, w, x, y) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const p = (y + dy) * w + x + dx;
      if (buf[3 * p + 1] < 220 || buf[3 * p + 2] < 220) return false;
    }
  }
  for (let s = 2; s <= 4; s++) {
    if (ringFrac(buf, w, x, y, s, tinted) < 0.5) continue;
    if (ringFrac(buf, w, x, y, s + 2, bright) > 0.1) continue;
    if (ringFrac(buf, w, x, y, s + 2, tinted) > 0.4) continue;
    return 2 * s + 1;
  }
  return 0;
}

function findHandles(buf, w, h) {
  const found = [];
  const M = 8; // px kept clear of the frame edge (the outer ring reaches 6 px from the centre)
  for (let y = M; y < h - M; y++) {
    for (let x = M; x < w - M; x++) {
      const p = y * w + x;
      if (!bright(buf, p)) continue;
      // a narrow bright spot: not bright somewhere 2-5 px away on each of the four sides
      let l = false;
      let r = false;
      let u = false;
      let d = false;
      for (let s = 2; s <= 5; s++) {
        l ||= !bright(buf, p - s);
        r ||= !bright(buf, p + s);
        u ||= !bright(buf, p - s * w);
        d ||= !bright(buf, p + s * w);
      }
      if (!(l && r && u && d)) continue;
      const size = isHandle(buf, w, x, y);
      if (size && !found.some((f) => Math.abs(f.x - x) <= 8 && Math.abs(f.y - y) <= 8)) found.push({x, y, size});
    }
  }
  return found;
}

export async function scanOverlay(mp4) {
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', mp4])
    .toString().trim().replace(/,+$/, '').split(',').map(Number);
  const size = w * h * 3;
  const cls = new Uint8Array(w * h);
  const vrun = [new Uint16Array(w), new Uint16Array(w)];
  const found = {
    frames: 0, width: w, height: h,
    cyan: {maxRun: 0, frame: -1}, magenta: {maxRun: 0, frame: -1},
    handles: {sets: 0, firstSet: null, max: 0, maxFrame: -1, maxAt: [], spots: 0, spotFrames: 0, lone: []},
    hits: [],
  };
  const keys = ['cyan', 'magenta'];
  const scan = (buf, n) => {
    for (let p = 0, i = 0; p < w * h; p++, i += 3) cls[p] = classify(buf[i], buf[i + 1], buf[i + 2]);
    const best = [0, 0];
    vrun[0].fill(0);
    vrun[1].fill(0);
    for (let y = 0; y < h; y++) {
      const hr = [0, 0];
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const c = cls[p];
        for (let k = 0; k < 2; k++) {
          const bit = k + 1;
          // across: thin if the rows SIDE px above and below don't match
          const across = c === bit && !(y >= SIDE && cls[p - SIDE * w] === bit) && !(y + SIDE < h && cls[p + SIDE * w] === bit);
          hr[k] = across ? hr[k] + 1 : 0;
          // down: thin if the columns SIDE px left and right don't match
          const down = c === bit && !(x >= SIDE && cls[p - SIDE] === bit) && !(x + SIDE < w && cls[p + SIDE] === bit);
          vrun[k][x] = down ? vrun[k][x] + 1 : 0;
          const run = Math.max(hr[k], vrun[k][x]);
          if (run > best[k]) best[k] = run;
        }
      }
    }
    for (let k = 0; k < 2; k++) {
      const f = found[keys[k]];
      if (best[k] > f.maxRun) Object.assign(f, {maxRun: best[k], frame: n});
      if (best[k] >= MIN_RUN && found.hits.length < 20) found.hits.push({frame: n, what: `${keys[k]} line`, run: best[k]});
    }
    const hs = findHandles(buf, w, h);
    const H = found.handles;
    if (hs.length) {
      H.spotFrames++;
      H.spots += hs.length;
    }
    if (hs.length > H.max) Object.assign(H, {max: hs.length, maxFrame: n, maxAt: hs.slice(0, 6)});
    const set = hs.some((a, i) => hs.some((b, j) => j > i && (Math.abs(a.x - b.x) <= 3 || Math.abs(a.y - b.y) <= 3) && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 40));
    if (set) {
      H.sets++;
      H.firstSet ??= {frame: n, at: hs.slice(0, 6)};
      if (found.hits.length < 20) found.hits.push({frame: n, what: 'handles', count: hs.length, at: hs.slice(0, 6)});
    } else if (hs.length && H.lone.length < 10) H.lone.push(...hs.map((a) => ({frame: n, ...a})));
  };
  const ff = spawn('ffmpeg', ['-v', 'error', '-i', mp4, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {stdio: ['ignore', 'pipe', 'inherit']});
  const exited = new Promise((resolve) => ff.once('close', (code, signal) => resolve(code ?? signal)));
  ff.once('error', () => {}); // a missing ffmpeg also closes, with a non-zero code
  const buf = Buffer.alloc(size);
  let fill = 0;
  for await (const chunk of ff.stdout) {
    let off = 0;
    while (off < chunk.length) {
      const n = Math.min(size - fill, chunk.length - off);
      chunk.copy(buf, fill, off, off + n);
      fill += n;
      off += n;
      if (fill === size) {
        scan(buf, found.frames++);
        fill = 0;
      }
    }
  }
  const code = await exited;
  if (code !== 0) throw new Error(`ffmpeg could not decode ${mp4} (${code})`);
  if (fill) throw new Error(`${mp4} ended part-way through a frame`);
  found.clean = found.cyan.maxRun < MIN_RUN && found.magenta.maxRun < MIN_RUN && found.handles.sets === 0;
  return found;
}

// An overlay the scan must find: its outline, and its handles in every frame.
export const caught = (r) => r.cyan.maxRun >= MIN_RUN && r.handles.sets === r.frames;

export const describe = (r) => {
  const H = r.handles;
  return `${r.frames} frames ${r.width}x${r.height}; longest thin line: cyan ${r.cyan.maxRun} px, magenta ${r.magenta.maxRun} px; ` +
    `handles in ${H.sets} frames${H.firstSet ? ` (up to ${H.max} in a frame; frame ${H.firstSet.frame} at ${H.firstSet.at.map((a) => `${a.x},${a.y}`).join(' ')})` : ''}; ` +
    `lone handle-like spots: ${H.lone.length >= 10 ? '10+' : H.lone.length} in ${H.spotFrames - H.sets} frames${H.lone.length ? ` (${H.lone.slice(0, 4).map((a) => `frame ${a.frame} at ${a.x},${a.y}`).join(', ')}${H.lone.length > 4 ? ', …' : ''})` : ''}`;
};

// Enlarged crops of the lone handle-like spots, so a person can see what they are.
// The one render failure v6-render renders again for: a video frame Remotion could not fetch in time,
//   A delayRender() "Fetching http://localhost:<port>/proxy?src=<file>&time=<s>&… from server" was
//   called but not cleared after <n>ms
// Gives the file (from mezz/ or raw/) and the time, or null for anything else; a font that didn't load
// in time is a delayRender too ("Fetching Inter font …"), and is not retried.
export function frameFetchTimeout(err) {
  const m = /A delayRender\(\) "Fetching http:\/\/localhost:\d+\/proxy\?src=([^"&\s]+)&time=([\d.]+)[^"]*" was called but not cleared after \d+ms/.exec(err ?? '');
  if (!m) return null;
  let src = m[1];
  try {
    src = decodeURIComponent(src);
  } catch {}
  return {file: /(?:mezz|raw)\/[^/?#&]+$/.exec(src)?.[0] ?? src, time: Number(m[2])};
}

export function cropSpots(mp4, spots, dir, prefix) {
  return spots.map((a) => {
    const file = path.join(dir, `${prefix}-spot-f${a.frame}-${a.x}x${a.y}.png`);
    const x = Math.max(0, a.x - 24);
    const y = Math.max(0, a.y - 24);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-vf', `select=eq(n\\,${a.frame}),crop=48:48:${x}:${y},scale=384:384:flags=neighbor`, '-frames:v', '1', file]);
    return file;
  });
}

// The overlay drawn with ffmpeg onto the first second of an mp4, encoded with h264 like a render: a
// 2 px outline round a box, 7 px white handles with a 2 px border at its corners and sides, and 1 px
// guides across the frame.
export function drawOverlay(mp4, out) {
  const [x0, y0, bw, bh] = [200, 700, 680, 260];
  const box = `drawbox=x=${x0}:y=${y0}:w=${bw}:h=${bh}:color=0x18E0FF:t=2`;
  const centres = [[x0, y0], [x0 + bw - 1, y0], [x0, y0 + bh - 1], [x0 + bw - 1, y0 + bh - 1], [x0, y0 + bh / 2], [x0 + bw - 1, y0 + bh / 2]];
  const handles = centres.map(([x, y]) => `drawbox=x=${x - 3}:y=${y - 3}:w=7:h=7:color=white:t=fill,drawbox=x=${x - 3}:y=${y - 3}:w=7:h=7:color=0x18E0FF:t=2`).join(',');
  const guides = 'drawbox=x=540:y=0:w=1:h=1920:color=0xFF3DD8:t=fill,drawbox=x=0:y=1440:w=1080:h=1:color=0xFF3DD8:t=fill';
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-t', '1', '-an', '-vf', `${box},${handles},${guides}`, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', out]);
}

// The real overlay in an h264 render: the test-only composition in overlay-probe/ (the editor's canvas
// with the text `select` selected) rendered like Studio renders (renderMedia, h264, default quality)
// for `frames` frames from `from`.
export async function renderOverlayProbe({videos, project, select, from, frames = 30, file}) {
  const {bundle} = await import('@remotion/bundler');
  const {renderMedia, selectComposition} = await import('@remotion/renderer');
  const {browserOpts, renderUrls, serveVideos} = await import('./render-lib.ts');
  const {normalizeEdit} = await import('../shared/texts.ts');
  const edit = normalizeEdit(JSON.parse(fs.readFileSync(path.join(videos, project, 'edit.json'), 'utf8'))).edit;
  if (!edit.texts.some((t) => t.id === select)) throw new Error(`${project} has no text ${select}`);
  // Bundled fresh each time (it draws the editor's own overlay code), and removed after the render.
  const serveUrl = await bundle({entryPoint: path.join(HERE, 'overlay-probe/index.ts')});
  const media = await serveVideos(videos);
  try {
    const inputProps = {edit, urls: await renderUrls(videos, project, edit, media.origin), select};
    const composition = await selectComposition({serveUrl, id: 'OverlayProbe', inputProps, logLevel: 'error', ...browserOpts});
    await renderMedia({composition, serveUrl, codec: 'h264', outputLocation: file, inputProps, frameRange: [from, from + frames - 1], logLevel: 'error', ...browserOpts});
  } finally {
    media.close();
    fs.rmSync(serveUrl, {recursive: true, force: true});
  }
  return file;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const mp4 = args[0];
  if (!mp4 || mp4.startsWith('--')) throw new Error('usage: node scripts/scan-overlay.mjs <file.mp4> [--self-test] [--probe <project> <text id> <frame>]');
  let ok = true;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-overlay-'));
  try {
    if (args.includes('--self-test')) {
      const marked = path.join(tmp, 'marked.mp4');
      drawOverlay(mp4, marked);
      const r = await scanOverlay(marked);
      const got = caught(r) && r.magenta.maxRun >= MIN_RUN;
      ok &&= got;
      console.log(`self-test, overlay drawn on the first second: ${describe(r)} → ${got ? 'found lines of both colours and handles' : 'MISSED'}`);
    }
    if (args.includes('--probe')) {
      const [project, select, from] = args.slice(args.indexOf('--probe') + 1);
      const {VIDEOS} = await import('../server/paths.ts');
      const file = await renderOverlayProbe({videos: VIDEOS, project, select, from: Number(from), file: path.join(tmp, 'probe.mp4')});
      const r = await scanOverlay(file);
      const got = caught(r);
      ok &&= got;
      console.log(`probe, the real overlay with ${select} selected: ${describe(r)} → ${got ? 'found its outline and handles' : 'MISSED'}`);
    }
    const r = await scanOverlay(mp4);
    ok &&= r.clean;
    console.log(`${path.basename(mp4)}: ${describe(r)} → ${r.clean ? 'clean' : `OVERLAY FOUND ${JSON.stringify(r.hits.slice(0, 5))}`}`);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
  process.exit(ok ? 0 : 1);
}
