import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {insertSource, InvalidSourceRange} from './mediaEdit.ts';

// What was on screen when Insert was pressed: the recordings in play order, the common length, and the
// shot they go after (unset: the end of the cut).
export type BatchRequest = {sources: MediaInfo[]; seconds: number; afterId?: string};
type BatchOptions = {edit: EditDoc; library: MediaInfo[]; request: BatchRequest};

export const DEFAULT_SECONDS = 2.5; // as quick add
export const MIN_SECONDS = 0.1;

export const isUsable = (source: MediaInfo): boolean => Number.isFinite(source.duration) && source.duration > 0;
export const isShotLength = (seconds: number): boolean => Number.isFinite(seconds) && seconds >= MIN_SECONDS;
export const shotSeconds = (source: MediaInfo, seconds: number): number => Math.min(seconds, source.duration);
// Still the recording that was picked. A preview copy or thumbnail finishing meanwhile doesn't count.
export const isCurrent = (source: MediaInfo, library: MediaInfo[]): boolean =>
  library.some(item => item.src === source.src && item.duration === source.duration);

// All the shots or none: every check runs before the cut is returned, and it is built on the current
// one. Like quick adds made one after another, the result points at the last new shot.
export function insertBatch({edit, library, request}: BatchOptions): ReturnType<typeof insertSource> {
  const {sources, seconds, afterId} = request;
  if (!isShotLength(seconds)) throw new InvalidSourceRange(`Choose a length of ${MIN_SECONDS} seconds or more.`);
  if (!sources.length || !sources.every(source => isCurrent(source, library))) {
    throw new InvalidSourceRange('The recordings changed. Pick them again.');
  }
  if (afterId !== undefined && !edit.clips.some(clip => clip.id === afterId)) {
    throw new InvalidSourceRange('The selected shot is no longer in the cut. Choose where to add again.');
  }
  const add = (doc: EditDoc, media: MediaInfo, after?: string): ReturnType<typeof insertSource> =>
    insertSource({edit: doc, media, afterId: after, range: {start: 0, end: shotSeconds(media, seconds)}});
  const [first, ...rest] = sources;
  return rest.reduce((cut, media) => add(cut.edit, media, cut.id), add(edit, first, afterId));
}
