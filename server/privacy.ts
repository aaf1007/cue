// Which footage a cut's privacy masks protect. Covers, chat frames and posters are drawn without the masks,
// so a recording masked anywhere in the cut supplies none of them, from any of its files.
import path from 'node:path';
import type {Clip, EditDoc, MediaInfo} from '../shared/types.ts';

// The name of the file a src opens, without its extension. (A src that isn't a string, written by hand, has
// no stem rather than failing the whole list.)
export const stem = (src: unknown): string =>
  typeof src === 'string' ? path.basename(path.resolve('/', src)).replace(/\.[^.]+$/, '') : '';
// A recording's thumbnail, proxy and mezzanine share its stem, and on a Mac its case doesn't matter.
export const recording = (src: unknown): string => stem(src).normalize('NFC').toLowerCase();
// A mask that isn't a list of boxes still says there is something to hide.
export const isMasked = ({blur}: Clip): boolean => blur != null && (!Array.isArray(blur) || blur.length > 0);

// Tells whether a src may show footage these clips mask. media: a source also counts as the proxy it is read from.
export function protectedSources(clips: readonly Clip[], media: readonly MediaInfo[] = []): (src: unknown) => boolean {
  const proxies = new Map<string, string>(media.map((m) => [recording(m.src), recording(m.proxy ?? m.src)]));
  const names = (src: unknown): string[] => {
    const name = recording(src);
    return [name, proxies.get(name) ?? name];
  };
  const masked = new Set(clips.filter(isMasked).flatMap((c) => names(c.src)));
  if (!masked.size) return () => false;
  if (masked.has('')) return () => true; // a mask on an unknown recording: any footage could be its
  return (src) => names(src).some((name) => !name || masked.has(name));
}

// Posters are drawn without masks, so a recording masked before or after the change supplies none.
export function suggestionPosters(changed: Clip[], before: EditDoc, after: EditDoc, media: MediaInfo[]): {src: string; at: number}[] {
  const isProtected = protectedSources([...before.clips, ...after.clips], media);
  return changed.filter(c => !isProtected(c.src)).slice(0, 2).map(c => ({src: c.src, at: (c.in + c.out) / 2}));
}
