import {recordingSources} from '../shared/visuals.ts';
import type {Express, Request, Response} from 'express';
import type {SpokenWord} from '../shared/captions.ts';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import {protectedSource, sourceRulesForMedia, type SourceRule} from '../shared/sourcePrivacy.ts';
import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {registerDesktopAgent} from './desktopAgent.ts';
import {registerTeamReplies} from './teamReply.ts';
import {registerCreatorSync} from './creatorSync.ts';
import {
  DesktopDamageError, desktopLibrary, isProjectRecording, mediaById, recordingState, registerDesktopLibrary, relinkDesktopMedia,
  requireDesktopMember, requireDesktopSource, requireDesktopVideo, videoMedia,
} from './desktopLibrary.ts';
import {openDesktopProject, registerDesktopRecovery} from './desktopRecovery.ts';
import {registerDesktopRemoval} from './desktopRemoval.ts';
import {recoverInterruptedImports} from './importRecovery.ts';
import {registerMaskCorrections} from './maskCorrections.ts';
import {getKeptCut, listKeptCuts} from './keptCuts.ts';
import {DESKTOP} from './paths.ts';
import {registerDesktopStorage} from './desktopStorage.ts';
import {cachedSpeech, speechIn} from './speech.ts';
import {protectedSourceFor, protectionGeneration, registerSourcePrivacy, SourcePrivacyError, sourcePrivacyRules} from './sourcePrivacy.ts';
import {getVersion, versionNames} from './versions.ts';

function withoutPosters<M extends MediaInfo>(media: M[], hidden: (src: string) => boolean): M[] {
  return media.map(row => hidden(row.src) ? {...row, thumb: null, protected: true} : row);
}

async function filterMedia(id: string, media: DesktopMedia[]): Promise<DesktopMedia[]> {
  return withoutPosters(media, await protectedSourceFor(id));
}

export async function editorMedia(id: string, edit: EditDoc, unreadable: string[]): Promise<{media: MediaInfo[]; sourceRules?: SourceRule[]}> {
  const media = await videoMedia(id, src => unreadable.push(src), edit);
  if (!DESKTOP) return {media};
  const paths = new Set([...media.map(item => item.src), ...recordingSources(edit)]);
  const rules = sourceRulesForMedia(await registerSourcePrivacy(id, edit), paths);
  return {media: withoutPosters(media, protectedSource(rules)), sourceRules: rules};
}

// Whether this video's own automatic or named versions use a recording. A damaged or
// pruned version proves nothing, and hides no proof in the others.
async function usedInSavedCut(id: string, src: string): Promise<boolean> {
  const usesSource = async (saved: Promise<EditDoc>): Promise<boolean> =>
    recordingSources(await saved.catch(() => null)).has(src);
  for (const name of (await versionNames(id)).reverse()) {
    if (await usesSource(getVersion(id, name.slice('edit-'.length, -'.json'.length)))) return true;
  }
  for (const {stamp} of (await listKeptCuts(id)).versions) {
    if (await usesSource(getKeptCut(id, String(stamp)))) return true;
  }
  return false;
}

// Reject new references to unselected or missing recordings. A missing file in an
// existing clip must not stop the creator saving an unrelated edit or removing it.
// Nor must a detached or missing one stop them restoring a cut that used it. That
// allows only this save: reading the file still goes through requireDesktopSource.
export async function validateRecordingChanges(id: string, edit: EditDoc, current: EditDoc | null): Promise<void> {
  const original = recordingSources(current);
  for (const src of recordingSources(edit)) {
    if (!/^raw\/[^/]+$/i.test(src)) throw new Error('Choose original footage from this video.');
    if (original.has(src)) continue;
    try {
      await requireDesktopSource(id, src);
    } catch (error) {
      if (!isProjectRecording(id, src) || !await usedInSavedCut(id, src)) throw error;
    }
  }
}

async function requireReadableSpeech(id: string, src: string, options: {library?: boolean}): Promise<void> {
  if (!DESKTOP || /^sounds\//i.test(src)) return;
  await requireDesktopSource(id, src, options);
  if ((await protectedSourceFor(id))(src)) throw new SourcePrivacyError('This recording is protected. Its transcript is hidden.');
}

export async function readSpeech(id: string, src: string, mode: 'cached' | 'transcribe', options: {library?: boolean} = {}) {
  await requireReadableSpeech(id, src, options);
  const words = mode === 'cached' ? await cachedSpeech(id, src) : await speechIn(id, src);
  await requireReadableSpeech(id, src, options);
  return {words};
}

// An explicit text-only lookup in Library. Automatic search, the player and agent
// context never call this route. A lookup cannot cross a change of masks or footage.
async function localWords(req: Request): Promise<{words: SpokenWord[]}> {
  const input = req.body;
  if (!input || Object.keys(input).length !== 1 || !['cached','transcribe'].includes(input.action)) {
    throw new Error('Choose whether to read or transcribe this recording.');
  }
  const id = String(req.params.id);
  const mediaId = String(req.params.mediaId);
  const before = await recordingState(id, mediaId);
  if (!before.stamp) throw new Error('The original recording is missing or has changed.');
  if (!protectedSource(await sourcePrivacyRules(id))(before.src)) {
    throw new SourcePrivacyError('The recording is no longer protected. Reopen it in Library.');
  }
  const generation = protectionGeneration(id);
  const words = input.action === 'cached' ? await cachedSpeech(id, before.src) : await speechIn(id, before.src);
  const after = await recordingState(id, mediaId);
  if (before.stamp !== after.stamp || before.src !== after.src || generation !== protectionGeneration(id)) {
    throw new SourcePrivacyError('The recording or its protections changed. Search again in Library.');
  }
  return {words};
}

function route(action: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await action(req));
    } catch (error) {
      res.status(error instanceof SourcePrivacyError || error instanceof DesktopDamageError ? error.status : 400).json({error: error instanceof Error ? error.message : 'Could not open the recording.'});
    }
  };
}

export async function registerDesktopRoutes(app: Express, {onRelink}: {
  onRelink?: (project: string, src: string) => void;
} = {}): Promise<void> {
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const imports = await recoverInterruptedImports();
  await registerDesktopLibrary(app, {filterMedia, incompleteImports: imports.left});
  // Before serving requests. A project whose masks can't be verified stays closed, and only that one.
  await Promise.all((await desktopLibrary()).projects.map(({id}) => openDesktopProject(id)));
  registerDesktopRecovery(app);
  registerDesktopRemoval(app);
  registerMaskCorrections(app);
  registerDesktopStorage(app);
  registerDesktopAgent(app);
  registerTeamReplies(app);
  registerCreatorSync(app);
  app.use('/api/project/:name', (req, res, next) => {
    try {
      const id = String(req.params.name);
      if (req.method === 'POST' && req.path === '/import') requireDesktopMember(id);
      else requireDesktopVideo(id);
    } catch (error) {
      if (error instanceof DesktopDamageError) res.status(error.status).json({error: error.message});
      else res.status(404).json({error: 'This video is no longer in the library.'});
      return;
    }
    next();
  });
  const recording = '/api/desktop/projects/:id/media/:mediaId';
  for (const method of ['get', 'post'] as const) {
    app[method](recording + '/words', route(async req => {
      const id = String(req.params.id);
      const row = await mediaById(id, String(req.params.mediaId));
      return readSpeech(id, row.src, method === 'get' ? 'cached' : 'transcribe', {library: true});
    }));
  }
  app.post(recording + '/local-words', route(localWords));
  app.post(recording + '/relink', route(async req => {
    if (!req.is('application/octet-stream')) throw new Error('Choose the original recording.');
    const id = String(req.params.id);
    const row = await relinkDesktopMedia(id, String(req.params.mediaId), req);
    onRelink?.(id, row.src);
    return (await filterMedia(id, [row]))[0];
  }));
}

// Only the composition may use protected files for playback. Browsing, scrubbing
// raw footage and posters use plain media URLs and get no recording in that case.
export async function allowDesktopMedia(id: string, rel: string, composition: boolean, {library = false} = {}): Promise<boolean> {
  requireDesktopMember(id); // refuses damaged videos and closed projects
  if (!/^(?:raw|mezz|proxies|mattes|thumbs)\//.test(rel)) {
    requireDesktopVideo(id);
    return /^(?:out|pictures|music|sounds|voice|images|audio)\/[^/]+$/.test(rel);
  }
  await requireDesktopSource(id, rel, {library: library && !composition});
  if (composition && !rel.startsWith('thumbs/')) {
    requireDesktopVideo(id);
    return true;
  }
  return !(await protectedSourceFor(id))(rel);
}
