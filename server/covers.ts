// The frame that stands for a project in the picker. Thumbnails and source frames are drawn without the
// cut's privacy masks, so a recording masked anywhere in the cut never supplies one.
import type {Stats} from 'node:fs';
import {normalizeEdit} from '../shared/texts.ts';
import type {Clip, EditDoc, ProjectSummary} from '../shared/types.ts';
import {VIDEO_EXT} from './media.ts';
import {isMasked, protectedSources, recording, stem} from './privacy.ts';

// readable is false when edit.json exists but can't be read: what it masks is then unknown.
export type Cut = {edit: EditDoc | null; readable: boolean};
type Cover = Pick<ProjectSummary, 'cover' | 'coverRevision' | 'coverFrame'>;
// The rows of .studio/probe.json, by path. key: "size:mtimeMs" when scanned. replacedAt: when the recording
// took another's place (ms), absent from older caches.
type Scans = Record<string, {key?: unknown; replacedAt?: unknown} | null | undefined>;
// file: a path in the project.
type StatFile = (file: string) => Promise<Pick<Stats, 'isFile' | 'size' | 'mtimeMs' | 'ctimeMs' | 'ino'>>;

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

// text: probe.json as read from disk, null when there is none. The result is null when it can't be read.
export async function readScans(text: Promise<string | null>): Promise<Scans | null> {
  try {
    const cache: unknown = JSON.parse((await text) ?? '{}');
    return cache && typeof cache === 'object' && !Array.isArray(cache) ? (cache as Scans) : null;
  } catch {
    return null;
  }
}

// The originals in raw/ and those scanned before: .studio/probe.json keeps a file's path once it is archived.
// The result is null when probe.json can't be read: a name may then be missing.
export const knownOriginals = (originals: readonly string[], scans: Scans | null): readonly string[] | null =>
  scans && [...new Set([...originals, ...rawNames(Object.keys(scans))])];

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

// The thumbnails that may stand for a project with these clips, in the order given.
function usableThumbs(clips: readonly Clip[], allThumbs: readonly string[], originals: readonly string[] | null): readonly string[] {
  const thumbs = unsharedThumbs(allThumbs, originals && withCutOriginals(originals, clips));
  if (!clips.some(isMasked)) return thumbs;
  // With a mask in the cut, only the recordings it shows unmasked are known to be safe. An unused
  // thumbnail may be a second import of the masked one (walk-2.jpg).
  const isProtected = protectedSources(clips);
  const safe = new Set(clips.filter((c) => !isProtected(c.src)).map((c) => recording(c.src)));
  return thumbs.filter((f) => safe.has(recording(f)));
}

// thumbs: the file names in thumbs/, sorted. originals: the names from knownOriginals, null when raw/ or
// probe.json can't be read: any thumbnail could then be a shared one.
export function projectCover({edit, readable}: Cut, allThumbs: readonly string[], originals: readonly string[] | null = []): Cover {
  if (!readable) return {cover: null};
  const clips = edit?.clips ?? [];
  const usable = usableThumbs(clips, allThumbs, originals);
  const opening = clips[0];
  const first = `${stem(opening?.src)}.jpg`;
  const thumb = usable.includes(first) ? first : usable[0];
  if (thumb) return {cover: `thumbs/${thumb}`};
  if (!opening || typeof opening.src !== 'string' || protectedSources(clips)(opening.src)) return {cover: null};
  return {cover: null, coverFrame: {src: opening.src, at: (opening.in + opening.out) / 2}};
}

// makeProxies draws into thumbs/take.jpg.<id>.part.jpg, then renames it. (take.part.mov has take.part.jpg.)
const isFinished = (thumb: string): boolean => !thumb.startsWith('.') && !/\.jpg\.[^.]+\.part\.jpg$/i.test(thumb);

// The thumbnail's revision, null when it can't be shown. One older than its recording, or in place since
// before that recording replaced another, shows the old one. original: its recording's name in raw/, if known.
async function currentRevision(cover: string, original: string | undefined, scans: Scans | null, stat: StatFile): Promise<string | null> {
  const thumb = await stat(cover).catch(() => null);
  if (!thumb?.isFile() || !thumb.size) return null;
  const revision = [thumb.ctimeMs, thumb.size, thumb.mtimeMs, thumb.ino].join(':');
  if (!original) return revision;
  const src = `raw/${original}`;
  const scan = scans?.[src];
  if (typeof scan?.replacedAt === 'number' && thumb.ctimeMs < scan.replacedAt) return null;
  const modified = await stat(src).then(
    (file): number => file.mtimeMs,
    // Once archived, its last scan still tells its time.
    (error: NodeJS.ErrnoException): number => (error.code === 'ENOENT' ? Number(String(scan?.key).split(':')[1]) || 0 : Infinity),
  );
  return thumb.mtimeMs >= modified ? revision : null;
}

// The cover once its file is checked: only a thumbnail about to be chosen is looked at, with its original.
// originals: the videos in raw/, null when it can't be read. text: as for readScans.
export async function currentCover(cut: Cut, allThumbs: readonly string[], originals: readonly string[] | null, text: Promise<string | null>, stat: StatFile): Promise<Cover> {
  const scans = await readScans(text);
  const known = originals && knownOriginals(originals, scans);
  const thumbs = allThumbs.filter(isFinished);
  const choice = projectCover(cut, thumbs, known);
  if (!choice.cover) return choice;
  const opening = projectCover(cut, []);
  // The opening shot itself rather than the next thumbnail, unless a mask hides it or there is no cut yet.
  const covers = opening.coverFrame ? [choice.cover] : usableThumbs(cut.edit?.clips ?? [], thumbs, known).map((f) => `thumbs/${f}`);
  // One original each at most: a thumbnail that two of them share is never usable.
  const originalOf = new Map((known ?? []).map((name): [string, string] => [recording(name), name]));
  for (const cover of covers) {
    const coverRevision = await currentRevision(cover, originalOf.get(recording(cover)), scans, stat);
    if (coverRevision) return {cover, coverRevision};
  }
  return opening;
}
