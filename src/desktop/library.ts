import type {SpokenWord} from '../../shared/captions.ts';
import type {DesktopMedia} from '../../shared/desktopLibrary.ts';
import {foldSourceName, sourceKey} from '../../shared/sourcePrivacy.ts';

export type Selection = string[];
export type MediaUse = 'preview' | 'attach' | 'words';
export type Moment = SpokenWord & {before: string; after: string; sentenceEnd: number};
export type ClipResult = {clip: DesktopMedia; moments: Moment[]};
export type Sort = 'newest' | 'oldest' | 'name' | 'longest';

export const clipKey = (clip: DesktopMedia): string => JSON.stringify([clip.projectId, clip.id]);
export const filename = (clip: DesktopMedia): string => clip.src.slice(4);

export class MediaChanged extends Error {
  constructor() {
    super('Footage changed or is unavailable. Check your selection and try again.');
  }
}

export function verifiedMedia(projectId: string, clips: DesktopMedia[]): DesktopMedia[] {
  if (!projectId || !Array.isArray(clips)) throw new MediaChanged();
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const clip of clips) {
    if (!clip || typeof clip.id !== 'string' || !clip.id || clip.projectId !== projectId || ids.has(clip.id) ||
        typeof clip.src !== 'string' || !clip.src.startsWith('raw/') || !sourceKey(clip.src)) {
      throw new MediaChanged();
    }
    const source = foldSourceName(clip.src);
    if (sources.has(source)) throw new MediaChanged();
    ids.add(clip.id);
    sources.add(source);
  }
  return clips;
}

function copyOf(src: string, folder: string, path: string | null): boolean {
  if (path === null) return true;
  if (typeof path !== 'string' || !path.startsWith(folder + '/')) return false;
  const key = sourceKey(path);
  // For same-stem files only the server can resolve the by-source copy to its recording.
  return !!key && (key.startsWith('copy:') || key === sourceKey(src));
}

export function canPreview(clip: DesktopMedia): boolean {
  return canSelect(clip) && !clip.protected;
}

// A protected source can be attached by name to a blank video. That never authorizes a preview.
export function canSelect(clip: DesktopMedia): boolean {
  return (clip.protected === undefined || typeof clip.protected === 'boolean') &&
    (clip.missing === undefined || clip.missing === false) && Number.isFinite(clip.duration) && clip.duration > 0 &&
    copyOf(clip.src, 'thumbs', clip.thumb) && copyOf(clip.src, 'proxies', clip.proxy);
}

// Re-resolve the whole selection in one fresh project response. Never silently drop or substitute a clip.
export function currentSelection(
  keys: Selection, current: DesktopMedia[], previous?: DesktopMedia[], purpose: MediaUse = 'preview',
): DesktopMedia[] {
  if (!keys.length || new Set(keys).size !== keys.length || !current.length) throw new MediaChanged();
  if (previous && previous.length !== keys.length) throw new MediaChanged();
  const clips = verifiedMedia(current[0].projectId, current);
  const byKey = new Map(clips.map(clip => [clipKey(clip), clip]));
  return keys.map((key, index) => {
    const clip = byKey.get(key);
    const prior = previous?.[index];
    if (!clip || !canSelect(clip)) throw new MediaChanged();
    if (!prior) return clip;
    if (key !== clipKey(prior) || clip.src !== prior.src || clip.sourceRevision !== prior.sourceRevision ||
        !!clip.protected !== !!prior.protected) {
      throw new MediaChanged();
    }
    // Attaching a source or reading its words does not use its playback proxy.
    if ((purpose === 'preview' || !clip.sourceRevision) && clip.revision !== prior.revision) throw new MediaChanged();
    return clip;
  });
}

const fold = (text: string): string => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const token = (text: string): string => fold(text).replace(/[^\p{L}\p{N}]/gu, '');

export function findMoments(words: SpokenWord[], query: string): Moment[] {
  const target = query.trim().split(/\s+/).map(token).filter(Boolean);
  if (!target.length) return [];
  const tokens = words.map(word => Number.isFinite(word.from) && Number.isFinite(word.to) && word.from >= 0 &&
    word.from < word.to ? token(word.text) : '');
  const moments: Moment[] = [];
  const phrase = (start: number, end: number): string => words.slice(Math.max(0, start), end).map(w => w.text).join(' ');
  for (let i = 0; i <= words.length - target.length; i++) {
    if (!target.every((text, offset) => text === tokens[i + offset])) continue;
    const last = i + target.length - 1;
    const {from} = words[i];
    const {to} = words[last];
    if (from >= to) continue;
    // Leave room to listen beyond a nearby sentence. Word timing alone cannot identify a reaction.
    let sentenceEnd = to;
    for (let j = last; j < words.length && tokens[j] && words[j].to <= to + 12; j++) {
      if (/[.!?…]["’”']?$/.test(words[j].text)) {
        sentenceEnd = Math.max(to, words[j].to);
        break;
      }
    }
    moments.push({from, to, sentenceEnd, text: phrase(i, last + 1), before: phrase(i - 4, i), after: phrase(last + 1, last + 7)});
  }
  return moments;
}

export function previewRange(duration: number, hit?: Moment): {from: number; to: number} {
  if (!hit || hit.from >= duration) return {from: 0, to: duration};
  return {from: hit.from, to: Math.min(duration, hit.sentenceEnd + 3)};
}

export function displayTime(seconds: number, precision?: 'precise'): string {
  const ticks = Math.round(seconds * 100);
  const pad = (value: number): string => String(Math.floor(value)).padStart(2, '0');
  const hours = Math.floor(ticks / 360000);
  return (hours ? hours + ':' : '') + pad(ticks / 6000 % 60) + ':' + pad(ticks / 100 % 60) +
    (precision ? '.' + pad(ticks % 100) : '');
}

export function libraryResults({clips, query, sort, favorites, transcripts}: {
  clips: DesktopMedia[];
  query: string;
  sort?: Sort;
  favorites?: Set<string>;
  transcripts?: Map<string, SpokenWord[]>;
}): ClipResult[] {
  const search = fold(query.trim());
  const results: ClipResult[] = [];
  for (const clip of clips) {
    const key = clipKey(clip);
    if (favorites && !favorites.has(key)) continue;
    const words = search && canPreview(clip) ? transcripts?.get(key) : undefined;
    const moments = words ? findMoments(words, search).filter(hit => hit.to <= clip.duration) : [];
    if (!moments.length && !fold(filename(clip)).includes(search)) continue;
    results.push({clip, moments});
  }
  if (sort === 'name') return results.sort((a, b) => a.clip.src.localeCompare(b.clip.src, undefined, {numeric: true}));
  if (sort === 'longest') return results.sort((a, b) => b.clip.duration - a.clip.duration);
  if (sort === 'newest' || sort === 'oldest') {
    return results.sort((a, b) => {
      if (!a.clip.importedAt || !b.clip.importedAt) return Number(!!b.clip.importedAt) - Number(!!a.clip.importedAt);
      return (a.clip.importedAt - b.clip.importedAt) * (sort === 'oldest' ? 1 : -1);
    });
  }
  return results;
}
