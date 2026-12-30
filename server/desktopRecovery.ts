import {recordingSources} from '../shared/visuals.ts';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import type {Express, Request, Response} from 'express';
import type {
  DamagedVideo, DesktopDamage, DesktopRecovery, DesktopVideo, DraftOffer, DraftReviewRequest, RecoveryRequest,
} from '../shared/desktopLibrary.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {normalizeEdit, orderEdit} from '../shared/texts.ts';
import {timelineFrames, type Clip, type EditDoc} from '../shared/types.ts';
import {desktopLibrary, desktopSourceAliases, desktopVideoSources, setDesktopDamage, verifyDesktopMembership} from './desktopLibrary.ts';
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
const MISPLACED: DesktopDamage = {message: 'A video folder is missing or belongs to another video, so this project’s footage and exports are closed. Put the right folder back, then check again. If it stays closed, reopen Cue.'};
const CHANGED = 'This video’s files changed. Check the recovery options again.';
const BROKEN: DesktopDamage = {message: 'This video’s saved cut is missing or damaged. Check its recovery options.'};

class RecoveryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Revision = NonNullable<DamagedVideo['revision']> & {text: string};
type Inspection = Omit<DamagedVideo, 'id' | 'title' | 'revision'> & {revision?: Revision; digests: Map<string, string>};
const secondsOf = (edit: EditDoc): number => timelineFrames(edit) / edit.fps;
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
    && (input.comments === undefined || (Array.isArray(input.comments) && input.comments.length === (edit.comments?.length ?? 0)))
    && (input.sounds === undefined || (Array.isArray(input.sounds) && input.sounds.length === (edit.sounds?.length ?? 0)))
    && !edit.soundtrack === !input.soundtrack;
}

// Changes nothing. A file that can't be read at all throws: a permission or disk problem is not damage to repair.
async function inspectVideo(id: string): Promise<Inspection> {
  const files: DamagedVideo['files'] = [];
  const digests = new Map<string, string>();
  let revision: Revision | undefined;
  const current = await optional(fs.readFile(projectPath(id, EDIT)));
  digests.set(EDIT, current ? digest(current) : 'missing');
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
      digests.set(path, digest(bytes));
      try {
        const saved = JSON.parse(bytes.toString());
        const input: EditDoc = kind === 'named' ? saved.edit : saved;
        const edit = readMasks(input);
        if (!broken || stamp <= (revision?.stamp ?? 0) || !isComplete(input, edit)) continue;
        revision = {
          stamp, kind, clips: edit.clips.length, texts: edit.texts.length, seconds: secondsOf(edit),
          text: kind === 'named' ? JSON.stringify(input, null, 2) + '\n' : bytes.toString(),
        };
      } catch {
        files.push({path, problem: 'damaged'});
      }
    }
  }
  const action = broken ? (revision ? 'restore' : null) : files.length ? 'set-aside' : null;
  return {files, action, revision, masksUncertain: files.length > 0, digests, token: digest(JSON.stringify([...digests]))};
}

// A browser-era folder may hold footage that was never cut. Any other video was created with an edit.
async function lostCut({id, projectId}: DesktopVideo): Promise<boolean> {
  if (await optional(fs.stat(projectPath(id, EDIT)))) return false;
  if (id !== projectId || id.startsWith('import-')) return true;
  for (const {folder} of RETAINED) if ((await optional(fs.readdir(projectPath(id, folder))))?.length) return true;
  // A repair that stopped after moving the damaged cut can leave no other sign of it.
  return (await optional(fs.readdir(projectPath(id, DAMAGED))) ?? []).some(name => name.startsWith(EDIT + '.'));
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

// A folder can be replaced while Cue is open, with a backup of another video. Nothing in it may be read as this
// video's, or changed, before its own record says whose it is.
async function requireMembership(projectId: string): Promise<void> {
  try {
    await verifyDesktopMembership(projectId);
  } catch {
    throw new RecoveryError(409, MISPLACED.message);
  }
}

// Never rejects: one project's damage must not stop the others from opening. The project closes unless every
// saved cut was read. A missing edit.json counts too, though the privacy scan skips it: a mask added by another
// tool may have been lost with it, and it could cover footage that the other videos show.
export async function openDesktopProject(projectId: string): Promise<void> {
  const damaged = new Map<string, DesktopDamage>();
  try {
    await requireMembership(projectId);
  } catch {
    setDesktopDamage(projectId, damaged, MISPLACED);
    return console.warn('Library project ' + projectId + ' has a missing or misplaced video folder. Its files were left intact.');
  }
  const videos = await membersOf(projectId);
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
    const {revision, digests: _digests, ...found} = await inspectVideo(video.id);
    const {text: _text, ...offered} = revision ?? {};
    videos.push({id: video.id, title: video.title, ...found, ...(revision ? {revision: offered as DamagedVideo['revision']} : {})});
  }
  if (videos.length) await requireMembership(projectId);
  return {projectId, ...(damage ? {damage} : {}), videos};
}

function recoveryRequest(body: unknown): RecoveryRequest {
  const {videoId, token, draftReceipt, acceptUnverifiedMasks, ...rest} = (body ?? {}) as Record<string, unknown>;
  if (typeof videoId !== 'string' || typeof token !== 'string' || Object.keys(rest).length
    || (draftReceipt !== undefined && typeof draftReceipt !== 'string')
    || (acceptUnverifiedMasks !== undefined && acceptUnverifiedMasks !== true)) throw new RecoveryError(400, 'Choose a video to recover.');
  return {videoId, token, draftReceipt, acceptUnverifiedMasks};
}

function draftRequest(body: unknown): DraftReviewRequest {
  const {videoId, token, draft, ...rest} = (body ?? {}) as Record<string, unknown>;
  const {project, edit, ...more} = (draft ?? {}) as Record<string, unknown>;
  if (typeof videoId !== 'string' || typeof token !== 'string' || project !== videoId
    || Object.keys(rest).length || Object.keys(more).length) throw new RecoveryError(400, 'Choose a draft of this video.');
  return {videoId, token, draft: {project: videoId, edit: edit as EditDoc}};
}

// The files as the creator last saw them, or a refusal.
async function inspectDamaged(projectId: string, {videoId, token}: {videoId: string; token: string}): Promise<Inspection> {
  await requireMembership(projectId);
  const video = (await membersOf(projectId)).find(item => item.id === videoId);
  if (!video?.damage) throw new RecoveryError(400, 'This video doesn’t need recovery.');
  const found = await inspectVideo(videoId);
  if (found.token !== token) throw new RecoveryError(409, CHANGED);
  return found;
}

// Only names are compared, so reviewing a draft gives no access to footage in a closed project.
function readDraft(videoId: string, input: EditDoc): EditDoc {
  const allowed = new Set(desktopVideoSources(videoId));
  try {
    const edit = readMasks(input);
    // The editor keeps only sound cuts. One that needs fixing, masks included, isn't what it wrote.
    if (!normalizeEdit(input).warnings.length && isComplete(input, edit) && [...recordingSources(edit)].every(src => allowed.has(src))) return edit;
  } catch { /* Refused below. */ }
  throw new RecoveryError(422, 'This draft is incomplete or uses recordings that aren’t in this video, so it can’t replace the lost cut.');
}

// The last draft reviewed for each video, by video ID, so what is restored is exactly what was reviewed.
const DRAFT_LIMIT = 4;
const DRAFT_MS = 15 * 60_000;
type ReviewedDraft = {receipt: string; token: string; text: string; expires: number};
const drafts = new Map<string, ReviewedDraft>();

function keepDraft(videoId: string, draft: Omit<ReviewedDraft, 'expires'>): void {
  drafts.delete(videoId); // the newest goes last
  drafts.set(videoId, {...draft, expires: Date.now() + DRAFT_MS});
  for (const [id, {expires}] of drafts) if (drafts.size > DRAFT_LIMIT || expires <= Date.now()) drafts.delete(id);
}

// Writes nothing. A saved version always comes first: the editor offers the draft once that one is open.
async function reviewDraft(projectId: string, {videoId, token, draft}: DraftReviewRequest): Promise<DraftOffer> {
  const {files, action} = await inspectDamaged(projectId, {videoId, token});
  if (action || !files.some(file => file.path === EDIT)) throw new RecoveryError(400, 'This video can be recovered from its saved files.');
  const edit = readDraft(videoId, draft.edit);
  const receipt = randomUUID();
  keepDraft(videoId, {receipt, token, text: JSON.stringify(orderEdit(edit), null, 2) + '\n'});
  return {
    videoId, token, receipt, clips: edit.clips.length, texts: edit.texts.length, seconds: secondsOf(edit),
    masks: edit.clips.reduce((count, clip) => count + (clip.blur?.length ?? 0), 0),
  };
}

function takeDraft({videoId, token, draftReceipt}: RecoveryRequest): string {
  const draft = drafts.get(videoId);
  if (!draft || draft.receipt !== draftReceipt || draft.token !== token || draft.expires <= Date.now()) throw new RecoveryError(410, 'Review this draft again before you restore it.');
  drafts.delete(videoId);
  return draft.text;
}

// Never replaces a file that another tool saves meanwhile. A link would be atomic, but quitting before its second
// name is removed leaves a cut that Cue refuses to read. A partly written one is only damaged, and can be repaired.
async function writeExclusive(id: string, path: string, data: string | Buffer): Promise<boolean> {
  try {
    await fs.writeFile(projectPath(id, path), data, {flag: 'wx', flush: true});
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

// The file can be replaced between its last check and the move, so what was moved is checked again.
async function setAside(id: string, path: string, expected: string | undefined): Promise<void> {
  const aside = DAMAGED + '/' + path.split('/').at(-1) + '.' + randomUUID();
  await fs.rename(projectPath(id, path), projectPath(id, aside));
  const bytes = await fs.readFile(projectPath(id, aside));
  if (digest(bytes) === expected) return;
  // With a newer file already in its place, the moved one stays preserved.
  if (await writeExclusive(id, path, bytes)) await fs.rm(projectPath(id, aside));
  throw new RecoveryError(409, CHANGED);
}

async function recoverVideo(projectId: string, request: RecoveryRequest): Promise<void> {
  const {videoId, token, draftReceipt, acceptUnverifiedMasks} = request;
  const {files, action, revision, masksUncertain, digests} = await inspectDamaged(projectId, request);
  if (!action && !draftReceipt) throw new RecoveryError(422, 'No complete version of this cut is left. Restore its files from a backup, then check again.');
  if (masksUncertain && !acceptUnverifiedMasks) {
    throw new RecoveryError(400, 'Masks saved only in the missing or damaged file may be lost. Confirm this before recovering the video.');
  }
  const text = draftReceipt ? takeDraft(request) : revision?.text;
  const replacement = projectPath(videoId, EDIT + '.' + randomUUID() + '.tmp');
  try {
    // On a full disk this fails first, with every original still in place.
    if (text !== undefined) await fs.writeFile(replacement, text, {flag: 'wx', flush: true});
    await fs.mkdir(projectPath(videoId, DAMAGED), {recursive: true});
    await requireMembership(projectId);
    if ((await inspectVideo(videoId)).token !== token) throw new RecoveryError(409, CHANGED);
    for (const {path, problem} of files) if (problem === 'damaged') await setAside(videoId, path, digests.get(path));
    if (text === undefined) return;
    await fs.rm(replacement); // frees the space it proved was there
    if (!await writeExclusive(videoId, EDIT, text)
      || await fs.readFile(projectPath(videoId, EDIT), 'utf8') !== text) throw new RecoveryError(409, CHANGED);
  } finally {
    await fs.rm(replacement, {force: true}).catch(() => {});
  }
}

export function registerDesktopRecovery(app: Express): void {
  const route = (work: (id: string, body: unknown) => Promise<unknown>) => async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      if (!(await desktopLibrary()).projects.some(project => project.id === id)) throw new RecoveryError(400, 'Unknown project.');
      // Saves, history and named cuts take the same turn, so none lands between a check and its repair.
      res.json(await withProjectWrite(id, () => work(id, req.body)));
    } catch (error) {
      if (error instanceof RecoveryError) res.status(error.status).json({error: error.message});
      else res.status(500).json({error: 'Cue couldn’t check or recover these files. Check permissions and free space, then try again.'});
    }
  };
  async function check(id: string): Promise<DesktopRecovery> {
    await openDesktopProject(id);
    return report(id);
  }
  const path = '/api/desktop/projects/:id/recovery';
  app.get(path, route(check));
  app.post(path, route(async (id, body) => {
    try {
      await recoverVideo(id, recoveryRequest(body));
    } catch (error) {
      await openDesktopProject(id);
      throw error;
    }
    return check(id);
  }));
  app.post(path + '/draft', route((id, body) => reviewDraft(id, draftRequest(body))));
}
