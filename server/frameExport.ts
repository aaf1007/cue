// One frame of the saved cut as a full-size PNG, drawn by the composition the MP4 uses. The picture goes
// straight back to the editor: nothing is written to the project.
import fs from 'node:fs/promises';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import type {Express, Request, Response} from 'express';
import {normalizeEdit} from '../shared/texts.ts';
import {totalFrames, type EditDoc} from '../shared/types.ts';
import {cachedBundle} from './bundle.ts';
import {editHash} from './chat.ts';
import {matteUrls} from './mattes.ts';
import {pictureUrls} from './pictures.ts';
import {renderSource} from './media.ts';
import {HOST, PORT, STUDIO, mediaUrl, projectPath} from './paths.ts';
import {validate} from './validate.ts';

export type DrawFrame = (project: string, edit: EditDoc, frame: number, signal: AbortSignal) => Promise<Buffer>;

// System Chrome, as in render.ts (the bundled headless shell hangs on this Mac).
const browser = {
  browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing' as const,
};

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
  if (!edit.clips.length) throw new Refused(400, 'Add a clip before saving a frame.');
  if (frame >= totalFrames(edit)) throw new Refused(400, 'This frame is after the end of the cut.');
  return {edit, frame};
}

const drawFrame: DrawFrame = async (project, edit, frame, signal) => {
  const serveUrl = await cachedBundle(STUDIO);
  // The files an MP4 reads: a fresh full-resolution mezzanine, else the original. Never the preview proxies.
  const origin = `http://${HOST}:${PORT}`;
  const urls: Record<string, string> = await pictureUrls(project, edit, origin);
  for (const {src} of edit.clips) {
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
    try {
      cut = await savedCut(project, req.get('X-Base-Hash'), req.body?.frame);
    } catch (error) {
      res.status(error instanceof Refused ? error.status : 400).json({error: error instanceof Error ? error.message : String(error)});
      return;
    }
    if (drawing) {
      res.status(429).json({error: 'Another frame is still being saved. Try again in a moment.'});
      return;
    }
    drawing = true;
    try {
      const png = await draw(project, cut.edit, cut.frame, left.signal);
      if (!left.signal.aborted) res.set('Cache-Control', 'no-store').type('png').send(png);
    } catch (error) {
      if (left.signal.aborted) return;
      console.error(`[frame ${project}]`, error);
      res.status(500).json({error: 'The frame could not be drawn. Check that its recording is still in the project. The terminal running the editor has the details.'});
    } finally {
      drawing = false;
    }
  });
}
