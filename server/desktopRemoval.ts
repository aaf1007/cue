import {validVisuals, type Visual} from '../shared/visuals.ts';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import type {Express, Request, Response} from 'express';
import type {DesktopVideo} from '../shared/desktopLibrary.ts';
import {
  REMOVAL_BLOCKERS, type AffectedVideo, type RecordingUsage, type RemovalBlocker, type RemovalRequest, type RemovedRecording,
} from '../shared/desktopRemoval.ts';
import {foldSourceName} from '../shared/sourcePrivacy.ts';
import {isRendering} from '../shared/types.ts';
import {
  DesktopDamageError, LibraryError, proveRecording, recordingState, removedRecordings, removeRecording, restoreRecording,
} from './desktopLibrary.ts';
import {invalidatePrivatePreviews} from './desktopStorage.ts';
import {withProjectWrite} from './desktopWrites.ts';
import {UnknownLibraryMember, projectPath} from './paths.ts';
import {renderStatus} from './renderJobs.ts';
import {protectedSourceFor, registerSourceAlias, SourcePrivacyError} from './sourcePrivacy.ts';

export {removedRecordingFile} from './desktopLibrary.ts';

class RemovalError extends Error {
  readonly status: 400 | 409;
  constructor(status: 400 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// Every folder a cut can come back from. Anything in them that is neither a cut nor one of Cue's own
// interrupted writes might be a cut under another name, so it stops a removal.
const SAVED = [
  {kind: 'versions', folder: '.studio/history', name: /^edit-\d{13}\.json$/, unfinished: /^edit-\d{13}\.json\.[\w-]+\.tmp$/},
  {kind: 'named', folder: '.studio/kept', name: /^cut-\d{13}\.json$/, unfinished: /^\.keep-[\w-]+\.tmp$/},
  {kind: 'chats', folder: '.studio/turns', name: /^[\w-]{4,64}(\.after)?\.json$/, unfinished: null},
  {kind: 'set-aside', folder: '.studio/damaged', name: /^(edit|cut)[\w.-]+$/, unfinished: null},
] as const;

type SavedCut = {name?: unknown; edit?: unknown};
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function filesIn(id: string, folder: string): Promise<string[]> {
  try {
    return (await fs.readdir(projectPath(id, folder))).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

// Read as written. normalizeEdit drops what it can't use, and a dropped shot could be the one that matters.
function usesRecording(edit: unknown, src: string): boolean {
  const {clips} = (edit ?? {}) as {clips?: unknown};
  if (!Array.isArray(clips)) throw new Error('Not a cut.');
  const sources = clips.flatMap((clip: {src?: unknown; visuals?:Visual[]} | null) => {
    if (typeof clip?.src !== 'string' || !/^raw\/[^/]+$/i.test(clip.src)) throw new Error('A shot has no recording.');
    if (clip.visuals !== undefined && !validVisuals(clip.visuals)) throw new Error('Invalid visual layer.');
    return [foldSourceName(clip.src), ...clip.visuals?.flatMap(item => item.kind === 'punch' ? [] : [foldSourceName(item.src)]) ?? []];
  });
  return sources.includes(foldSourceName(src));
}

async function inspectVideo({id, projectId, title, mediaIds}: DesktopVideo, mediaId: string, src: string): Promise<AffectedVideo> {
  const video: AffectedVideo = {
    id, title, selected: mediaIds.includes(mediaId), current: false, versions: 0, named: [], chats: 0, exporting: false, unverified: [],
  };
  let saved = 0;
  for (const {kind, folder, name, unfinished} of SAVED) {
    let files: string[];
    try {
      files = await filesIn(id, folder);
    } catch {
      video.unverified.push(folder);
      continue;
    }
    for (const file of files) {
      if (file === '.DS_Store' || unfinished?.test(file)) continue;
      saved++;
      const rel = folder + '/' + file;
      try {
        if (!name.test(file)) throw new Error('Unknown file.');
        const data: SavedCut | null = JSON.parse(await fs.readFile(projectPath(id, rel), 'utf8'));
        if (!usesRecording(kind === 'named' || file.startsWith('cut-') ? data?.edit : data, src)) continue;
        if (kind === 'named') video.named.push(typeof data?.name === 'string' ? data.name : file);
        else if (kind === 'set-aside') video.unverified.push(rel);
        else video[kind]++;
      } catch {
        video.unverified.push(rel);
      }
    }
  }
  try {
    video.current = usesRecording(JSON.parse(await fs.readFile(projectPath(id, 'edit.json'), 'utf8')), src);
  } catch (error) {
    // Only a browser-era folder can hold footage that was never cut.
    const neverCut = (error as NodeJS.ErrnoException).code === 'ENOENT' && id === projectId && !id.startsWith('import-') && !saved;
    if (!neverCut) video.unverified.push('edit.json');
  }
  try {
    video.exporting = isRendering(renderStatus(id));
  } catch {
    video.unverified.push('.studio/exports');
  }
  return video;
}

type Review = {usage: RecordingUsage; check: () => void};

// Takes no lock and changes nothing. Call it under withProjectWrite, which every save of a cut goes through.
async function review(projectId: string, mediaId: string): Promise<Review> {
  const {src, size, stamp, videos: siblings} = await recordingState(projectId, mediaId);
  const hidden = await protectedSourceFor(projectId);
  const inspected: AffectedVideo[] = [];
  for (const video of siblings) inspected.push(await inspectVideo(video, mediaId, src));

  const inUse = (video: AffectedVideo): boolean => video.current || video.versions + video.named.length + video.chats > 0;
  const blocking: Record<RemovalBlocker, boolean> = {
    'in-use': inspected.some(inUse),
    exporting: inspected.some(video => video.exporting),
    protected: stamp !== null && hidden(src), // a missing or linked file is always hidden, masked or not
    unverified: inspected.some(video => video.unverified.length > 0),
    unavailable: stamp === null,
  };
  const videos = inspected.filter(video => video.selected || inUse(video) || video.exporting || video.unverified.length > 0);
  const reviewed: Omit<RecordingUsage, 'token'> = {
    projectId, mediaId, filename: src.slice('raw/'.length), size, videos,
    blockers: (Object.keys(blocking) as RemovalBlocker[]).filter(name => blocking[name]),
    detachVideoIds: videos.filter(video => video.selected).map(video => video.id),
  };
  return {
    usage: {...reviewed, token: digest([reviewed, stamp])},
    // An export or a mask doesn't wait for the locks a removal holds, so look again right before the move.
    check: () => {
      if (siblings.some(({id}) => isRendering(renderStatus(id)))) throw new RemovalError(409, REMOVAL_BLOCKERS.exporting);
      if (hidden(src)) throw new RemovalError(409, REMOVAL_BLOCKERS.protected);
    },
  };
}

function removalRequest(body: unknown): RemovalRequest {
  const {token, detachVideoIds, ...rest} = (body ?? {}) as Record<string, unknown>;
  if (typeof token !== 'string' || !Array.isArray(detachVideoIds) || !detachVideoIds.every(id => typeof id === 'string')
    || Object.keys(rest).length) throw new RemovalError(400, 'Review where this recording is used first.');
  return {token, detachVideoIds};
}

async function remove(projectId: string, mediaId: string, {token, detachVideoIds}: RemovalRequest): Promise<{removed: true}> {
  // Only so that a long read happens outside the locks. The review inside them reports what is wrong.
  await proveRecording(projectId, mediaId).catch(() => {});
  await withProjectWrite(projectId, () => removeRecording(projectId, mediaId, async () => {
    const {usage, check} = await review(projectId, mediaId);
    const [blocker] = usage.blockers;
    if (blocker) throw new RemovalError(409, REMOVAL_BLOCKERS[blocker]);
    const confirmed = [...detachVideoIds].sort().join() === [...usage.detachVideoIds].sort().join();
    if (token !== usage.token || !confirmed) {
      throw new RemovalError(409, 'Where this recording is used has changed. Review the list again.');
    }
    return {detach: usage.detachVideoIds, check};
  }));
  return {removed: true};
}

async function restore(projectId: string, mediaId: string): Promise<{restored: true}> {
  // A mask added to identical footage meanwhile covers this recording and its old previews too.
  await restoreRecording(projectId, mediaId, async (id, oldSrc, newSrc, proof) => {
    await registerSourceAlias(id, oldSrc, newSrc, proof);
    await invalidatePrivatePreviews(id);
  });
  return {restored: true};
}

async function listRemoved(projectId: string): Promise<RemovedRecording[]> {
  return (await removedRecordings(projectId)).map(({id, src, ...row}) => ({mediaId: id, filename: src.slice('raw/'.length), ...row}));
}

function route(action: (projectId: string, mediaId: string, body: unknown) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await action(String(req.params.id), String(req.params.mediaId), req.body));
    } catch (error) {
      if (error instanceof RemovalError || error instanceof DesktopDamageError || error instanceof SourcePrivacyError) {
        res.status(error.status).json({error: error.message});
      } else if (error instanceof LibraryError || error instanceof UnknownLibraryMember) res.status(400).json({error: error.message});
      else res.status(500).json({error: 'Cue couldn’t check or move this recording. Check permissions and free space, then try again.'});
    }
  };
}

export function registerDesktopRemoval(app: Express): void {
  const project = '/api/desktop/projects/:id';
  app.get(project + '/media/:mediaId/usage', route(async (id, mediaId) => {
    await recordingState(id, mediaId); // a file touched in Finder is read whole here, not while saves wait
    return (await withProjectWrite(id, () => review(id, mediaId))).usage;
  }));
  app.post(project + '/media/:mediaId/remove', route((id, mediaId, body) => remove(id, mediaId, removalRequest(body))));
  app.get(project + '/removed', route(listRemoved));
  app.post(project + '/removed/:mediaId/restore', route(restore));
}
