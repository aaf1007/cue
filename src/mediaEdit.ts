import {clipSpans} from '../shared/texts.ts';
import type {Clip, EditDoc, MediaInfo} from '../shared/types.ts';
import {canon, newId} from './util.ts';

export type SourceRange = {start: number; end: number; replace?: Clip};
type InsertOptions = {edit: EditDoc; media: MediaInfo; afterId?: string; range?: SourceRange};
type InsertResult = {edit: EditDoc; id: string; frame: number};

export class InvalidSourceRange extends Error {}

// Insert after the selected shot (or append). Replacing preserves the shot id,
// its clip-relative captions, speed, crop, privacy masks and audio settings.
export function insertSource({edit, media, afterId, range}: InsertOptions): InsertResult {
  const {start, end, replace} = range ?? {start: 0, end: Math.min(2.5, media.duration)};
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > media.duration + 0.00001) {
    throw new InvalidSourceRange('Choose an In and Out point within this recording.');
  }
  const clips = [...edit.clips];
  const id = replace?.id ?? newId('c');
  const next = {id, src: media.src, in: start, out: end};
  if (replace) {
    const index = clips.findIndex(clip => clip.id === id);
    if (index === -1 || canon(clips[index]) !== canon(replace)) {
      throw new InvalidSourceRange('That shot changed while the preview was open. Select it again to replace it.');
    }
    if (Math.abs((replace.out - replace.in) - (end - start)) > 0.00001) {
      throw new InvalidSourceRange('Move the In point earlier to leave room for the selected shot.');
    }
    clips[index] = {...replace, ...next};
    if (media.src !== replace.src) delete clips[index].note;
  } else {
    const index = clips.findIndex(clip => clip.id === afterId);
    clips.splice(index === -1 ? clips.length : index + 1, 0, next);
  }
  const result = {...edit, clips};
  return {edit: result, id, frame: clipSpans(result).find(s => s.clip.id === id)!.from};
}
