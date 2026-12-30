import {randomUUID} from 'node:crypto';
import type {Express, Response} from 'express';
import {isSelectedDirectory} from '../desktop/import.ts';
import {importBrowserProject} from './desktopMigration.ts';
import {readSkillFolder} from './skillFolder.ts';
import {SkillImportError} from './skillImportSource.ts';
import {registerSkillLibrary} from './skillLibrary.ts';
import {DESKTOP} from './paths.ts';

const unavailable = 'Cue couldn’t open the folder chooser. Try again from the editor.';
const timedOut = Symbol('chooser timeout');

// Registered after desktopHost authenticates the editor and the JSON parser runs.
// The browser never supplies a directory or receives one in the response.
export function registerDesktopTransfer(app: Express, preparePreviews: (videoId: string) => void): void {
  if (!DESKTOP || !process.parentPort) throw new Error('Import requires the desktop host.');
  const host = process.parentPort;
  let stopping = false;
  let busy = false;
  let pending: {id:string; finish:(directory:unknown) => void} | undefined;

  host.on('message', ({data}) => {
    if (data === 'shutdown') {
      stopping = true;
      pending?.finish(undefined);
      return;
    }
    if (!pending || data?.type !== 'browser-project' || data.id !== pending.id) return;
    pending.finish(Object.keys(data).length === 3 ? data.directory : undefined);
  });

  function choose(res: Response, type: 'choose-browser-project' | 'choose-skill-folder'): Promise<unknown> {
    return new Promise(resolve => {
      const id = randomUUID();
      const cancel = (): void => finish(undefined);
      const timer = setTimeout(() => finish(timedOut), 5 * 60_000);
      function finish(directory: unknown): void {
        clearTimeout(timer);
        res.off('close', cancel);
        pending = undefined;
        resolve(directory);
      }
      pending = {id, finish};
      res.once('close', cancel);
      try {
        host.postMessage({type, id});
      } catch {
        cancel();
      }
    });
  }

  const preview = registerSkillLibrary(app);
  const skillRoute = '/api/desktop/skills/folder';
  const projectRoute = '/api/desktop/import';
  app.post([projectRoute, skillRoute], async (req, res) => {
    const skill = req.originalUrl === skillRoute;
    res.set('Cache-Control', 'no-store');
    if ((!skill && req.originalUrl !== projectRoute) || !req.is('application/json') ||
        !req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length) {
      return res.status(400).json({error:'Choose a folder using the desktop app.'});
    }
    if (stopping) return res.status(503).json({error:unavailable});
    if (busy) return res.status(409).json({error:'A folder import is already in progress.'});

    busy = true;
    try {
      const directory = await choose(res, skill ? 'choose-skill-folder' : 'choose-browser-project');
      if (res.destroyed) return;
      if (directory === timedOut) return res.status(408).json({error:'The folder selection timed out. Choose the folder again.'});
      if (directory === null) return res.json({cancelled:true});
      if (stopping || !isSelectedDirectory(directory)) return res.status(503).json({error:unavailable});
      if (skill) return res.json(await preview(res,signal => readSkillFolder(directory,signal)));
      host.postMessage({importing: true});
      try {
        const imported = await importBrowserProject(directory);
        preparePreviews(imported.videoId);
        return res.json(imported);
      } finally {
        host.postMessage({importing: false});
      }
    } catch (error) {
      if (res.destroyed) return;
      if (skill) return res.status(422).json({error:error instanceof SkillImportError ? error.message :
        'Could not read this folder. Choose a skill you can open on this Mac.'});
      // The importer translates filesystem and media errors to path-free guidance.
      return res.status(422).json({error:error instanceof Error ? error.message : 'Could not verify this project.'});
    } finally {
      busy = false;
    }
  });
}
