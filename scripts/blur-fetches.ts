// How many video frames a render fetches for each frame of a clip with blur boxes: one for the clip and
// one per blurred copy mounted. Renders stills of one clip and counts the frame extractions Remotion's
// compositor runs for each (counted by wrapping the compositor here; the composition is unchanged).
// A render should mount only the boxes that are on: fetched = 1 + boxes on. (Before, every box stayed
// mounted, hidden: f03 of v6, with four timed boxes, fetched five frames per frame, and on a loaded
// machine one of those fetches timed out and failed the render.)
//
// Usage: node scripts/blur-fetches.ts --videos <sandbox>/videos --project diml-v6-journal --clip f03 [--every 4]
//   --every   render every Nth frame of the clip (default 4), plus the frames around each box switch
// Exits 1 when a frame fetched more than 1 + the boxes on.
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {clipSpans, normalizeEdit} from '../shared/texts.ts';
import {boxOn, clipSpeed} from '../shared/types.ts';
import {browserOpts, bundleOf, renderUrls, serveVideos} from './render-lib.ts';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const videos = opt('--videos');
const project = opt('--project');
const clipId = opt('--clip');
if (!videos || !project || !clipId) throw new Error('usage: node scripts/blur-fetches.ts --videos <dir> --project <name> --clip <id> [--every 4]');
const every = Number(opt('--every') ?? 4);

// The CommonJS build: its compositor module is the one its renders use (the ESM build bundles its own
// copy), so wrapping that module's export counts every frame a render asks for.
const require = createRequire(import.meta.url);
const renderer = require('@remotion/renderer') as typeof import('@remotion/renderer');
const compositor = require(path.join(path.dirname(require.resolve('@remotion/renderer')), 'compositor/compositor.js'));
let extracted = 0;
const make = compositor.makeLazyCompositor;
compositor.makeLazyCompositor = (o: unknown) => {
  const c = make(o);
  const run = c.executeCommand;
  c.executeCommand = (type: string, payload: unknown) => {
    if (type === 'ExtractFrame') extracted++;
    return run(type, payload);
  };
  return c;
};

const edit = normalizeEdit(JSON.parse(fs.readFileSync(path.join(videos, project, 'edit.json'), 'utf8'))).edit;
const span = clipSpans(edit).find((s) => s.clip.id === clipId);
if (!span) throw new Error(`no clip ${clipId} in ${project}`);
const c = span.clip;
const boxes = c.blur ?? [];
const sourceAt = (f: number) => c.in + (f / edit.fps) * clipSpeed(c);
const onAt = (f: number) => boxes.filter((b) => boxOn(b, sourceAt(f))).length;
const offsets = new Set<number>();
for (let f = 0; f < span.len; f += every) offsets.add(f);
for (let f = 1; f < span.len; f++) if (boxes.some((b) => boxOn(b, sourceAt(f)) !== boxOn(b, sourceAt(f - 1)))) [f - 1, f].forEach((x) => offsets.add(x));
offsets.add(span.len - 1);

const media = await serveVideos(path.resolve(videos));
const serveUrl = await bundleOf(STUDIO);
const inputProps = {edit, urls: await renderUrls(path.resolve(videos), project, edit, media.origin)};
const browser = await renderer.openBrowser('chrome', {...browserOpts, chromiumOptions: {gl: 'swangle'}});
const rows: string[] = [];
const bad: number[] = [];
let total = 0;
try {
  const composition = await renderer.selectComposition({serveUrl, id: 'Vlog', inputProps, puppeteerInstance: browser, timeoutInMilliseconds: 120000, logLevel: 'error', ...browserOpts});
  for (const off of [...offsets].sort((a, b) => a - b)) {
    const frame = span.from + off;
    extracted = 0;
    await renderer.renderStill({composition, serveUrl, inputProps, frame, output: null, imageFormat: 'png', puppeteerInstance: browser, timeoutInMilliseconds: 120000, logLevel: 'error', ...browserOpts});
    const want = 1 + onAt(off);
    total += extracted;
    if (extracted > want) bad.push(frame);
    rows.push(`  frame ${frame} (+${off}): ${onAt(off)}/${boxes.length} boxes on, ${extracted} frames fetched${extracted > want ? `  ← more than ${want}` : ''}`);
  }
} finally {
  await browser.close({silent: true});
  media.close();
}
console.log(`blur-fetches: ${project} ${clipId}, ${boxes.length} blur boxes, ${offsets.size} frames (code: ${STUDIO})`);
console.log(rows.join('\n'));
console.log(`${bad.length ? 'FAIL' : 'ok  '}  ${total} frames fetched over ${offsets.size} stills (${(total / offsets.size).toFixed(2)} per frame)${bad.length ? `; more than 1 + the boxes on at ${bad.join(', ')}` : '; none more than 1 + the boxes on'}`);
process.exit(bad.length ? 1 : 0);
