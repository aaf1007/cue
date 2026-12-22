// What the Media bin shows: its filename search, its use in the cut and its order.
import type {MediaInfo} from '../shared/types.ts';

export type BinUsage = 'all' | 'used' | 'unused';
export type BinOrder = 'default' | 'name' | 'nameDesc' | 'shortest' | 'longest';
export type BinView = {query: string; usage: BinUsage; order: BinOrder};
type Compare = (a: MediaInfo, b: MediaInfo) => number;

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'}); // IMG_2 before IMG_10
const filename = (src: string): string => src.replace(/^raw\//, '');
const stem = (src: string): string => filename(src).replace(/\.[^.]+$/, '');
// macOS can store é as e + accent, while a keyboard types one character.
const searchable = (text: string): string => text.normalize('NFC').toLowerCase();

const compareNames: Compare = (a, b) => collator.compare(stem(a.src), stem(b.src));
const compare: Record<Exclude<BinOrder, 'default'>, Compare> = {
  name: compareNames,
  nameDesc: (a, b) => compareNames(b, a),
  shortest: (a, b) => a.duration - b.duration,
  longest: (a, b) => b.duration - a.duration,
};

// Ties keep the bin's own order.
export function sortSources(media: MediaInfo[], order: BinOrder): MediaInfo[] {
  return order === 'default' ? media : [...media].sort(compare[order]);
}

export function isNarrowed({query, usage}: BinView): boolean {
  return usage !== 'all' || !!query.trim();
}

// Every word of the search must be in the filename, in any order.
export function inView(src: string, used: ReadonlySet<string>, {query, usage}: BinView): boolean {
  if (usage !== 'all' && used.has(src) !== (usage === 'used')) return false;
  const name = searchable(filename(src));
  return searchable(query).split(/\s+/).every(word => name.includes(word));
}

// A search or filter from before an import gives way if it would hide the new source. One changed while the
// import ran is the latest choice, so it stays.
export function revealImport(view: BinView, before: BinView, src: string, used: ReadonlySet<string>): BinView {
  if (view.query !== before.query || view.usage !== before.usage || inView(src, used, view)) return view;
  return {...view, query: '', usage: 'all'};
}
