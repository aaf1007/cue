import fs from 'node:fs/promises';
import path from 'node:path';
import {makeCancelSignal, renderMedia, selectComposition} from '@remotion/renderer';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {redactRenderError, renderRuntime, type RenderRuntime} from './renderRuntime.ts';
import {checkMusic, checkSounds, soundUrl} from './soundtrack.ts';
import {matteUrls} from './mattes.ts';
import {pictureUrls} from './pictures.ts';
import {renderSource} from './media.ts';
import {mediaUrl, projectPath, renderOrigin} from './paths.ts';
import {explainRenderFailure} from './renderFailure.ts';
import {renderStatus, runRender, untilAborted, type RenderTask} from './renderJobs.ts';
import {withStartupRetry, type RenderAttempt} from './renderRecovery.ts';
import {assertSourcePrivacy, publishWithSourcePrivacy} from './sourcePrivacy.ts';

export function startRender(project: string, edit: EditDoc, notify: (status: RenderStatus) => void): {
  started: boolean; status: RenderStatus;
} {
  if (!isRendering(renderStatus(project)) && !edit.clips.length) throw new Error('Add a clip before exporting.');
  return runRender(project, task => encode(project, edit, task).catch((error: unknown) => {
    if (task.signal.aborted) throw error;
    const safe = redactRenderError(error);
    console.error(`[render ${project}]`, safe);
    throw new Error(explainRenderFailure(safe, edit), {cause: safe});
  }), notify);
}

async function encode(project: string, edit: EditDoc, {signal, report, claimOutput}: RenderTask): Promise<string> {
  await assertSourcePrivacy(project, edit);
  const runtime = await untilAborted(renderRuntime(), signal);
  const origin = renderOrigin();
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
  return withStartupRetry({signal, report, claimOutput}, attempt => renderVideo(project, runtime, inputProps, attempt));
}

// One attempt, with a browser, server, cancel signal and temp folder of its own.
async function renderVideo(
  project: string, runtime: RenderRuntime, inputProps: {edit: EditDoc; urls: Record<string, string>},
  {signal, report, claimOutput, concurrency}: RenderAttempt,
): Promise<string> {
  const {cancelSignal, cancel} = makeCancelSignal();
  signal.addEventListener('abort', cancel, {once: true});
  signal.throwIfAborted();
  const composition = await selectComposition({...runtime, id: 'Vlog', inputProps, cancelSignal});
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const output = projectPath(project, `out/${project}-${stamp}.mp4`);
  await fs.mkdir(path.dirname(output), {recursive: true});
  // Keep incomplete files out of the picker. A failed or cancelled render leaves the last good MP4 available.
  const temp = await fs.mkdtemp(projectPath(project, 'out/.render-'));
  const outputLocation = path.join(temp, 'video.mp4');
  try {
    signal.throwIfAborted();
    await renderMedia({
      ...runtime, composition, codec: 'h264', outputLocation, inputProps, cancelSignal, concurrency,
      onProgress: ({progress, renderedFrames}) => report(progress, renderedFrames),
    });
    await publishWithSourcePrivacy(project, inputProps.edit, () => {
      claimOutput();
      return fs.link(outputLocation, output);
    });
    return path.relative(projectPath(project), output);
  } finally {
    // A cancelled encoder can still be closing its files here.
    await fs.rm(temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}
