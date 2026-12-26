import type {Express, Request, Response} from 'express';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import {protectedSource, sourceRulesForMedia, type SourceRule} from '../shared/sourcePrivacy.ts';
import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {registerDesktopAgent} from './desktopAgent.ts';
import {
  desktopLibrary, desktopSourceAliases, mediaById, registerDesktopLibrary, relinkDesktopMedia,
  requireDesktopMember, requireDesktopSource, requireDesktopVideo, videoMedia,
} from './desktopLibrary.ts';
import {DESKTOP} from './paths.ts';
import {invalidatePrivatePreviews, registerDesktopStorage} from './desktopStorage.ts';
import {cachedSpeech, speechIn} from './speech.ts';
import {
  initializeSourcePrivacy, protectedSourceFor, registerSourceAlias, registerSourcePrivacy, SourcePrivacyError, sourcePrivacyRules,
} from './sourcePrivacy.ts';

function withoutPosters<M extends MediaInfo>(media: M[], hidden: (src: string) => boolean): M[] {
  return media.map(row => hidden(row.src) ? {...row, thumb: null, protected: true} : row);
}

async function filterMedia(id: string, media: DesktopMedia[]): Promise<DesktopMedia[]> {
  return withoutPosters(media, await protectedSourceFor(id));
}

export async function editorMedia(id: string, edit: EditDoc, unreadable: string[]): Promise<{media: MediaInfo[]; sourceRules?: SourceRule[]}> {
  const media = await videoMedia(id, src => unreadable.push(src), edit);
  if (!DESKTOP) return {media};
  const paths = new Set([...media, ...edit.clips].map(item => item.src));
  const rules = sourceRulesForMedia(await registerSourcePrivacy(id, edit), paths);
  return {media: withoutPosters(media, protectedSource(rules)), sourceRules: rules};
}

// Reject new references to unselected or missing recordings. A missing file in an
// existing clip must not stop the creator saving an unrelated edit or removing it.
export async function validateRecordingChanges(id: string, edit: EditDoc, current: EditDoc | null): Promise<void> {
  const original = new Set(current?.clips.map(clip => clip.src));
  for (const src of new Set(edit.clips.map(clip => clip.src))) {
    if (!/^raw\/[^/]+$/i.test(src)) throw new Error('Choose original footage from this video.');
    if (!original.has(src)) await requireDesktopSource(id, src);
  }
}

async function requireReadableSpeech(id: string, src: string): Promise<void> {
  if (!DESKTOP || /^sounds\//i.test(src)) return;
  await requireDesktopSource(id, src);
  if ((await protectedSourceFor(id))(src)) throw new SourcePrivacyError('This recording is protected. Its transcript is hidden.');
}

export async function readSpeech(id: string, src: string, mode: 'cached' | 'transcribe') {
  await requireReadableSpeech(id, src);
  const words = mode === 'cached' ? await cachedSpeech(id, src) : await speechIn(id, src);
  await requireReadableSpeech(id, src);
  return {words};
}

function route(action: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await action(req));
    } catch (error) {
      res.status(error instanceof SourcePrivacyError ? error.status : 400).json({error: error instanceof Error ? error.message : 'Could not open the recording.'});
    }
  };
}

export async function registerDesktopRoutes(app: Express): Promise<void> {
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  await registerDesktopLibrary(app, {filterMedia});
  const library = await desktopLibrary();
  await initializeSourcePrivacy(library.videos.map(video => video.id));
  for (const {projectId, sources: [first, ...others]} of await desktopSourceAliases()) {
    for (const src of others) await registerSourceAlias(projectId, first, src, {identical: true});
  }
  for (const {id} of library.projects) {
    if ((await sourcePrivacyRules(id)).length) await invalidatePrivatePreviews(id);
  }
  registerDesktopStorage(app);
  registerDesktopAgent(app);
  app.use('/api/project/:name', (req, res, next) => {
    try {
      const id = String(req.params.name);
      if (req.method === 'POST' && req.path === '/import') requireDesktopMember(id);
      else requireDesktopVideo(id);
    } catch {
      res.status(404).json({error: 'This video is no longer in the library.'});
      return;
    }
    next();
  });
  const recording = '/api/desktop/projects/:id/media/:mediaId';
  for (const method of ['get', 'post'] as const) {
    app[method](recording + '/words', route(async req => {
      const id = String(req.params.id);
      const row = await mediaById(id, String(req.params.mediaId));
      return readSpeech(id, row.src, method === 'get' ? 'cached' : 'transcribe');
    }));
  }
  app.post(recording + '/relink', route(async req => {
    if (!req.is('application/octet-stream')) throw new Error('Choose the original recording.');
    const id = String(req.params.id);
    const row = await relinkDesktopMedia(id, String(req.params.mediaId), req);
    return (await filterMedia(id, [row]))[0];
  }));
}

// Only the composition may use protected files for playback. Browsing, scrubbing
// raw footage and posters use plain media URLs and get no recording in that case.
export async function allowDesktopMedia(id: string, rel: string, composition: boolean): Promise<boolean> {
  if (!/^(?:raw|mezz|proxies|mattes|thumbs)\//.test(rel)) {
    requireDesktopVideo(id);
    return /^(?:out|pictures|music|sounds|voice|images|audio)\/[^/]+$/.test(rel);
  }
  await requireDesktopSource(id, rel);
  if (composition && !rel.startsWith('thumbs/')) {
    requireDesktopVideo(id);
    return true;
  }
  return !(await protectedSourceFor(id))(rel);
}
