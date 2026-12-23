import fs from 'node:fs/promises';
import path from 'node:path';
import {makeCancelSignal, renderMedia, selectComposition} from '@remotion/renderer';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {cachedBundle} from './bundle.ts';
import {checkMusic, checkSounds, soundUrl} from './soundtrack.ts';
import {matteUrls} from './mattes.ts';
import {pictureUrls} from './pictures.ts';
import {renderSource} from './media.ts';
import {HOST, PORT, STUDIO, mediaUrl, projectPath} from './paths.ts';
import {explainRenderFailure} from './renderFailure.ts';
import {renderStatus, runRender, untilAborted, type RenderTask} from './renderJobs.ts';
import {withStartupRetry, type RenderAttempt} from './renderRecovery.ts';

// The bundled headless shell hangs on "Waiting for root component" on this Mac. Use system Chrome.
const browser = {
  browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing' as const,
};

export function startRender(project: string, edit: EditDoc, notify: (status: RenderStatus) => void): {
  started: boolean; status: RenderStatus;
} {
  if (!isRendering(renderStatus(project)) && !edit.clips.length) throw new Error('Add a clip before exporting.');
  return runRender(project, task => encode(project, edit, task).catch((error: unknown) => {
    if (task.signal.aborted) throw error;
    console.error(`[render ${project}]`, error);
    throw new Error(explainRenderFailure(error, edit), {cause: error});
  }), notify);
}

async function encode(project: string, edit: EditDoc, {signal, report, claimOutput}: RenderTask): Promise<string> {
  const serveUrl = await untilAborted(cachedBundle(STUDIO), signal);
  const origin = `http://${HOST}:${PORT}`;
  const music = await checkMusic(project, edit);
  const sounds = await checkSounds(project, edit);
  // Use a full-resolution mezzanine copy when present, otherwise the original recording.
  const urls: Record<string, string> = await pictureUrls(project, edit, origin);
  for (const c of edit.clips) {
    if (Object.hasOwn(urls, c.src)) continue;
    urls[c.src] = mediaUrl(project, await renderSource(project, c.src), origin);
  }
  Object.assign(urls, await untilAborted(matteUrls(project, edit, origin), signal));
  if (music) urls[music.src] = mediaUrl(project, music.src, origin); // muted or preview-only music has no URL, so it is never fetched
  for (const src of sounds) urls[src] = soundUrl(project, src, origin);
  const inputProps = {edit, urls};
  return withStartupRetry({signal, report, claimOutput}, attempt => renderVideo(project, serveUrl, inputProps, attempt));
}

// One attempt, with a browser, server, cancel signal and temp folder of its own.
async function renderVideo(
  project: string, serveUrl: string, inputProps: {edit: EditDoc; urls: Record<string, string>},
  {signal, report, claimOutput, concurrency}: RenderAttempt,
): Promise<string> {
  const {cancelSignal, cancel} = makeCancelSignal();
  signal.addEventListener('abort', cancel, {once: true});
  signal.throwIfAborted();
  const composition = await selectComposition({serveUrl, id: 'Vlog', inputProps, cancelSignal, ...browser});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const output = projectPath(project, `out/${project}-${stamp}.mp4`);
  await fs.mkdir(path.dirname(output), {recursive: true});
  // Keep incomplete files out of the picker. A failed or cancelled render leaves the last good MP4 available.
  const temp = await fs.mkdtemp(projectPath(project, 'out/.render-'));
  const outputLocation = path.join(temp, 'video.mp4');
  try {
    signal.throwIfAborted();
    await renderMedia({
      composition, serveUrl, codec: 'h264', outputLocation, inputProps, cancelSignal, concurrency, ...browser,
      onProgress: ({progress, renderedFrames}) => report(progress, renderedFrames),
    });
    claimOutput();
    await fs.rename(outputLocation, output);
    return path.relative(projectPath(project), output);
  } finally {
    // A cancelled encoder can still be closing its files here.
    await fs.rm(temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}
