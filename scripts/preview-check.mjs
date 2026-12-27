import {recordingSources} from '../shared/visuals.ts';
// Preview = render check. Renders frames of the parity-black, parity-extra (popups, clip titles, held
// lines) and looks-black projects two ways and compares them:
//   preview  the editor's player at 100% with the app's CSS (the /__test/preview page), screenshotted in Chrome
//   render   renderStill of the same composition, frame and props, which is what the mp4 gets
// Passes when both show text, every text band's box is within 1 px and almost no pixels differ. On the
// preview it also checks that each *starred* word keeps its line's weight and italic (a look whose
// highlight sets its own font, typewriter's, is skipped).
// Usage (Studio must be running on the sandbox):
//   STUDIO_REPO=<sandbox> node scripts/preview-check.mjs [--port 4318] [project ...]
import fs from 'node:fs';
import path from 'node:path';
import {cachedBundle} from '../server/bundle.ts';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {CHROME, launch} from './cdp.mjs';
import {bands, compareBands, diffShare, fmtBand, readRgb} from './img.mjs';
import {STUDIO, VIDEOS} from '../server/paths.ts';
import {textsAt} from '../shared/texts.ts';
import {totalFrames} from '../shared/types.ts';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = Number(portArg >= 0 ? args.splice(portArg, 2)[1] : process.env.STUDIO_PORT || 4318);
if (port === 4317) throw new Error('port 4317 is the live Studio; run the check against the sandbox server');
const LOOKS = ['bold', 'clean', 'serif', 'typewriter', 'pixel', 'handwritten'];
const projects = args.length ? args : [...LOOKS.map((l) => `parity-black-${l}`), ...LOOKS.map((l) => `parity-extra-${l}`), ...['bold', 'serif', 'pixel'].map((l) => `looks-black-${l}`)];
const origin = `http://127.0.0.1:${port}`;
const out = path.join(path.dirname(VIDEOS), 'checks', `preview-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
fs.mkdirSync(out, {recursive: true});
const MAX_DIFF = 0.0001; // share of pixels allowed to differ (antialiasing)
const HL_OWN_FONT = new Set(['typewriter']); // looks whose highlight sets its own family and weight

// Each *starred* word's weight and italic against its line's, on the preview page.
const HIGHLIGHT_STYLE = `(() => {
  const bad = [];
  let n = 0;
  for (const line of document.querySelectorAll('[data-text-part]')) {
    const ls = getComputedStyle(line);
    for (const span of line.querySelectorAll(':scope > span')) {
      if (span.textContent === '|') continue; // the title's typing cursor
      n++;
      const s = getComputedStyle(span);
      if (s.fontWeight !== ls.fontWeight || s.fontStyle !== ls.fontStyle) bad.push(span.textContent + ': ' + s.fontWeight + ' ' + s.fontStyle + ', line ' + ls.fontWeight + ' ' + ls.fontStyle);
    }
  }
  return {n, bad};
})()`;

const docs = [];
for (const p of projects) {
  const r = await fetch(`${origin}/api/project/${encodeURIComponent(p)}`);
  if (!r.ok) throw new Error(`GET ${p}: ${r.status} (is Studio running on ${port}?)`);
  const {edit, media} = await r.json();
  const urls = {};
  for (const src of recordingSources(edit)) {
    const m = media.find((x) => x.src === src);
    urls[src] = `${origin}/media/${encodeURIComponent(p)}/${(m?.proxy || src).split('/').map(encodeURIComponent).join('/')}`;
  }
  // The title's middle, every clip's middle (all pops settled), and the end card's middle. A clip's
  // middle where only the end card is drawn is left out: on its first frames the card is still fading
  // in, so nothing may show (parity-extra's last clip: its words, title and popup end where the card
  // starts), and the card's own middle is checked.
  const total = totalFrames(edit);
  const frames = new Set([30]);
  let start = 0;
  for (const c of edit.clips) {
    const len = Math.max(1, Math.round(((c.out - c.in) / (c.speed > 0 ? c.speed : 1)) * edit.fps));
    const mid = start + Math.floor(len / 2);
    if (textsAt(edit, mid).some((t) => t.kind !== 'end')) frames.add(mid);
    for (const item of c.visuals ?? []) if (item.from < len) frames.add(start + item.from);
    start += len;
  }
  frames.add(total - 22);
  docs.push({project: p, edit, urls, frames: [...frames].filter((f) => f >= 0 && f < total).sort((a, b) => a - b)});
}

console.log(`bundling ${path.join(STUDIO, 'remotion/index.ts')} …`);
const serveUrl = await cachedBundle(STUDIO);
const browserOpts = {browserExecutable: CHROME, chromeMode: 'chrome-for-testing'};
const browser = await openBrowser('chrome', browserOpts);
const page = await launch({width: 1080, height: 1920});
const rows = [];
try {
  for (const d of docs) {
    const inputProps = {edit: d.edit, urls: d.urls};
    const composition = await selectComposition({serveUrl, id: 'Vlog', inputProps, puppeteerInstance: browser, ...browserOpts});
    for (const frame of d.frames) {
      const base = path.join(out, `${d.project}-f${String(frame).padStart(4, '0')}`);
      await renderStill({composition, serveUrl, frame, output: `${base}-render.png`, inputProps, puppeteerInstance: browser, overwrite: true, ...browserOpts});
      await page.goto(`${origin}/__test/preview?project=${encodeURIComponent(d.project)}&frame=${frame}`);
      await page.waitFor('window.__previewReady === true || !!document.getElementById("preview-error")', {timeout: 30000, what: 'the preview page'});
      const err = await page.evaluate('document.getElementById("preview-error")?.textContent ?? null');
      if (err) throw new Error(`preview page: ${err}`);
      const rect = await page.evaluate('(() => { const r = document.querySelector(".preview-test").getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height}; })()');
      const hl = HL_OWN_FONT.has(d.edit.style) ? {n: 0, bad: []} : await page.evaluate(HIGHLIGHT_STYLE);
      d.starred = (d.starred ?? 0) + hl.n;
      fs.writeFileSync(`${base}-preview.png`, await page.screenshot(rect));
      const a = readRgb(`${base}-preview.png`);
      const b = readRgb(`${base}-render.png`);
      const ba = bands(a);
      const bb = bands(b);
      const cmp = compareBands(ba, bb);
      const share = diffShare(a, b);
      const shown = ba.length > 0 && bb.length > 0;
      const ok = shown && cmp.ok && share <= MAX_DIFF && hl.bad.length === 0;
      const why = !shown ? `no text found (preview ${ba.length} bands, render ${bb.length})` : !cmp.ok ? cmp.why : share > MAX_DIFF ? `${(share * 100).toFixed(4)}% of pixels differ` : hl.bad.length ? `starred words lost their line's style: ${hl.bad.join('; ')}` : '';
      rows.push({project: d.project, frame, ok, worst: cmp.worst, share, why, ba, bb});
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${d.project} frame ${frame}  bands=${bb.length}  max edge shift=${cmp.worst === Infinity ? '∞' : cmp.worst + 'px'}  differing pixels=${(share * 100).toFixed(4)}%  starred words checked=${hl.n}${ok ? '' : `  (${why})`}`);
    }
  }
} finally {
  await page.close();
  await browser.close({silent: true}).catch(() => {});
}

// Each looks project must have had starred words to check, or that check proved nothing.
for (const d of docs) {
  if (d.project.startsWith('looks-') && !HL_OWN_FONT.has(d.edit.style) && !d.starred) rows.push({project: d.project, frame: '-', ok: false, why: 'no starred words were checked', ba: [], bb: []});
}
const failed = rows.filter((r) => !r.ok);
for (const r of failed.slice(0, 8)) {
  console.log(`\n${r.project} frame ${r.frame}: ${r.why}`);
  const n = Math.max(r.ba.length, r.bb.length);
  for (let i = 0; i < n; i++) console.log(`  band ${i + 1}: preview ${r.ba[i] ? fmtBand(r.ba[i]) : '—'}   render ${r.bb[i] ? fmtBand(r.bb[i]) : '—'}`);
}
const shares = rows.filter((r) => typeof r.share === 'number').map((r) => r.share);
console.log(`\npreview-check: ${rows.length - failed.length}/${rows.length} frames match; most pixels differing in a frame ${(Math.max(...shares) * 100).toFixed(4)}% (limit ${(MAX_DIFF * 100).toFixed(4)}%) (stills in ${out})`);
process.exit(failed.length ? 1 : 0);
