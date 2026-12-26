import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import type {Express, Request, Response} from 'express';
import type {DamagedVideo, DesktopDamage, DesktopRecovery, DesktopVideo, RecoveryRequest} from '../shared/desktopLibrary.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {totalFrames, type Clip, type EditDoc} from '../shared/types.ts';
import {desktopLibrary, desktopSourceAliases, setDesktopDamage} from './desktopLibrary.ts';
import {invalidatePrivatePreviews} from './desktopStorage.ts';
import {withProjectWrite} from './desktopWrites.ts';
import {projectPath} from './paths.ts';
import {initializeSourcePrivacy, registerSourceAlias, registerSourcePrivacy, sourcePrivacyRules} from './sourcePrivacy.ts';
import {validate} from './validate.ts';

const EDIT = 'edit.json';
const DAMAGED = '.studio/damaged';
// The same files whose masks sourcePrivacy.ts has to read before the project can open.
const RETAINED = [
  {kind: 'history', folder: '.studio/history', name: /^edit-(\d{13})\.json$/},
  {kind: 'named', folder: '.studio/kept', name: /^cut-(\d{13})\.json$/},
] as const;
const LOCKED: DesktopDamage = {message: 'Cue can’t verify this project’s privacy masks, so its footage and exports are closed. Its files were left intact.'};
const BROKEN: DesktopDamage = {message: 'This video’s saved cut is missing or damaged. Check its recovery options.'};

class RecoveryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Revision = NonNullable<DamagedVideo['revision']> & {text: string};
type Inspection = Omit<DamagedVideo, 'id' | 'title' | 'revision'> & {revision?: Revision};
const digest = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

async function optional<T>(result: Promise<T>): Promise<T | null> {
  try {
    return await result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// Throws when the masks in a saved cut can't all be read, by the rules sourcePrivacy.ts applies to it.
function readMasks(input: EditDoc): EditDoc {
  const {edit} = normalizeEdit(input);
  if (edit.clips.length !== input.clips.length) throw new Error('Part of the cut is missing.');
  sourceRulesForEdit(edit);
  return edit;
}

// Reading fills in or leaves out what it can't use. A version that lost something is never offered.
function isComplete(input: EditDoc, edit: EditDoc): boolean {
  try {
    validate(edit);
  } catch {
    return false;
  }
  return (input.version !== 2 || (Array.isArray(input.texts) && edit.texts.length >= input.texts.length))
    && (edit.sounds?.length ?? 0) === (input.sounds?.length ?? 0) && !edit.soundtrack === !input.soundtrack;
}

// Changes nothing. A file that can't be read at all throws: a permission or disk problem is not damage to repair.
async function inspectVideo(id: string): Promise<Inspection> {
  const files: DamagedVideo['files'] = [];
  const state: string[] = [];
  let revision: Revision | undefined;
  const current = await optional(fs.readFile(projectPath(id, EDIT)));
  state.push(current ? digest(current) : 'missing');
  if (!current) files.push({path: EDIT, problem: 'missing'});
  else {
    try {
      readMasks(JSON.parse(current.toString()));
    } catch {
      files.push({path: EDIT, problem: 'damaged'});
    }
  }
  const broken = files.length > 0;
  for (const {kind, folder, name} of RETAINED) {
    for (const file of (await optional(fs.readdir(projectPath(id, folder))) ?? []).sort()) {
      const stamp = Number(name.exec(file)?.[1]);
      if (!stamp) continue;
      const path = folder + '/' + file;
      const bytes = await fs.readFile(projectPath(id, path));
      state.push(path, digest(bytes));
      try {
        const saved = JSON.parse(bytes.toString());
        const input: EditDoc = kind === 'named' ? saved.edit : saved;
        const edit = readMasks(input);
        if (!broken || stamp <= (revision?.stamp ?? 0) || !isComplete(input, edit)) continue;
        revision = {
          stamp, kind, clips: edit.clips.length, texts: edit.texts.length, seconds: edit.clips.length ? totalFrames(edit) / edit.fps : 0,
          text: kind === 'named' ? JSON.stringify(input, null, 2) + '\n' : bytes.toString(),
        };
      } catch {
        files.push({path, problem: 'damaged'});
      }
    }
  }
  const action = broken ? (revision ? 'restore' : null) : files.length ? 'set-aside' : null;
  return {files, action, revision, masksUncertain: files.length > 0, token: digest(JSON.stringify(state))};
}

// A browser-era folder may hold footage that was never cut. Any other video was created with an edit.
async function lostCut({id, projectId}: DesktopVideo): Promise<boolean> {
  if (await optional(fs.stat(projectPath(id, EDIT)))) return false;
  if (id !== projectId || id.startsWith('import-')) return true;
  for (const {folder} of RETAINED) if ((await optional(fs.readdir(projectPath(id, folder))))?.length) return true;
  return false;
}

// What a file set aside earlier still says about masks. Read from its preserved copy on every launch, so
// quitting halfway through a recovery can't lose them. What can't be read was accepted by the creator.
async function registerPreservedMasks(id: string): Promise<void> {
  for (const name of await optional(fs.readdir(projectPath(id, DAMAGED))) ?? []) {
    const text = await fs.readFile(projectPath(id, DAMAGED + '/' + name), 'utf8');
    let edit: EditDoc;
    try {
      const saved = JSON.parse(text);
      edit = normalizeEdit(name.startsWith('cut-') ? saved.edit : saved).edit;
    } catch {
      continue;
    }
    const readable = (clip: Clip): boolean => {
      try {
        return sourceRulesForEdit({...edit, clips: [clip]}).length > 0;
      } catch {
        return false;
      }
    };
    const clips = edit.clips.flatMap(clip => (clip?.blur ?? []).map(box => ({...clip, blur: [box]}))).filter(readable);
    if (clips.length) await registerSourcePrivacy(id, {...edit, clips}, {unverified: true});
  }
}

async function verifyProtections(projectId: string, videos: DesktopVideo[]): Promise<void> {
  await initializeSourcePrivacy(videos.map(video => video.id));
  for (const {id} of videos) await registerPreservedMasks(id);
  for (const {sources: [first, ...others]} of await desktopSourceAliases(projectId)) {
    for (const src of others) await registerSourceAlias(projectId, first, src, {identical: true});
  }
  if ((await sourcePrivacyRules(projectId)).length) await invalidatePrivatePreviews(projectId);
}

const membersOf = async (projectId: string): Promise<DesktopVideo[]> =>
  (await desktopLibrary()).videos.filter(video => video.projectId === projectId);

// Never rejects: one project's damage must not stop the others from opening. The project closes unless every
// saved cut was read. A missing edit.json counts too, though the privacy scan skips it: a mask added by another
// tool may have been lost with it, and it could cover footage that the other videos show.
export async function openDesktopProject(projectId: string): Promise<void> {
  const videos = await membersOf(projectId);
  const damaged = new Map<string, DesktopDamage>();
  let locked = false;
  try {
    await verifyProtections(projectId, videos);
  } catch {
    locked = true;
  }
  for (const video of videos) {
    try {
      if (!locked && !await lostCut(video)) continue;
      const {files} = await inspectVideo(video.id);
      const missing = files.some(file => file.problem === 'missing');
      if (missing ? !await lostCut(video) : !files.length) continue;
      damaged.set(video.id, BROKEN);
      locked = true;
    } catch {
      locked = true;
    }
  }
  setDesktopDamage(projectId, damaged, locked ? LOCKED : undefined);
  if (locked) console.warn('Library project ' + projectId + ' needs recovery. Its files were left intact.');
}

async function report(projectId: string): Promise<DesktopRecovery> {
  const damage = (await desktopLibrary()).projects.find(project => project.id === projectId)?.damage;
  const videos: DamagedVideo[] = [];
  for (const video of await membersOf(projectId)) {
    if (!video.damage) continue;
    const {revision, ...found} = await inspectVideo(video.id);
    const {text: _, ...offered} = revision ?? {};
    videos.push({id: video.id, title: video.title, ...found, ...(revision ? {revision: offered as DamagedVideo['revision']} : {})});
  }
  return {projectId, ...(damage ? {damage} : {}), videos};
}

function recoveryRequest(body: unknown): RecoveryRequest {
  const {videoId, token, acceptUnverifiedMasks, ...rest} = (body ?? {}) as Record<string, unknown>;
  if (typeof videoId !== 'string' || typeof token !== 'string' || Object.keys(rest).length
    || (acceptUnverifiedMasks !== undefined && acceptUnverifiedMasks !== true)) throw new RecoveryError(400, 'Choose a video to recover.');
  return {videoId, token, acceptUnverifiedMasks};
}

async function recoverVideo(projectId: string, {videoId, token, acceptUnverifiedMasks}: RecoveryRequest): Promise<void> {
  const video = (await membersOf(projectId)).find(item => item.id === videoId);
  if (!video?.damage) throw new RecoveryError(400, 'This video doesn’t need recovery.');
  const {files, action, revision, masksUncertain, token: current} = await inspectVideo(videoId);
  if (token !== current) throw new RecoveryError(409, 'This video’s files changed. Check the recovery options again.');
  if (!action) throw new RecoveryError(422, 'No complete version of this cut is left. Restore its files from a backup, then check again.');
  if (masksUncertain && !acceptUnverifiedMasks) {
    throw new RecoveryError(400, 'Masks saved only in the missing or damaged file may be lost. Confirm this before recovering the video.');
  }
  const target = projectPath(videoId, EDIT);
  const replacement = projectPath(videoId, EDIT + '.' + randomUUID() + '.tmp');
  try {
    // On a full disk this fails first, with every original still in place.
    if (action === 'restore' && revision) await fs.writeFile(replacement, revision.text, {flag: 'wx', flush: true});
    await fs.mkdir(projectPath(videoId, DAMAGED), {recursive: true});
    if ((await inspectVideo(videoId)).token !== token) throw new RecoveryError(409, 'This video’s files changed. Check the recovery options again.');
    for (const {path, problem} of files) {
      if (problem === 'missing') continue;
      await fs.rename(projectPath(videoId, path), projectPath(videoId, DAMAGED + '/' + path.split('/').at(-1) + '.' + randomUUID()));
    }
    if (action === 'restore') await fs.rename(replacement, target);
  } finally {
    await fs.rm(replacement, {force: true}).catch(() => {});
  }
}

export function registerDesktopRecovery(app: Express): void {
  async function respond(req: Request, res: Response): Promise<void> {
    try {
      const id = String(req.params.id);
      if (!(await desktopLibrary()).projects.some(project => project.id === id)) throw new RecoveryError(400, 'Unknown project.');
      // Saves, history and named cuts take the same turn, so none lands between a check and its repair.
      res.json(await withProjectWrite(id, async () => {
        try {
          if (req.method === 'POST') await recoverVideo(id, recoveryRequest(req.body));
        } finally {
          await openDesktopProject(id);
        }
        return report(id);
      }));
    } catch (error) {
      if (error instanceof RecoveryError) res.status(error.status).json({error: error.message});
      else res.status(500).json({error: 'Cue couldn’t check or recover these files. Check permissions and free space, then try again.'});
    }
  }
  const route = '/api/desktop/projects/:id/recovery';
  app.get(route, respond);
  app.post(route, respond);
}
