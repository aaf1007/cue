// The frame that stands for a project in the picker. Thumbnails and source frames are drawn without the
// cut's privacy masks, so a recording masked anywhere in the cut never supplies one.
import path from 'node:path';
import {normalizeEdit} from '../shared/texts.ts';
import type {Clip, EditDoc, ProjectSummary} from '../shared/types.ts';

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

// (A src that isn't a string, written by hand, has no stem rather than failing the whole list.)
const stem = (src: unknown): string => (typeof src === 'string' ? path.basename(src).replace(/\.[^.]+$/, '') : '');
// A recording's thumbnail, proxy and mezzanine share its stem, and on a Mac its case doesn't matter.
const recording = (src: unknown): string => stem(src).normalize('NFC').toLowerCase();
const isMasked = ({blur}: Clip): boolean => blur != null && (!Array.isArray(blur) || blur.length > 0);

// thumbs: the file names in thumbs/, sorted.
export function projectCover({edit, readable}: Cut, thumbs: readonly string[]): Pick<ProjectSummary, 'cover' | 'coverFrame'> {
  if (!readable) return {cover: null};
  const clips = edit?.clips ?? [];
  const masked = new Set(clips.filter(isMasked).map((c) => recording(c.src)));
  if (masked.has('')) return {cover: null}; // a mask on an unknown recording: any frame could be its
  // With a mask in the cut, only the recordings it shows unmasked are known to be safe. An unused
  // thumbnail may be a second import of the masked one (walk-2.jpg).
  const safe = new Set(clips.map((c) => recording(c.src)).filter((r) => !masked.has(r)));
  const usable = masked.size ? thumbs.filter((f) => safe.has(recording(f))) : thumbs;
  const opening = clips[0];
  const first = `${stem(opening?.src)}.jpg`;
  const thumb = usable.includes(first) ? first : usable[0];
  if (thumb) return {cover: `thumbs/${thumb}`};
  if (!opening || typeof opening.src !== 'string' || masked.has(recording(opening.src))) return {cover: null};
  return {cover: null, coverFrame: {src: opening.src, at: (opening.in + opening.out) / 2}};
}
