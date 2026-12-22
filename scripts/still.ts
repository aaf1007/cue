// Stills of a project at given times, drawn by the same composition as the mp4, so Claude (or you)
// can look at a text after placing or restyling it. Run from the repo root:
//   node studio/scripts/still.ts <project> <seconds…>
// Each still goes to videos/<project>/out/still-<seconds>s.png, and its path is printed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {VIDEOS, projectPath} from '../server/paths.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {totalFrames} from '../shared/types.ts';
import {browserOpts, bundleOf, renderUrls, serveVideos} from './render-lib.ts';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [project, ...times] = process.argv.slice(2);
if (!project || !times.length || times.some((t) => !Number.isFinite(Number(t)))) {
  console.error('usage: node studio/scripts/still.ts <project> <seconds…>   (e.g. diml-v6-journal 8.1 12)');
  process.exit(2);
}
const edit = normalizeEdit(JSON.parse(fs.readFileSync(projectPath(project, 'edit.json'), 'utf8'))).edit;
if (!edit.clips.length) throw new Error(`${project} has no clips`);
const last = totalFrames(edit) - 1;

const serveUrl = await bundleOf(STUDIO);
const media = await serveVideos(VIDEOS);
const browser = await openBrowser('chrome', browserOpts);
try {
  const inputProps = {edit, urls: await renderUrls(VIDEOS, project, edit, media.origin)};
  const common = {serveUrl, inputProps, puppeteerInstance: browser, logLevel: 'error' as const, ...browserOpts};
  const composition = await selectComposition({...common, id: 'Vlog'});
  fs.mkdirSync(projectPath(project, 'out'), {recursive: true});
  for (const t of times) {
    const frame = Math.max(0, Math.min(last, Math.round(Number(t) * edit.fps)));
    const output = projectPath(project, `out/still-${(frame / edit.fps).toFixed(2)}s.png`);
    await renderStill({...common, composition, frame, output, imageFormat: 'png'});
    console.log(path.relative(process.cwd(), output));
  }
} finally {
  await browser.close({silent: true});
  media.close();
}
