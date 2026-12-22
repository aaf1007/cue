// The frame that stands for a project in the picker. Thumbnails and source frames are drawn without the
// cut's privacy masks, so a recording masked anywhere in the cut never supplies one.
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc, ProjectSummary} from '../shared/types.ts';
import {isMasked, protectedSources, recording, stem} from './privacy.ts';

// readable is false when edit.json exists but can't be read: what it masks is then unknown.
export type Cut = {edit: EditDoc | null; readable: boolean};

// text: edit.json as read from disk, null when there is none (footage with no cut yet).
export async function readCut(text: Promise<string | null>): Promise<Cut> {
  try {
    const raw = await text;
    return {edit: raw === null ? null : normalizeEdit(JSON.parse(raw)).edit, readable: true};
  } catch {
    return {edit: null, readable: false};
  }
}

// thumbs: the file names in thumbs/, sorted.
export function projectCover({edit, readable}: Cut, thumbs: readonly string[]): Pick<ProjectSummary, 'cover' | 'coverFrame'> {
  if (!readable) return {cover: null};
  const clips = edit?.clips ?? [];
  const isProtected = protectedSources(clips);
  // With a mask in the cut, only the recordings it shows unmasked are known to be safe. An unused
  // thumbnail may be a second import of the masked one (walk-2.jpg).
  const safe = new Set(clips.filter((c) => !isProtected(c.src)).map((c) => recording(c.src)));
  const usable = clips.some(isMasked) ? thumbs.filter((f) => safe.has(recording(f))) : thumbs;
  const opening = clips[0];
  const first = `${stem(opening?.src)}.jpg`;
  const thumb = usable.includes(first) ? first : usable[0];
  if (thumb) return {cover: `thumbs/${thumb}`};
  if (!opening || typeof opening.src !== 'string' || isProtected(opening.src)) return {cover: null};
  return {cover: null, coverFrame: {src: opening.src, at: (opening.in + opening.out) / 2}};
}
