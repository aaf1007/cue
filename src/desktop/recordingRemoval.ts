import type {AffectedVideo, RecordingUsage, RemovalRequest, RemovedRecording} from '../../shared/desktopRemoval.ts';
import {HttpError} from '../api.ts';
import {describeFile} from './recovery.ts';

export type RemovalClient = {
  usage: (projectId: string, mediaId: string, signal?: AbortSignal) => Promise<RecordingUsage>;
  remove: (projectId: string, mediaId: string, request: RemovalRequest) => Promise<void>;
  removed: (projectId: string, signal?: AbortSignal) => Promise<RemovedRecording[]>;
  restore: (projectId: string, mediaId: string) => Promise<void>;
  revealRemoved: (projectId: string, mediaId: string) => Promise<void>;
};
export type Review = {removed: true} | {removed: false; usage: RecordingUsage};
export type RemovalResult = {removed: boolean; usage?: RecordingUsage; problem?: string};
export type RestoreResult = {restored: boolean; rows?: RemovedRecording[]; problem?: string};
export type VideoRow = {id: string; title: string; distinction?: string; uses: string[]};

export const plural = (count: number, noun: string): string => count.toLocaleString() + ' ' + noun + (count === 1 ? '' : 's');
const foldTitle = (title: string): string => title.trim().normalize('NFC').toLowerCase();

function describeUses(video: AffectedVideo): string[] {
  const uses = [
    ...(video.current ? ['Used in the current cut'] : []),
    ...(video.versions ? ['Used in ' + plural(video.versions, 'automatic version')] : []),
    ...video.named.map(name => 'Used in named cut “' + name + '”'),
    ...(video.chats ? ['Used in ' + plural(video.chats, 'cut') + ' saved around an agent change'] : []),
    // Neither of these proves that the video uses this recording.
    ...(video.exporting ? ['Export running'] : []),
    ...video.unverified.map(path => 'Can’t verify: ' + describeFile(path)),
  ];
  return uses.length ? uses : ['Selected, but not used in a saved cut'];
}

export function describeVideos(videos: AffectedVideo[]): VideoRow[] {
  const titles = videos.map(video => foldTitle(video.title));
  return videos.map((video, index) => {
    const shared = titles.indexOf(titles[index]) !== titles.lastIndexOf(titles[index]);
    return {id: video.id, title: video.title, distinction: shared ? 'ID ' + video.id : undefined, uses: describeUses(video)};
  });
}

// Null until the creator has agreed to every video this takes the recording out of.
export function removalRequest({blockers, videos, detachVideoIds, token}: RecordingUsage, accepted: boolean): RemovalRequest | null {
  const shown = detachVideoIds.every(id => videos.some(video => video.id === id));
  if (blockers.length || !shown || (detachVideoIds.length && !accepted)) return null;
  return {token, detachVideoIds};
}

// A removed recording has no usage, so after a lost answer only the recovery folder explains the error.
export async function reviewRecording(
  client: RemovalClient, projectId: string, mediaId: string, signal: AbortSignal,
): Promise<Review> {
  try {
    return {removed: false, usage: await client.usage(projectId, mediaId, signal)};
  } catch (failure) {
    const rows = await client.removed(projectId, signal).catch(() => []);
    if (rows.some(row => row.mediaId === mediaId)) return {removed: true};
    throw failure;
  }
}

// Sends the removal once. After any failure, only a new review says what happened, and the
// creator has to confirm again.
export async function submitRemoval(
  client: RemovalClient, projectId: string, mediaId: string, request: RemovalRequest, signal: AbortSignal,
): Promise<RemovalResult> {
  try {
    await client.remove(projectId, mediaId, request);
    return {removed: true};
  } catch (failure) {
    const review = await reviewRecording(client, projectId, mediaId, signal).catch(() => null);
    if (!review) return {removed: false, problem: 'Cue couldn’t confirm the removal. Check again before you do anything else.'};
    if (review.removed) return review;
    const problem = failure instanceof HttpError ? failure.message + ' The recording was not removed.'
      : 'Cue lost the answer, so it checked again. The recording is still in the project. The first request may still finish.';
    return {...review, problem};
  }
}

// Also sent once. An error can follow a restore that finished, so the recovery folder decides.
export async function submitRestore(
  client: RemovalClient, projectId: string, mediaId: string, signal: AbortSignal,
): Promise<RestoreResult> {
  const failure: unknown = await client.restore(projectId, mediaId).then(() => null, error => error ?? new Error());
  const rows = await client.removed(projectId, signal).catch(() => undefined);
  if (!failure) return {restored: true, rows};
  if (!rows) return {restored: false, problem: 'Cue couldn’t confirm the restore. Check again before you do anything else.'};
  if (!rows.some(row => row.mediaId === mediaId)) return {restored: true, rows};
  const problem = failure instanceof HttpError ? failure.message
    : 'Cue lost the answer, so it checked again. The recording is still in the recovery folder. The first request may still finish.';
  return {restored: false, rows, problem};
}
