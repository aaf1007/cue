import {recordingSources} from '../shared/visuals.ts';
// One frame of the saved cut as a full-size PNG, drawn by the composition the MP4 uses. The picture goes
// straight back to the editor: nothing is written to the project.
import fs from 'node:fs/promises';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import type {Express, Request, Response} from 'express';
import {normalizeEdit, requireMotionSupport} from '../shared/texts.ts';
import {hasContent, totalFrames, type EditDoc} from '../shared/types.ts';
import {DesktopResourceError} from './desktopResource.ts';
import {DesktopDamageError, requireDesktopVideo} from './desktopLibrary.ts';
import {withProjectWrite} from './desktopWrites.ts';
import {redactRenderError, renderRuntime} from './renderRuntime.ts';
import {editHash} from './chat.ts';
import {matteUrls} from './mattes.ts';
import {pictureUrls} from './pictures.ts';
import {renderSource} from './media.ts';
import {DESKTOP, mediaUrl, projectPath, renderOrigin} from './paths.ts';
import {validate} from './validate.ts';
import {assertSourcePrivacy, guardMaskCorrections, publishWithSourcePrivacy, registerSourcePrivacy, SourcePrivacyError} from './sourcePrivacy.ts';

export type DrawFrame = (project: string, edit: EditDoc, frame: number, signal: AbortSignal) => Promise<Buffer>;

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function savedCut(project: string, base: string | undefined, frame: unknown): Promise<{edit: EditDoc; frame: number}> {
  if (typeof frame !== 'number' || !Number.isSafeInteger(frame) || frame < 0) throw new Refused(400, 'Choose a whole frame number, 0 or later.');
  const raw = await fs.readFile(projectPath(project, 'edit.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new Refused(404, 'This project has no saved cut yet.');
    throw error;
  });
  if (editHash(raw) !== base) throw new Refused(409, 'The cut changed. Check the current edit, then save the frame again.');
  const {edit} = normalizeEdit(JSON.parse(raw));
  validate(edit);
  requireMotionSupport(edit);
  if (!hasContent(edit)) throw new Refused(400, 'Add a clip or a graphic before saving a frame.');
  if (frame >= totalFrames(edit)) throw new Refused(400, 'This frame is after the end of the cut.');
  await registerSourcePrivacy(project, edit);
  await assertSourcePrivacy(project, edit, frame);
  return {edit, frame};
}

const drawFrame: DrawFrame = async (project, edit, frame, signal) => {
  const {serveUrl, ...browser} = await renderRuntime();
  // The files an MP4 reads: a fresh full-resolution mezzanine, else the original. Never the preview proxies.
  const origin = renderOrigin();
  const urls: Record<string, string> = await pictureUrls(project, edit, origin);
  for (const src of recordingSources(edit)) {
    if (Object.hasOwn(urls, src)) continue;
    urls[src] = mediaUrl(project, await renderSource(project, src), origin);
  }
  Object.assign(urls, await matteUrls(project, edit, origin));
  signal.throwIfAborted();
  const chrome = await openBrowser('chrome', browser);
  try {
    const options = {serveUrl, inputProps: {edit, urls}, puppeteerInstance: chrome, logLevel: 'error' as const, ...browser};
    const composition = await selectComposition({...options, id: 'Vlog'});
    signal.throwIfAborted();
    const {buffer} = await renderStill({...options, composition, frame, imageFormat: 'png'});
    if (!buffer) throw new Error('The renderer returned no picture.');
    return buffer;
  } finally {
    await chrome.close({silent: true});
  }
};

// Mount after the server's host and origin guard. `draw` is replaced only by the tests.
export function registerFrameExport(app: Express, draw: DrawFrame = drawFrame): void {
  let drawing = false; // each frame opens a Chrome, so one at a time across projects

  app.post('/api/project/:name/frame', async (req: Request, res: Response): Promise<void> => {
    const project = String(req.params.name);
    const left = new AbortController(); // the editor closed or switched project: no need to go on
    res.once('close', () => left.abort());
    let cut: {edit: EditDoc; frame: number};
    let checkMasks: () => void;
    try {
      checkMasks = guardMaskCorrections(project);
      cut = await savedCut(project, req.get('X-Base-Hash'), req.body?.frame);
    } catch (error) {
      res.status(error instanceof Refused || error instanceof SourcePrivacyError ? error.status : 400)
        .json({error: error instanceof Error ? error.message : String(error)});
      return;
    }
    if (drawing) {
      res.status(429).json({error: 'Another frame is still being saved. Try again in a moment.'});
      return;
    }
    drawing = true;
    try {
      const picture = req.body?.withoutText === true ? {...cut.edit, texts: []} : cut.edit;
      const png = await draw(project, picture, cut.frame, left.signal);
      await withProjectWrite(project, () => publishWithSourcePrivacy(project, cut.edit, () => {
        if (DESKTOP) requireDesktopVideo(project);
        checkMasks();
        if (!left.signal.aborted) res.set('Cache-Control', 'no-store').type('png').send(png);
      }, cut.frame));
    } catch (error) {
      if (left.signal.aborted) return;
      if (error instanceof SourcePrivacyError || error instanceof DesktopDamageError) {
        res.status(error.status).json({error: error.message});
        return;
      }
      const safe = redactRenderError(error);
      console.error(`[frame ${project}]`, safe);
      const message = safe instanceof DesktopResourceError
        ? safe.message
        : 'The frame could not be drawn. Check that its recording is still in the project. The terminal running the editor has the details.';
      res.status(500).json({error: message});
    } finally {
      drawing = false;
    }
  });
}
