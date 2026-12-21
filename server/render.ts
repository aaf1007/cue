import fs from 'node:fs/promises';
import path from 'node:path';
import {renderMedia, selectComposition} from '@remotion/renderer';
import {normalizeEdit} from '../shared/texts.ts';
import {cachedBundle} from './bundle.ts';
import {renderSource} from './media.ts';
import {HOST, PORT, STUDIO, mediaUrl, projectPath} from './paths.ts';

// Rebundled when the composition code changes, so renders match the live preview.
const getBundle = () => cachedBundle(STUDIO);

// The bundled headless shell hangs on "Waiting for root component" on this Mac; system Chrome works
// (same fix as remotion.config.ts, which the CLI reads). Override with STUDIO_CHROME.
const browser = {
  browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing' as const,
};
const busy = new Set<string>();

// Renders from mezz/ copies when present, else the ORIGINAL raw files (never proxies), without music
// (the creator adds music in the Instagram app).
export async function renderProject(project: string, report: (p: number, stage: string) => void): Promise<string> {
  if (busy.has(project)) throw new Error('already rendering');
  busy.add(project);
  // Remotion still reports progress for a moment after a render fails (frames in flight, ffmpeg being
  // stopped). Nothing goes out once the render has ended, so the caller's "done" or "error" is the last
  // word, not a late "rendering N%" that would leave the editor waiting with Render mp4 disabled.
  let ended = false;
  const onProgress = (p: number, stage: string) => {
    if (!ended) report(p, stage);
  };
  try {
    const edit = normalizeEdit(JSON.parse(await fs.readFile(projectPath(project, 'edit.json'), 'utf8'))).edit;
    if (!edit.clips.length) throw new Error('edit has no clips');
    onProgress(0, 'bundling');
    const serveUrl = await getBundle();
    const origin = `http://${HOST}:${PORT}`;
    // Prefer mezz/<name>.mp4 (a 1080x1920 high-bitrate copy of the original, same size as the output):
    // decoding 4K originals frame by frame is several times slower for no visible gain.
    const urls: Record<string, string> = {};
    for (const c of edit.clips) {
      if (Object.hasOwn(urls, c.src)) continue;
      urls[c.src] = mediaUrl(project, await renderSource(project, c.src), origin);
    }
    const inputProps = {edit, urls};
    const composition = await selectComposition({serveUrl, id: 'Vlog', inputProps, ...browser});
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await fs.mkdir(projectPath(project, 'out'), {recursive: true});
    const outputLocation = projectPath(project, `out/${project}-${stamp}.mp4`);
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      outputLocation,
      inputProps,
      ...browser,
      onProgress: ({progress}) => onProgress(progress, 'rendering'),
    });
    onProgress(1, 'done');
    return path.relative(projectPath(project), outputLocation);
  } finally {
    ended = true;
    busy.delete(project);
  }
}
