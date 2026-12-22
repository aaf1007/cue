import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {renderMedia, selectComposition} from '@remotion/renderer';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {cachedBundle} from './bundle.ts';
import {checkMusic} from './soundtrack.ts';
import {renderSource} from './media.ts';
import {HOST, PORT, STUDIO, mediaUrl, projectPath} from './paths.ts';

// The bundled headless shell hangs on "Waiting for root component" on this Mac. Use system Chrome.
const browser = {
  browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing' as const,
};

// One export per project. A returning tab can pick up a job during bundling or after its last event.
const latest = new Map<string, RenderStatus>();
export const renderStatus = (project: string): RenderStatus | null => latest.get(project) ?? null;

export function startRender(project: string, edit: EditDoc, notify: (status: RenderStatus) => void): {
  started: boolean; status: RenderStatus;
} {
  const current = renderStatus(project);
  if (current && isRendering(current)) return {started: false, status: current};
  if (!edit.clips.length) throw new Error('Add a clip before exporting.');
  const id = randomUUID();
  const publish = (status: RenderStatus): void => {
    latest.set(project, status);
    notify(status);
  };
  const status: RenderStatus = {id, progress: 0, stage: 'bundling'};
  publish(status);
  void encode(project, edit, progress => {
    // Frames in flight can report progress after an error or even after a retry.
    const active = renderStatus(project);
    if (active?.id === id && isRendering(active)) publish({id, progress, stage: 'rendering'});
  }).then(out => publish({id, progress: 1, stage: 'done', out}), error => {
    console.error(`[render ${project}]`, error);
    publish({id, progress: 0, stage: 'error', error: error instanceof Error ? error.message : String(error)});
  });
  return {started: true, status};
}

async function encode(project: string, edit: EditDoc, report: (progress: number) => void): Promise<string> {
  const serveUrl = await cachedBundle(STUDIO);
  const origin = `http://${HOST}:${PORT}`;
  const music = await checkMusic(project, edit);
  // Use a full-resolution mezzanine copy when present, otherwise the original recording.
  const urls: Record<string, string> = {};
  for (const c of edit.clips) {
    if (Object.hasOwn(urls, c.src)) continue;
    urls[c.src] = mediaUrl(project, await renderSource(project, c.src), origin);
  }
  if (music) urls[music.src] = mediaUrl(project, music.src, origin); // muted or preview-only music has no URL, so it is never fetched
  const inputProps = {edit, urls};
  const composition = await selectComposition({serveUrl, id: 'Vlog', inputProps, ...browser});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const output = projectPath(project, `out/${project}-${stamp}.mp4`);
  await fs.mkdir(path.dirname(output), {recursive: true});
  // Keep incomplete files out of the picker. A failed render leaves the last good MP4 available.
  const temp = await fs.mkdtemp(projectPath(project, 'out/.render-'));
  const outputLocation = path.join(temp, 'video.mp4');
  try {
    await renderMedia({
      composition, serveUrl, codec: 'h264', outputLocation, inputProps, ...browser,
      onProgress: ({progress}) => report(progress),
    });
    await fs.rename(outputLocation, output);
    return path.relative(projectPath(project), output);
  } finally {
    await fs.rm(temp, {recursive: true, force: true});
  }
}
