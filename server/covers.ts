// The frame that stands for a project in the picker. Thumbnails and source frames are drawn without the
// cut's privacy masks, so a recording masked anywhere in the cut never supplies one.
import {normalizeEdit} from '../shared/texts.ts';
import type {Clip, EditDoc, ProjectSummary} from '../shared/types.ts';
import {VIDEO_EXT} from './media.ts';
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

// The file names of the videos directly in raw/ among these paths.
const rawNames = (paths: readonly unknown[]): string[] =>
  paths.filter((p): p is string => typeof p === 'string' && /^raw\/[^/]+$/.test(p) && VIDEO_EXT.test(p)).map((p) => p.slice('raw/'.length));

// The originals in raw/ and those scanned before: .studio/probe.json keeps a file's path once it is archived.
// text: probe.json as read from disk, null when there is none. The result is null when it can't be read: a
// name may then be missing.
export async function knownOriginals(originals: readonly string[], text: Promise<string | null>): Promise<readonly string[] | null> {
  try {
    const cache: unknown = JSON.parse((await text) ?? '{}');
    if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return null;
    return [...new Set([...originals, ...rawNames(Object.keys(cache))])];
  } catch {
    return null;
  }
}

// The cut may name an original that is gone too. A src can be written by hand, so another case or accent
// form of a listed name is still that file.
function withCutOriginals(originals: readonly string[], clips: readonly Clip[]): readonly string[] {
  const spelling = (name: string): string => name.normalize('NFC').toLowerCase();
  const listed = new Set(originals.map(spelling));
  const named = new Set(rawNames(clips.map((c) => c.src)).map(spelling));
  return [...originals, ...[...named].filter((name) => !listed.has(name))];
}

// take.mov and take.mp4 share thumbs/take.jpg, and nothing says which of the two it shows.
function unsharedThumbs(thumbs: readonly string[], originals: readonly string[] | null): readonly string[] {
  if (!originals) return [];
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const file of originals) {
    const name = recording(file);
    (seen.has(name) ? shared : seen).add(name);
  }
  return thumbs.filter((f) => !shared.has(recording(f)));
}

// thumbs: the file names in thumbs/, sorted. originals: the names from knownOriginals, null when raw/ or
// probe.json can't be read: any thumbnail could then be a shared one.
export function projectCover({edit, readable}: Cut, allThumbs: readonly string[], originals: readonly string[] | null = []): Pick<ProjectSummary, 'cover' | 'coverFrame'> {
  if (!readable) return {cover: null};
  const clips = edit?.clips ?? [];
  const thumbs = unsharedThumbs(allThumbs, originals && withCutOriginals(originals, clips));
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
