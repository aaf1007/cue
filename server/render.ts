import {recordingSources} from '../shared/visuals.ts';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {makeCancelSignal, renderMedia, selectComposition} from '@remotion/renderer';
import {hasContent, isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {DesktopExportError, desktopExportOptions, exportEdit} from '../shared/desktopExports.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {isStudioSound, playedSounds} from '../shared/sounds.ts';
import {personSources} from '../shared/behind.ts';
import {editHash} from './chat.ts';
import {DesktopExport} from './desktopExports.ts';
import {requireDesktopSource, requireDesktopVideo} from './desktopLibrary.ts';
import {withProjectWrite} from './desktopWrites.ts';
import {redactRenderError, renderRuntime, type RenderRuntime} from './renderRuntime.ts';
import {checkMusic, checkSounds, soundUrl} from './soundtrack.ts';
import {matteOf, matteUrls} from './mattes.ts';
import {pictureUrls} from './pictures.ts';
import {renderSource} from './media.ts';
import {mediaUrl, projectPath, renderOrigin} from './paths.ts';
import {explainRenderFailure} from './renderFailure.ts';
import {renderStatus, runRender, untilAborted, type RenderTask} from './renderJobs.ts';
import {withStartupRetry, type RenderAttempt} from './renderRecovery.ts';
import {assertSourcePrivacy, publishWithSourcePrivacy, SourcePrivacyError} from './sourcePrivacy.ts';

type Notify = (status: RenderStatus) => void;
type Started = {started: boolean; status: RenderStatus};
export type MovieWriter = (input: {
  edit: EditDoc; urls: Record<string, string>; outputLocation: string; attempt: RenderAttempt; crf?: number; muted?: boolean;
}) => Promise<void>;

export function startRender(project: string, edit: EditDoc, notify: Notify): Started {
  if (!isRendering(renderStatus(project)) && !hasContent(edit)) throw new Error('Add a clip or a graphic before exporting.');
  return runRender(project, task => encode(project, edit, task, writeMovie), notify);
}

export async function startDesktopRender(
  video: string, saved: EditDoc, notify: Notify, {revision, options}: {revision: string; options?: unknown},
  writer: MovieWriter = writeMovie,
): Promise<Started> {
  requireDesktopVideo(video);
  const desktop = new DesktopExport(video, desktopExportOptions(options), revision);
  const current = renderStatus(video);
  if (current && isRendering(current)) {
    desktop.assertRepeats(current);
    return {started: false, status: current};
  }
  if (!hasContent(saved)) throw new DesktopExportError('Add a clip or a graphic before exporting.');
  const edit = exportEdit(saved, desktop.options);
  const snapshot = structuredClone(saved);
  try {
    for (const src of recordingSources(edit)) desktop.pin(src);
    for (const {sound} of playedSounds(edit)) if (!isStudioSound(sound.src)) desktop.pin(sound.src);
    if (edit.soundtrack) desktop.pin(edit.soundtrack.src);
    for (const src of Object.keys(await pictureUrls(video, edit, renderOrigin()))) {
      desktop.pin(src);
      desktop.sources.set(src, src);
    }
    const mattes = new Set(personSources(edit));
    for (const src of recordingSources(edit)) {
      await requireDesktopSource(video, src);
      const file = await renderSource(video, src);
      if (file !== src) await requireDesktopSource(video, file);
      desktop.sources.set(src, file);
      desktop.pin(file);
      if (mattes.has(src)) {
        const matte = await matteOf(video, src, file);
        if (matte) desktop.pin(matte);
      }
    }
    return await publishWithSourcePrivacy(video, edit, () => {
      requireDesktopVideo(video);
      desktop.check();
      const raw = readFileSync(projectPath(video, 'edit.json'), 'utf8');
      if (editHash(raw) !== revision || !isDeepStrictEqual(normalizeEdit(JSON.parse(raw)).edit, snapshot)) {
        throw new DesktopExportError('The cut changed. Check the current edit before exporting again.');
      }
      return runRender(video, task => encode(video, edit, task, writer, desktop), notify, desktop);
    });
  } catch (error) {
    if (error instanceof DesktopExportError || error instanceof SourcePrivacyError) throw error;
    throw new DesktopExportError('Check the saved cut and its media files, then retry.', {cause: error});
  }
}

async function encode(project: string, edit: EditDoc, task: RenderTask, writer: MovieWriter, desktop?: DesktopExport): Promise<string> {
  const {signal} = task;
  try {
    await assertSourcePrivacy(project, edit);
    const origin = renderOrigin();
    const music = await checkMusic(project, edit);
    const sounds = await checkSounds(project, edit);
    const urls: Record<string, string> = desktop ? {} : await pictureUrls(project, edit, origin);
    if (desktop) {
      for (const [src, rel] of desktop.sources) urls[src] = mediaUrl(project, rel, origin);
    } else {
      for (const src of recordingSources(edit)) {
        if (!Object.hasOwn(urls, src)) urls[src] = mediaUrl(project, await renderSource(project, src), origin);
      }
    }
    Object.assign(urls, await untilAborted(matteUrls(project, edit, origin), signal));
    if (music) urls[music.src] = mediaUrl(project, music.src, origin);
    for (const src of sounds) urls[src] = soundUrl(project, src, origin);
    await desktop?.freeze(urls, signal);
    return await withStartupRetry(task, attempt => renderVideo(project, edit, urls, attempt, writer, desktop));
  } catch (error) {
    if (signal.aborted) throw error;
    if (desktop && (error instanceof SourcePrivacyError || error instanceof DesktopExportError)) throw error;
    const safe = redactRenderError(error);
    const message = explainRenderFailure(safe, edit);
    if (desktop && (message === safe.message || /[\\/]|\[Cue media\]/i.test(message))) {
      throw new DesktopExportError('Export failed. Check your media and disk space, then retry.');
    }
    console.error(`[render ${project}]`, safe);
    throw new Error(message, {cause: safe});
  } finally {
    desktop?.close();
  }
}

export async function writeMovie({edit, urls, outputLocation, attempt, crf, muted}: Parameters<MovieWriter>[0], pinned?: RenderRuntime): Promise<void> {
  const {signal, report, concurrency} = attempt;
  const runtime = pinned ?? await untilAborted(renderRuntime(), signal);
  const inputProps = {edit, urls};
  const {cancelSignal, cancel} = makeCancelSignal();
  signal.addEventListener('abort', cancel, {once: true});
  signal.throwIfAborted();
  const composition = await selectComposition({...runtime, id: 'Vlog', inputProps, cancelSignal});
  signal.throwIfAborted();
  await renderMedia({
    ...runtime, composition, codec: 'h264', outputLocation, inputProps, cancelSignal, concurrency, crf, muted,
    onProgress: ({progress, renderedFrames}) => report(progress, renderedFrames),
  });
}

async function renderVideo(
  project: string, edit: EditDoc, urls: Record<string, string>, attempt: RenderAttempt, writer: MovieWriter, desktop?: DesktopExport,
): Promise<string> {
  if (desktop) {
    const {quality, includeAudio} = desktop.options;
    await assertSourcePrivacy(project, edit);
    desktop.check();
    attempt.signal.throwIfAborted();
    const outputLocation = desktop.outputLocation;
    await writer({edit: structuredClone(edit), urls: {...urls}, outputLocation, attempt, crf: quality === 'high' ? 16 : 18, muted: !includeAudio});
    attempt.signal.throwIfAborted();
    await desktop.finishMovie();
    return withProjectWrite(project, () => publishWithSourcePrivacy(project, edit, () => {
      requireDesktopVideo(project);
      return desktop.publish(edit, attempt.claimOutput);
    }));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const output = projectPath(project, `out/${project}-${stamp}.mp4`);
  await fs.mkdir(path.dirname(output), {recursive: true});
  // Keep incomplete files out of the picker. A failed or cancelled render leaves the last good MP4 available.
  const temp = await fs.mkdtemp(projectPath(project, 'out/.render-'));
  const outputLocation = path.join(temp, 'video.mp4');
  try {
    await writer({edit, urls, outputLocation, attempt});
    await publishWithSourcePrivacy(project, edit, () => {
      attempt.claimOutput();
      return fs.link(outputLocation, output);
    });
    return path.relative(projectPath(project), output);
  } finally {
    await fs.rm(temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}
