// Find and replace over the words of a cut: what matches, where it shows, and the edit a replacement makes.
import {clipSpans, laneSpan} from '../shared/texts.ts';
import {totalFrames, type EditDoc, type TextItem, type TextKind} from '../shared/types.ts';
import type {TextPart} from './components/canvasUI.ts';

export type TextMatch = {
  key: string;
  id: string; // the text's id
  kind: TextKind;
  field: TextPart;
  value: string; // the whole field as searched: a replacement only goes into these exact words
  start: number;
  end: number;
  hit: string;
  from: number; // the frame its text starts on
  seek: number | null; // the frame that shows it best, null when the video never reaches it
  unseen: '' | 'hidden' | 'off screen';
};
export type MatchRow = TextMatch & {before: string; after: string}; // with a little of the field on each side of the hit
export type MatchPage = {page: number; last: number; start: number; rows: MatchRow[]};

// The lines each kind draws, top to bottom. Words a kind doesn't draw (a caption's leftover sub, notes) and
// a popup's default words aren't searched.
const FIELDS: Record<TextKind, TextPart[]> = {
  title: ['text', 'sub'], label: ['time', 'text'], caption: ['text'],
  bubble: ['text'], popup: ['bar', 'text', 'button'], end: ['text'],
};
const CONTEXT = 32; // characters shown on each side of a hit
export const PAGE_SIZE = 50; // results listed at once: a long cut can have thousands

function context(value: string, start: number, end: number): {before: string; after: string} {
  const line = value.replace(/\s/g, ' ');
  const before = [...line.slice(0, start)];
  const after = [...line.slice(end)];
  return {
    before: (before.length > CONTEXT ? '…' : '') + before.slice(-CONTEXT).join(''),
    after: after.slice(0, CONTEXT).join('') + (after.length > CONTEXT ? '…' : ''),
  };
}

// The *starred* parts of a field, as remotion/text.tsx reads them: where each star of a pair is.
const highlights = (value: string): {open: number; close: number}[] =>
  [...value.matchAll(/\*[^*]+\*/g)].map(({0: part, index}) => ({open: index, close: index + part.length - 1}));

// Where the pattern matches the words as drawn: without the stars around a highlight, unless they are asked for.
function placesOf(value: string, pattern: RegExp, withStars: boolean): {start: number; end: number}[] {
  const parts = withStars ? [] : highlights(value);
  const stars = new Set(parts.flatMap(({open, close}) => [open, close]));
  const at = Array.from({length: value.length}, (_, i) => i).filter((i) => !stars.has(i)); // each drawn character's place
  const drawn = at.map((i) => value[i]).join('');
  return [...drawn.matchAll(pattern)].map(({0: hit, index}) => {
    let start = at[index];
    let end = at[index + hit.length - 1] + 1;
    // Words that run past a highlight's edge take a star right next to them along.
    if (parts.some(({open, close}) => start === open + 1 && end > close)) start--;
    if (parts.some(({open, close}) => end === close && start <= open)) end++;
    return {start, end};
  });
}

// Every place the query appears, in the order the texts start. The regex folds case without changing
// lengths, so positions hold in any language; the query itself is taken literally, except that a space also
// matches a line break.
export function findMatches(edit: EditDoc, query: string, matchCase: boolean): TextMatch[] {
  if (!query) return [];
  const literal = query.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/\s+/g, '\\s+');
  const pattern = new RegExp(literal, matchCase ? 'gu' : 'giu');
  const total = edit.clips.length ? totalFrames(edit) : 0;
  const spans = new Map(clipSpans(edit).map((span) => [span.clip.id, span]));
  return edit.texts
    .map((text) => ({text, ...laneSpan(edit, text, spans)}))
    .sort((a, b) => a.from - b.from)
    .flatMap(({text, from, len, missing}) => {
      const reached = !missing && len > 0 && from < total;
      const unseen: TextMatch['unseen'] = text.hidden ? 'hidden' : reached ? '' : 'off screen';
      const settled = Math.min(8, len - 1); // past its pop, as the lane and the chat seek
      return FIELDS[text.kind].flatMap((field) => {
        const value = text[field] ?? '';
        // A title's sub types on, so it is most complete just before the title fades.
        const offset = field === 'sub' ? Math.max(settled, len - 5) : settled;
        return placesOf(value, pattern, query.includes('*')).map(({start, end}): TextMatch => ({
          key: `${text.id}:${field}:${start}`,
          id: text.id, kind: text.kind, field, value, start, end, hit: value.slice(start, end),
          from, seek: reached ? Math.min(total - 1, from + offset) : null, unseen,
        }));
      });
    });
}

export const pageOf = (index: number): number => Math.floor(index / PAGE_SIZE);

// One page of the results, the nearest there is to the one asked for: a replacement can empty the last page.
// Only these rows get their context, so the rest of a long list stays cheap.
export function matchPage(matches: TextMatch[], wanted: number): MatchPage {
  const last = pageOf(matches.length - 1);
  const page = Math.max(0, Math.min(wanted, last));
  const start = page * PAGE_SIZE;
  const rows = matches.slice(start, start + PAGE_SIZE).map((match): MatchRow => ({...match, ...context(match.value, match.start, match.end)}));
  return {page, last, start, rows};
}

// The replacement, with a star where it cuts a highlight short, so the rest of it stays highlighted.
function closeHighlight(value: string, start: number, end: number, replacement: string): string {
  const inside = (i: number) => ({open, close}: {open: number; close: number}): boolean => open < i && i <= close;
  const parts = highlights(value);
  const left = parts.find(inside(start));
  const right = parts.find(inside(end));
  if (left === right) return replacement;
  return (left ? '*' : '') + replacement + (right ? '*' : '');
}

// Put the replacement in place of these matches, as typed. If any of their words changed since the
// search, nothing is replaced and the same edit comes back.
export function replaceMatches(edit: EditDoc, matches: TextMatch[], replacement: string): EditDoc {
  const texts = new Map(edit.texts.map((text) => [text.id, text]));
  const stale = matches.some(({id, kind, field, value}) => {
    const text = texts.get(id);
    return !text || text.kind !== kind || text[field] !== value;
  });
  if (stale || !matches.length) return edit;
  const patches = new Map<string, Partial<TextItem>>();
  // From the last match back, so the positions before it in the same field still hold.
  for (const {id, field, value, start, end} of [...matches].sort((a, b) => b.start - a.start)) {
    const patch = patches.get(id);
    const words = patch?.[field] ?? value;
    const next = words.slice(0, start) + closeHighlight(value, start, end, replacement) + words.slice(end);
    // A highlight with no words left would show its two stars.
    patches.set(id, {...patch, [field]: replacement || value.includes('**') ? next : next.replaceAll('**', '')});
  }
  return {...edit, texts: edit.texts.map((text) => (patches.has(text.id) ? {...text, ...patches.get(text.id)} : text))};
}

export const matchCount = (count: number): string => `${count} ${count === 1 ? 'match' : 'matches'}`;

// "5 matches in 3 texts (2 hidden or off screen)": the count in brackets is of matches.
export function matchSummary(matches: TextMatch[]): string {
  const texts = new Set(matches.map((match) => match.id)).size;
  const unseen = matches.filter((match) => match.unseen).length;
  return `${matchCount(matches.length)} in ${texts} ${texts === 1 ? 'text' : 'texts'}${unseen ? ` (${unseen} hidden or off screen)` : ''}`;
}

// Minutes, seconds and tenths: 0:04.5.
export function matchTime(frame: number, fps: number): string {
  const tenths = Math.floor(Math.max(0, frame) * 10 / fps);
  return `${Math.floor(tenths / 600)}:${(tenths % 600 / 10).toFixed(1).padStart(4, '0')}`;
}
