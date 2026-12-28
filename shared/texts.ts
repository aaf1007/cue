import {validateTimeline} from './motionTimeline.ts';
import {sliceVisuals} from './visuals.ts';
// Texts on the timeline: when each one shows, reading old (version 1) docs, and the clip edits that
// carry texts and sounds along. Shared by the composition, the editor, the server and the scripts.
import {cleanSoundtrack} from './soundtrack.ts';
import {cleanSounds, copySounds, dropSounds, orderSound, soundName, soundSpan, splitSounds} from './sounds.ts';
import {readBackdrop} from './backdrop.ts';
import {cleanComments, dropComments, orderComment, splitComments} from './comments.ts';
import {CARDS, cardOf, isPictureSrc, isRatio, pictureName, readCard, readEdge} from './cards.ts';
import {validInk} from './freehand.ts';
import {readEffects} from './effects.ts';
import {readFollow, readMotion} from './motion.ts';
import {MAX_COMMANDS_PER_FRAME, MotionError} from './motionDesign.ts';
import {splitCaption} from './captionTiming.ts';
import {afterMotionSplit, MotionLinkError, motionOrigin, resolveMotion, type ResolvedMotion} from './originalMotion.ts';
import {clipAtFrame, clipSpans, secondsFor, spanMap, type ClipSpan, type Span} from './timing.ts';
import {readTransition, withoutTransition} from './transitions.ts';
import {isClipFit, timelineFrames, CARD_NAMES, FONT_NAMES, PICTURE_EDGES, POPUP_WORDS, STYLE_NAMES, TEXT_KINDS, TEXT_MOTIONS, VOLUME_MAX, clipFrames, clipSpeed, type Clip, type ClipV1, type EditDoc, type EditDocV1, type TextItem, type TextKind} from './types.ts';
import type {Box} from './types.ts';

export const TITLE_SECONDS = 2; // a title without dur
export const END_SECONDS = 1.5; // an end card without dur
export const FREE_SECONDS = 2; // a label, caption or bubble without a clip and without dur
export const POPUP_SECONDS = 2; // a popup without dur
export const POPUP_AT = 0.25; // where a new popup starts on its clip, in seconds (version 1's default)
// Kinds with a length of their own: without dur they last this long, stuck to a clip or not (their
// animation is timed to their length, so they never stretch to fit a clip).
const OWN_SECONDS: Partial<Record<TextKind, number>> = {title: TITLE_SECONDS, popup: POPUP_SECONDS};
export const hasOwnLength = (kind: TextKind) => OWN_SECONDS[kind] != null;

export {clipAtFrame, clipSpans, secondsFor, type ClipSpan, type Span} from './timing.ts';

// Stuck to a clip: anything but the end card, which always sits at the end.
export const isClipText = (t: TextItem) => t.kind !== 'end' && !!t.clip;

// Where a text sits, in frames of the finished video, whether or not it is drawn. Null when it is
// stuck to a clip that doesn't exist.
export function textSpan(edit: EditDoc, t: TextItem, spans: Map<string, ClipSpan> = spanMap(edit)): Span | null {
  const fps = edit.fps;
  const frames = (s: number | undefined) => Math.round((s ?? 0) * fps);
  if (t.kind === 'end') {
    const total = timelineFrames(edit);
    const len = Math.min(total, Math.round((t.dur ?? END_SECONDS) * fps));
    return {from: total - len, len};
  }
  const own = OWN_SECONDS[t.kind];
  if (isClipText(t)) {
    const s = spans.get(t.clip!);
    if (!s) return null;
    const from = s.from + frames(t.start);
    return {from, len: t.dur != null ? frames(t.dur) : own != null ? Math.round(own * fps) : s.from + s.len - from};
  }
  return {from: frames(t.start), len: Math.round((t.dur ?? own ?? FREE_SECONDS) * fps)};
}

// The frames a text is drawn on, or null when it isn't drawn (hidden, empty window, missing clip).
export function textWindow(edit: EditDoc, t: TextItem, spans?: Map<string, ClipSpan>): Span | null {
  if (t.hidden) return null;
  const s = textSpan(edit, t, spans);
  return s && s.len > 0 ? s : null;
}

// Labels and captions held from the one before: each starts on the frame another drawn text of its kind
// ends, with the same words and look, so it doesn't rise or pop again. (Version 1 held a label or
// caption repeated on the next clip the same way.) The ids of the held ones.
const HOLD_KEYS = ['time', 'text', 'x', 'y', 'w', 'align', 'scale', 'font', 'color', 'highlight', 'shake'] as const;
export const heldTexts = (edit: EditDoc, spans?: Map<string, ClipSpan>): Set<string> => heldPairs(edit, spans).held;

// `kept`: the ones they are held from, which don't go either. A way out set on the first, or a way in on the second,
// plays there unless both texts have it.
const carriesOn = (first: TextItem, second: TextItem): boolean => (first.exit ?? second.exit) === second.exit && (second.enter ?? first.enter) === first.enter;
export function heldPairs(edit: EditDoc, spans: Map<string, ClipSpan> = spanMap(edit)): {held: Set<string>; kept: Set<string>} {
  const ends = new Map<string, TextItem[]>(); // "kind@frame it ends on" -> the texts
  const drawn: {t: TextItem; from: number}[] = [];
  for (const t of edit.texts) {
    if (t.kind !== 'label' && t.kind !== 'caption') continue;
    const w = textWindow(edit, t, spans);
    if (!w) continue;
    drawn.push({t, from: w.from});
    const key = `${t.kind}@${w.from + w.len}`;
    ends.set(key, [...(ends.get(key) ?? []), t]);
  }
  const held = new Set<string>();
  const kept = new Set<string>();
  for (const {t, from} of drawn) {
    for (const p of ends.get(`${t.kind}@${from}`) ?? []) {
      if (p === t || !HOLD_KEYS.every((k) => p[k] === t[k]) || !carriesOn(p, t)) continue;
      held.add(t.id);
      kept.add(p.id);
    }
  }
  return {held, kept};
}

export function textsAt(edit: EditDoc, frame: number): TextItem[] {
  const spans = spanMap(edit);
  return edit.texts.filter((t) => {
    const w = textWindow(edit, t, spans);
    return !!w && frame >= w.from && frame < w.from + w.len;
  });
}

// The lines a text shows, top to bottom, by the field that holds each.
export type TextPart = 'text' | 'time' | 'sub' | 'bar' | 'button';
const PARTS: Record<TextKind, TextPart[]> = {title: ['text', 'sub'], label: ['time', 'text'], caption: ['text'], bubble: ['text'], popup: ['bar', 'text', 'button'], end: ['text'], card: [], picture: [], drawing: []};
export const partsOf = (t: Pick<TextItem, 'kind' | 'card' | 'edge'>): TextPart[] => (t.kind === 'card' ? cardOf(t).parts : t.kind === 'picture' && t.edge === 'instant' ? ['text'] : PARTS[t.kind] ?? ['text']);

// One line describing a text, for lists, the timeline and Claude's context. A popup with no message is
// named by its title bar and button as they show (their default words when unset), so a popup is never
// "(empty)": its window always has words. A picture, and a card without words, go by what they are.
export function textName(t: TextItem): string {
  if (t.kind === 'drawing') return 'Freehand';
  const words = t.kind === 'popup' ? t.text?.trim() || [t.bar || POPUP_WORDS.bar, t.button || POPUP_WORDS.button].join(' / ') : partsOf(t).map((part) => t[part]).filter(Boolean).join(' / ');
  return words.replace(/\s+/g, ' ').trim() || (t.kind === 'picture' ? pictureName(t.src) : t.kind === 'card' && !partsOf(t).length ? cardOf(t).name : '(empty)');
}

// ---------- key order ----------
// Text entries are written with their keys in one order, so diffs stay small and the file reads well.
const TEXT_KEYS = ['id', 'kind', 'clip', 'start', 'dur', 'hidden', 'behind', 'card', 'src', 'ratio', 'edge', 'whole', 'time', 'text', 'sub', 'bar', 'button', 'credit', 'x', 'y', 'w', 'turn', 'align', 'scale', 'font', 'color', 'highlight', 'fill', 'enter', 'exit', 'shake', 'follow', 'originalMotion', 'ink', 'auto', 'note'];

export function orderText(t: TextItem): TextItem {
  const src = t as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of TEXT_KEYS) if (src[k] !== undefined) out[k] = src[k];
  for (const k of Object.keys(src)) if (!(k in out) && src[k] !== undefined) out[k] = src[k];
  return out as TextItem;
}

// The doc as written to disk: known keys first, texts and sounds in key order.
export function orderEdit(e: EditDoc): EditDoc {
  const {version, fps, width, height, style, clips, texts, sounds, comments, notes, ...rest} = e;
  return {version, fps, width, height, ...(style !== undefined ? {style} : {}), clips, texts: texts.map(orderText), ...(sounds ? {sounds: sounds.map(orderSound)} : {}), ...(comments ? {comments: comments.map(orderComment)} : {}), ...(notes !== undefined ? {notes} : {}), ...rest};
}

// ---------- version 1 docs ----------
// Version 1 kept the words on clips (label, caption, bubble, popup, a clip's own title) and the doc
// (title, endCard), with hidden timing rules: clip words waited for every title over the clip's start
// and cleared before the end card, bubbles started 0.15 s late and ran to the clip's end, and popups
// and clips' titles were cut short before the end card. normalizeEdit() turns those into texts[] and
// writes the timing out where it differs from the new default, so every word shows on exactly the
// same frames as before. (A label or caption repeated on the next clip was held, not shown again:
// heldTexts() finds those from the words and frames, so they need nothing written out.)

const LEGACY_CLIP_KEYS = ['label', 'caption', 'bubble', 'popup', 'title'] as const;

function hasLegacy(doc: Record<string, unknown>): boolean {
  if (doc.version !== 2) return true;
  if ('title' in doc || 'endCard' in doc) return true;
  return Array.isArray(doc.clips) && doc.clips.some((c: Record<string, unknown>) => c && LEGACY_CLIP_KEYS.some((k) => k in c));
}

function stripClip(c: ClipV1): Clip {
  const {label: _l, caption: _c, bubble: _b, popup: _p, title: _t, ...rest} = c;
  return rest;
}

// The words an old-style field holds, as strings, and only the ones it has (a bare string or number is
// the text). So an old label with only a text never blanks the time of the label it updates.
type Words = Partial<Record<'time' | 'text' | 'sub' | 'bar' | 'button', string>>;
function legacyWords(v: unknown, keys: readonly (keyof Words)[], as: Partial<Record<keyof Words, string>> = {}): Words {
  if (typeof v === 'string' || typeof v === 'number') return {text: String(v)};
  if (!v || typeof v !== 'object') return {};
  const o = v as Record<string, unknown>;
  const out: Words = {};
  for (const k of keys) {
    const from = as[k] ?? k; // the v1 field that holds it (a popup's title bar was its "title")
    if (typeof o[from] === 'string' || typeof o[from] === 'number') out[k] = String(o[from]);
  }
  return out;
}
const POPUP_WORD_KEYS = ['text', 'bar', 'button'] as const;
const POPUP_FIELDS = {bar: 'title'} as const;
// A text made from an old-style field, missing words filled in (only when it becomes a new text).
type LegacyText = Omit<TextItem, 'text'> & {text?: string};
const asNew = (t: LegacyText): TextItem => orderText({...t, text: t.text ?? ''});

// Text entries for the words stored on one v1 clip, with today's windows written out.
// textFrom/textLen: the label and caption window inside the clip, in frames (v1's rule).
function migrateClipWords(c: ClipV1, len: number, textFrom: number, textLen: number, fps: number): LegacyText[] {
  const out: LegacyText[] = [];
  const timed = (from: number, end: number): Partial<TextItem> => {
    // from/end: frames inside the clip; end is exclusive.
    if (end - from <= 0) return {hidden: true};
    return {...(from > 0 ? {start: secondsFor(from, fps)} : {}), ...(end < len ? {dur: secondsFor(end - from, fps)} : {})};
  };
  if (c.label) {
    out.push({id: `${c.id}.label`, kind: 'label', clip: c.id, ...timed(textFrom, textFrom + textLen), ...legacyWords(c.label, ['time', 'text'])});
  }
  if (c.caption) {
    out.push({id: `${c.id}.caption`, kind: 'caption', clip: c.id, ...timed(textFrom, textFrom + textLen), ...legacyWords(c.caption, ['text'])});
  }
  if (c.bubble) {
    // v1: a bubble needs a non-empty label window, starts 0.15 s after it and runs to the clip's end.
    const from = textFrom + Math.round(0.15 * fps);
    out.push({id: `${c.id}.bubble`, kind: 'bubble', clip: c.id, ...(textLen > 0 ? timed(from, len) : {hidden: true}), ...legacyWords(c.bubble, ['text'])});
  }
  return out;
}

// A title or end card written the old way into a version 2 doc: its `seconds` ("2" works), or the
// default length when it has none, with a warning. A negative one gets a length of 0, as in version 1.
function cardSeconds(v: unknown, dflt: number, what: string, warnings: string[]): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (Number.isFinite(n) && n >= 0) return n;
  if (Number.isFinite(n)) {
    warnings.push(`${what} had a negative length (${n} s); it stays hidden, as before`);
    return 0;
  }
  warnings.push(`${what} had no length in seconds; it gets the default ${dflt} s`);
  return dflt;
}

// A version 1 title or end card's length as version 1 worked it out: `seconds` times fps, so "2" worked
// and null or "" counted as 0. A length of 0 or less drew no card and held back no words: the card keeps
// a length of 0 (it stays in the file, where the project list finds its cover words). A negative end
// card still counted where version 1 cut popups and clips' own titles before the end card, so those
// ran that much past the video's end; migrateV1 keeps that cut. A length that isn't a number at all
// (missing, words, or NaN) drew no title either; on an end card it broke every window (no clip words
// were drawn), so the end card gets the default length instead, as does an infinite one (which version
// 1's own saves can't write). Each with a warning.
function v1CardSeconds(v: unknown, kind: 'title' | 'end', warnings: string[]): number {
  const what = kind === 'title' ? 'the title' : 'the end card';
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  if (Number.isFinite(n) && n < 0) warnings.push(`${what} had a negative length (${n} s); it stays hidden, as before`);
  else if (!Number.isFinite(n) && kind === 'end') {
    warnings.push(`${what} had no length in seconds; it gets the default ${END_SECONDS} s`);
    return END_SECONDS;
  } else if (v !== 0) warnings.push(`${what} had no length in seconds; it stays hidden, as before`);
  return 0;
}

// Frames as version 1 worked them out: its own arithmetic, so "0.5" counts as 0.5 and anything that
// isn't a number gives NaN (which drew nothing).
const v1Frames = (v: unknown, fps: number) => Math.round(Number(v) * fps);
const finite = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// A v1 popup as a text: drawn from `at` (0.25 s) into its clip for `seconds` (2 s), cut short before
// the end card, and only when that leaves more than 6 frames. Its start and length are always written.
function migratePopup(c: ClipV1, start: number, total: number, endFrames: number, fps: number, warnings: string[]): LegacyText | null {
  const p = c.popup as unknown;
  if (!isObj(p)) {
    if (p != null && p !== '') warnings.push(`clip ${c.id}'s popup was ${JSON.stringify(p)}, not a popup (version 1 drew nothing); left out`);
    return null;
  }
  const at = v1Frames(p.at ?? 0.25, fps);
  const from = start + at;
  const frames = Math.min(v1Frames(p.seconds ?? 2, fps), total - endFrames - from);
  const drawn = !!p.text && frames > 6;
  const what = `clip ${c.id}'s popup`;
  let timing: Partial<TextItem>;
  if (drawn) timing = {start: secondsFor(at, fps), dur: secondsFor(frames, fps)};
  else {
    const a = finite(p.at);
    const d = finite(p.seconds);
    if ((p.at != null && a == null) || (p.seconds != null && d == null)) warnings.push(`${what} had a start or length that isn't a number; it stays hidden, as before`);
    timing = {hidden: true, start: a ?? POPUP_AT, dur: d != null && d > 0 ? d : POPUP_SECONDS};
  }
  const y = finite(p.y);
  if (p.y != null && y == null) warnings.push(`${what}: "y" was not a number; left it out`);
  return {id: `${c.id}.popup`, kind: 'popup', clip: c.id, ...timing, ...legacyWords(p, POPUP_WORD_KEYS, POPUP_FIELDS), ...(y != null ? {y} : {})};
}

// A v1 clip's own title as a text: from the clip's start for `seconds`, cut short before the end card.
// Its length is always written.
function migrateClipTitle(c: ClipV1, start: number, total: number, endFrames: number, fps: number, warnings: string[]): LegacyText | null {
  const t = c.title as unknown;
  if (!isObj(t)) {
    if (t != null && t !== '') warnings.push(`clip ${c.id}'s title was ${JSON.stringify(t)}, not a title (version 1 drew nothing); left out`);
    return null;
  }
  const frames = t.text ? Math.min(v1Frames(t.seconds, fps), total - endFrames - start) : 0;
  const words = legacyWords(t, ['text', 'sub']);
  if (frames > 0) return {id: `${c.id}.title`, kind: 'title', clip: c.id, dur: secondsFor(frames, fps), ...words};
  const d = finite(t.seconds);
  if (t.text && d == null) warnings.push(`clip ${c.id}'s title had no length in seconds; it stays hidden, as before`);
  return {id: `${c.id}.title`, kind: 'title', clip: c.id, hidden: true, dur: d != null && d > 0 ? d : TITLE_SECONDS, ...words};
}

// Where a new text goes in the stack: clip words and popups below the titles, the titles below the end
// card (as in version 1). A freehand mark starts above whatever the creator drew on.
const RANK: Partial<Record<TextKind, number>> = {title: 1, end: 2, drawing: 3};
function insertText(texts: TextItem[], t: TextItem) {
  const r = RANK[t.kind] ?? 0;
  const i = texts.findIndex((x) => (RANK[x.kind] ?? 0) > r);
  if (i < 0) texts.push(t);
  else texts.splice(i, 0, t);
}

// Fold a text made from an old-style field into texts[]: a text with the same id keeps its timing,
// look and place in the stack and takes the new words; otherwise the text is added.
function foldInto(texts: TextItem[], t: LegacyText, what: string, warnings: string[]) {
  const i = texts.findIndex((x) => x.id === t.id);
  if (i >= 0) {
    const words = Object.fromEntries(partsOf(t).filter((k) => typeof t[k] === 'string').map((k) => [k, t[k]]));
    texts[i] = orderText({...texts[i], ...words});
    warnings.push(`${what}: an old-style field updated the words of text ${t.id}`);
  } else {
    insertText(texts, asNew(t));
    warnings.push(`${what}: an old-style field was turned into text ${t.id}`);
  }
}

function migrateV1(doc: EditDocV1, warnings: string[]): EditDoc {
  const fps = doc.fps;
  const spans = clipSpans(doc);
  const total = timelineFrames(doc);
  const seen = new Set<string>();
  doc.clips.forEach((c, i) => {
    if (seen.has(c.id)) warnings.push(`two clips have the id ${c.id}; texts stuck to ${c.id} follow the last one`);
    seen.add(c.id);
    if ((c.id == null || c.id === '') && (c.label || c.caption || c.bubble || c.popup || c.title)) warnings.push(`clip ${i + 1} has no id; its words became texts that aren't stuck to a clip`);
  });
  const seconds = (v: unknown) => (v && typeof v === 'object' ? (v as {seconds?: unknown}).seconds : undefined);
  const titleSeconds = doc.title ? v1CardSeconds(seconds(doc.title), 'title', warnings) : 0;
  const endSeconds = doc.endCard ? v1CardSeconds(seconds(doc.endCard), 'end', warnings) : 0;
  const titleFrames = Math.round(titleSeconds * fps);
  // v1's cut before the end card keeps a negative length's sign (see v1CardSeconds).
  const endRaw = doc.endCard ? Number(seconds(doc.endCard)) : 0;
  const endFrames = doc.endCard ? Math.min(total, Math.round((Number.isFinite(endRaw) && endRaw < 0 ? endRaw : endSeconds) * fps)) : 0;
  // v1's big titles, in its order: the opening one, then each clip's own from that clip's start. Clip
  // words wait until every title over the clip's start is gone (one pass, in this order).
  const titles: Span[] = [
    ...(titleFrames > 0 ? [{from: 0, len: titleFrames}] : []),
    ...spans.flatMap(({clip, from}) => {
      const t = (clip as ClipV1).title as unknown;
      return isObj(t) && t.text ? [{from, len: Math.min(v1Frames(t.seconds, fps), total - endFrames - from)}] : [];
    }),
  ].filter((t) => t.len > 0);
  const words: LegacyText[] = [];
  const popups: LegacyText[] = [];
  const clipTitles: LegacyText[] = [];
  for (const {clip, from, len} of spans) {
    const c = clip as ClipV1;
    let at = from;
    for (const t of titles) if (t.from <= at && at < t.from + t.len) at = t.from + t.len;
    const textFrom = at - from;
    const textLen = Math.min(len, total - endFrames - from) - textFrom;
    words.push(...migrateClipWords(c, len, textFrom, textLen, fps));
    const p = migratePopup(c, from, total, endFrames, fps, warnings);
    if (p) popups.push(p);
    const t = migrateClipTitle(c, from, total, endFrames, fps, warnings);
    if (t) clipTitles.push(t);
  }
  const migrated: LegacyText[] = [...words, ...popups];
  if (doc.title) {
    const {text, sub} = legacyWords(doc.title, ['text', 'sub']);
    migrated.push({id: 'title', kind: 'title', dur: titleSeconds, text, ...(sub ? {sub} : {})});
  }
  migrated.push(...clipTitles);
  if (doc.endCard) migrated.push({id: 'end', kind: 'end', dur: endSeconds, ...legacyWords(doc.endCard, ['text'])});
  // A version 1 doc that also has texts[] (a stale writer that kept them): texts[] holds the real
  // timing and look, so it is the base and the old fields only bring their words.
  const existing = (doc as unknown as {texts?: TextItem[]}).texts;
  let texts = migrated.map(asNew);
  if (Array.isArray(existing) && existing.length) {
    texts = existing.map((t) => ({...t}));
    for (const m of migrated) foldInto(texts, m, m.clip ? `clip ${m.clip}` : m.kind === 'title' ? 'title' : 'endCard', warnings);
  }
  const {title: _t, endCard: _e, clips, version: _v, ...rest} = doc;
  return {...rest, version: 2, clips: clips.map(stripClip), texts};
}

// A version 2 doc with words written the old way (by an old habit or an old script): fold them into
// texts[]. A text with the same id keeps its timing and look and takes the new words; a new one gets
// the timing the old field asked for (a popup's at and seconds, a title's seconds), without version 1's
// hidden rules.
type MixedDoc = Omit<EditDoc, 'clips'> & {clips: ClipV1[]; title?: EditDocV1['title']; endCard?: EditDocV1['endCard']};

function foldStray(doc: MixedDoc, warnings: string[]): EditDoc {
  const texts: TextItem[] = Array.isArray(doc.texts) ? doc.texts.map((t) => ({...t})) : [];
  const clips = doc.clips.map((c) => {
    const what = `clip ${c.id}`;
    if (c.label) foldInto(texts, {id: `${c.id}.label`, kind: 'label', clip: c.id, ...legacyWords(c.label, ['time', 'text'])}, what, warnings);
    if (c.caption) foldInto(texts, {id: `${c.id}.caption`, kind: 'caption', clip: c.id, ...legacyWords(c.caption, ['text'])}, what, warnings);
    if (c.bubble) foldInto(texts, {id: `${c.id}.bubble`, kind: 'bubble', clip: c.id, ...legacyWords(c.bubble, ['text'])}, what, warnings);
    const p = c.popup as unknown;
    if (p != null && p !== '' && !isObj(p)) warnings.push(`${what}: an old-style popup field was ${JSON.stringify(p)}, not a popup; left out`);
    if (isObj(p)) {
      const y = finite(p.y);
      foldInto(texts, {id: `${c.id}.popup`, kind: 'popup', clip: c.id, start: finite(p.at) ?? POPUP_AT, dur: finite(p.seconds) ?? POPUP_SECONDS, ...legacyWords(p, POPUP_WORD_KEYS, POPUP_FIELDS), ...(y != null ? {y} : {})}, what, warnings);
    }
    const t = c.title as unknown;
    if (t != null && t !== '' && !isObj(t)) warnings.push(`${what}: an old-style title field was ${JSON.stringify(t)}, not a title; left out`);
    if (isObj(t)) foldInto(texts, {id: `${c.id}.title`, kind: 'title', clip: c.id, dur: finite(t.seconds) ?? TITLE_SECONDS, ...legacyWords(t, ['text', 'sub'])}, what, warnings);
    return stripClip(c);
  });
  const seconds = (v: unknown) => (v && typeof v === 'object' ? (v as {seconds?: unknown}).seconds : undefined);
  if (doc.title) {
    const has = texts.some((t) => t.id === 'title');
    const dur = has ? undefined : cardSeconds(seconds(doc.title), TITLE_SECONDS, 'the title', warnings);
    foldInto(texts, {id: 'title', kind: 'title', dur, ...legacyWords(doc.title, ['text', 'sub'])}, 'title', warnings);
  }
  if (doc.endCard) {
    const has = texts.some((t) => t.id === 'end');
    const dur = has ? undefined : cardSeconds(seconds(doc.endCard), END_SECONDS, 'the end card', warnings);
    foldInto(texts, {id: 'end', kind: 'end', dur, ...legacyWords(doc.endCard, ['text'])}, 'endCard', warnings);
  }
  const {title: _t, endCard: _e, ...rest} = doc;
  return {...rest, version: 2, clips, texts};
}

// texts[] as the composition and the editor can draw it: entries that aren't objects are dropped, and
// a missing or repeated id, a kind or align that isn't one, words that aren't strings and numbers that
// aren't numbers are fixed, each with a warning (Claude writes edit.json by hand, and one bad entry
// must not stop the whole video or every save). The same array comes back when nothing needed fixing.
const NUM_KEYS = ['start', 'dur', 'x', 'y', 'w', 'scale', 'turn', 'ratio'] as const;
const STR_KEYS = ['time', 'sub', 'bar', 'button', 'clip'] as const; // words and ids: a number or true/false becomes a string
const LOOK_STR_KEYS = ['font', 'color', 'highlight', 'fill', 'credit', 'note'] as const; // anything but a string is left out
const asWords = (v: unknown) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
const ALIGNS = ['left', 'center', 'right'];
const KIND_ALIASES: Record<string, TextKind> = {endcard: 'end', 'end card': 'end', 'end-card': 'end', end_card: 'end'};

function cleanTexts(texts: unknown[], warnings: string[], fps: number): TextItem[] {
  let out: TextItem[] | null = null;
  const ids = new Set(texts.map((t) => (t && typeof t === 'object' ? (t as {id?: unknown}).id : undefined)).filter((id): id is string => typeof id === 'string' && !!id));
  const seen = new Set<string>();
  texts.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push(`texts[${i}] is not a text entry; left it out`);
      out ??= (texts as TextItem[]).slice(0, i);
      return;
    }
    let t = raw as Record<string, unknown>;
    if (t.kind === 'picture' && !isPictureSrc(t.src)) {
      warnings.push(`text ${String(t.id ?? i)}: ${JSON.stringify(t.src) ?? 'nothing'} is not a picture Studio imported into this project; left it out`);
      out ??= (texts as TextItem[]).slice(0, i);
      return;
    }
    const fix = (key: string, value: unknown, why: string) => {
      if (t === raw) t = {...t};
      if (value === undefined) delete t[key];
      else t[key] = value;
      warnings.push(why);
    };
    if (typeof t.id !== 'string' || !t.id) {
      let n = i + 1;
      while (ids.has(`text-${n}`)) n++;
      ids.add(`text-${n}`);
      fix('id', `text-${n}`, `texts[${i}] had no id; it is now text-${n}`);
    }
    if (seen.has(t.id as string)) {
      let n = 2;
      while (ids.has(`${t.id}-${n}`)) n++;
      ids.add(`${t.id}-${n}`);
      fix('id', `${t.id}-${n}`, `two texts had the id ${t.id}; the later one is now ${t.id}-${n}`);
    }
    seen.add(t.id as string);
    const name = `text ${t.id}`;
    if (!TEXT_KINDS.includes(t.kind as TextKind)) {
      const k = typeof t.kind === 'string' ? t.kind.trim().toLowerCase() : '';
      const kind: TextKind = (TEXT_KINDS as readonly string[]).includes(k) ? (k as TextKind) : Object.hasOwn(KIND_ALIASES, k) ? KIND_ALIASES[k] : t.time != null ? 'label' : 'caption';
      fix('kind', kind, t.kind == null ? `${name} had no kind; it is a ${kind}` : `${name}: "${String(t.kind)}" is not a kind (${TEXT_KINDS.join(', ')}); it is a ${kind}`);
    }
    if (t.kind === 'drawing' && !validInk(t.ink)) {
      warnings.push(`${name}: invalid drawing strokes or duration. Left out the drawing.`);
      out ??= (texts as TextItem[]).slice(0, i);
      return;
    }
    for (const [k, read, names] of [['card', readCard, CARD_NAMES], ['edge', readEdge, PICTURE_EDGES]] as const) {
      if (t[k] == null || (names as readonly unknown[]).includes(t[k])) continue;
      const value = read(t[k]);
      fix(k, value, `${name}: ${k} ${JSON.stringify(t[k])} is ${value ?? `not one of ${names.join(', ')}; left it out`}`);
    }
    if (t.align != null && !ALIGNS.includes(t.align as string)) {
      const a = typeof t.align === 'string' ? t.align.trim().toLowerCase() : '';
      const align = a === 'centre' || a === 'middle' ? 'center' : ALIGNS.includes(a) ? a : undefined;
      fix('align', align, `${name}: align "${String(t.align)}" is not left, center or right${align ? '' : '; left it out'}`);
    }
    if (t.font != null && !(FONT_NAMES as readonly string[]).includes(t.font as string)) {
      const font = FONT_NAMES.find((f) => f.toLowerCase() === String(t.font).trim().toLowerCase());
      if (font) fix('font', font, `${name}: font "${String(t.font)}" is ${font}`);
    }
    for (const k of ['enter', 'exit'] as const) {
      if (t[k] == null || (TEXT_MOTIONS as readonly unknown[]).includes(t[k])) continue;
      const motion = readMotion(t[k]);
      fix(k, motion, `${name}: ${k} ${JSON.stringify(t[k])} is ${motion ?? `not one of ${TEXT_MOTIONS.join(', ')}; left it out`}`);
    }
    if (typeof t.text !== 'string') fix('text', asWords(t.text) ?? '', `${name}: "text" was not a string`);
    for (const k of STR_KEYS) {
      if (t[k] == null || typeof t[k] === 'string') continue;
      fix(k, asWords(t[k]), `${name}: "${k}" was not a string${asWords(t[k]) == null ? '; left it out' : ''}`);
    }
    for (const k of LOOK_STR_KEYS) if (t[k] != null && typeof t[k] !== 'string') fix(k, undefined, `${name}: "${k}" was not a string; left it out`);
    for (const k of NUM_KEYS) {
      const v = t[k];
      if (v == null || (typeof v === 'number' && Number.isFinite(v))) continue;
      const n = typeof v === 'string' && v.trim() ? Number(v) : NaN;
      fix(k, Number.isFinite(n) ? n : undefined, `${name}: "${k}" was not a number${Number.isFinite(n) ? '' : '; left it out'}`);
    }
    if (t.ratio != null && !isRatio(t.ratio)) fix('ratio', undefined, `${name}: "ratio" was not a picture's width over its height; left it out`);
    if (t.whole != null && !isPictureSrc((t.whole as {src?: unknown}).src)) fix('whole', undefined, `${name}: "whole" was not a picture of this project; left it out`);
    if (t.follow != null && !readFollow(t.follow)) fix('follow', undefined, `${name}: "follow" was not a type with the time of each word; left it out`);
    // Early drawings carried the speech offset on the split copy of the motion.
    // Move it to the caption before the creator can remove or replace the drawing.
    const {follow, originalMotion} = t as TextItem;
    const elapsed = originalMotion?.split?.caption;
    if (follow && !follow.clock && originalMotion?.design?.version === 1 && elapsed && Number.isSafeInteger(elapsed) && elapsed > 0) {
      t = {...t, follow: {...follow, clock: {elapsed: elapsed / fps, rate: 1}}};
    }
    for (const k of ['hidden', 'behind', 'shake', 'auto'] as const) {
      if (t[k] != null && typeof t[k] !== 'boolean') fix(k, t[k] === 'true' || t[k] === 1 ? true : undefined, `${name}: "${k}" was not true or false`);
    }
    if (out) out.push(t as TextItem);
    else if (t !== raw) out = [...(texts as TextItem[]).slice(0, i), t as TextItem];
  });
  return out ?? (texts as TextItem[]);
}

// Clip ids are strings. A hand-written doc may number its clips (version 1 allowed it), or use true:
// each such id becomes its string, and so does a text's or a sound's `clip` that names one, so clip 0 reads
// as a clip (not as "no clip") and the doc can be saved. When another clip already has that string (clip 1
// beside clip "1"), the number gets the next free id ("1-2"), with a warning, so two clips stay two. A free
// id is one no clip has and no text or sound points at, so a text on a missing clip "1-2" stays missing.
function stringClipIds(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  const idOf = (c: unknown) => (c && typeof c === 'object' ? (c as {id?: unknown}).id : undefined);
  const clips = doc.clips as unknown[];
  const odd = (id: unknown): id is number | boolean => typeof id === 'number' || typeof id === 'boolean';
  const ids = new Set(clips.map(idOf).filter(odd));
  if (!ids.size) return doc;
  const clipOf = (t: unknown) => (t && typeof t === 'object' ? (t as {clip?: unknown}).clip : undefined);
  const isString = (id: unknown): id is string => typeof id === 'string';
  const taken = new Set(clips.map(idOf).filter(isString));
  const lists = (['texts', 'sounds', 'comments'] as const).flatMap((key) => (Array.isArray(doc[key]) ? [{key, items: doc[key] as unknown[]}] : []));
  const named = new Set(lists.flatMap(({items}) => items.map(clipOf)).filter(isString));
  const as = new Map<unknown, string>();
  for (const id of ids) {
    let s = String(id);
    if (taken.has(s)) {
      let k = 2;
      while (taken.has(`${id}-${k}`) || named.has(`${id}-${k}`)) k++;
      s = `${id}-${k}`;
      warnings.push(`clip ${id} is now ${s}: another clip already has the id "${id}"`);
    }
    taken.add(s);
    as.set(id, s);
  }
  return {
    ...doc,
    clips: clips.map((c) => (as.has(idOf(c)) ? {...(c as object), id: as.get(idOf(c))} : c)),
    ...Object.fromEntries(lists.map(({key, items}) => [key, items.map((t) => (as.has(clipOf(t)) ? {...(t as object), clip: as.get(clipOf(t))} : t))])),
  };
}

// The frame rate and size, as the Player and the renderer take them: a positive fps, a positive whole
// width and height. Anything else (missing, 0, a fraction of a pixel) would leave the editor blank, and
// an fps of 0 hangs the timeline's ruler. A number written as a string reads as that number; anything
// else gets the default, with a warning.
const FRAME = {fps: 30, width: 1080, height: 1920} as const;
function frameNumbers(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  let out = doc;
  for (const k of ['fps', 'width', 'height'] as const) {
    const fine = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && (k === 'fps' || Number.isInteger(n));
    const v = doc[k];
    if (fine(v)) continue;
    const n = typeof v === 'string' && v.trim() ? Number(v) : NaN;
    out = {...out, [k]: fine(n) ? n : FRAME[k]};
    warnings.push(`${k} was ${JSON.stringify(v) ?? 'missing'}; ${fine(n) ? `read as ${n}` : `used ${FRAME[k]}`}`);
  }
  // A style that isn't one of the looks drew the clean look, and the project list showed it as is (an
  // object there blanked the page): left out.
  if ('style' in out && out.style !== undefined && !(STYLE_NAMES as readonly unknown[]).includes(out.style)) {
    warnings.push(`style was ${JSON.stringify(out.style)}; left out (the clean look)`);
    const {style: _s, ...rest} = out;
    out = rest;
  }
  return out;
}

// Privacy masks (a clip's blur boxes) as the composition and the panels take them: a lone box reads as a
// list of one, and a number written as a string reads as that number. What can't be read hides more,
// never less: a box without a readable area covers the full picture (keeping its times), and one with an
// unreadable time is on for the whole shot. A box that reads fine stays the same object, whatever its
// numbers. A clip gets one warning for all its boxes, without the raw values.
const FULL_PICTURE = {x: 0, y: 0, w: 1, h: 1} as const;
const AREA_KEYS = ['x', 'y', 'w', 'h'] as const;
const TIME_KEYS = ['from', 'to'] as const;
const MASK_REPAIRS = {
  area: 'an unreadable area now covers the full picture',
  times: 'unreadable times now cover the whole shot',
  strings: 'numbers written as text were read as numbers',
  list: 'a single box became a list',
} as const;
type MaskRepair = keyof typeof MASK_REPAIRS;

function cleanMask(raw: unknown, repairs: Set<MaskRepair>): unknown {
  if (!isObj(raw)) {
    repairs.add('area');
    return {...FULL_PICTURE};
  }
  const badArea = AREA_KEYS.some((k) => finite(raw[k]) === undefined);
  const badTimes = TIME_KEYS.some((k) => raw[k] != null && finite(raw[k]) === undefined);
  const strings = [...(badArea ? [] : AREA_KEYS), ...(badTimes ? [] : TIME_KEYS)].filter((k) => typeof raw[k] === 'string');
  if (!badArea && !badTimes && !strings.length) return raw;
  const box: Record<string, unknown> = {...raw, ...(badArea ? FULL_PICTURE : {})};
  for (const k of strings) box[k] = finite(raw[k]);
  if (badTimes) for (const k of TIME_KEYS) delete box[k];
  if (badArea) repairs.add('area');
  if (badTimes) repairs.add('times');
  if (strings.length) repairs.add('strings');
  return box;
}

function cleanMasks(blur: unknown, name: string, warnings: string[]): unknown {
  if (blur == null) return blur;
  const repairs = new Set<MaskRepair>();
  if (isObj(blur)) repairs.add('list');
  const boxes = (Array.isArray(blur) ? blur : [blur]).map((raw: unknown) => cleanMask(raw, repairs));
  if (!repairs.size) return blur;
  const changes = (Object.keys(MASK_REPAIRS) as MaskRepair[]).filter((k) => repairs.has(k)).map((k) => MASK_REPAIRS[k]);
  warnings.push(`${name}: blur boxes repaired (${changes.join(', ')}); select this clip and check its blur boxes before exporting`);
  return boxes;
}

// Clip numbers as the Player, the timeline and the blur boxes take them. A number written as a string
// reads as that number; a missing, null or negative `in` reads as 0; an `out` that is a number but not
// after `in` makes the clip one frame long, as version 1 drew it; an `out` that is missing or not a
// number becomes `in` + 2 s; a speed that is 0, negative or not a number is left out
// (normal speed); an entry of clips[] that isn't an object is left out. A volume or fade written as a
// string reads as its number; a volume outside 0..2 is clamped to it, a negative fade reads as 0 (no
// fade), and one that isn't a number is left out (full volume, no fade). A transition, an effect or a backdrop that
// names none of the types is left out. Each with a warning. (A string
// `in` made the clip's time a string, so its timed blur boxes never turned on, and the timeline called
// toFixed on it; a null clip broke the length.)
const NEW_CLIP_SECONDS = 2;
// Audio fields: the key, its highest value, and what leaving it out means.
const AUDIO_KEYS = [['volume', VOLUME_MAX, 'full volume'], ['fadeIn', Infinity, 'no fade'], ['fadeOut', Infinity, 'no fade']] as const;
const oneFrameOut = (cin: number, speed: number, fps: number) => {
  for (let d = 0; d <= 6; d++) {
    const x = Number((cin + speed / fps).toFixed(d));
    if (x > cin && Math.round(((x - cin) / speed) * fps) === 1) return x;
  }
  return cin + speed / fps;
};
function clipNumbers(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  const clips = doc.clips as unknown[];
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
  const show = (v: unknown) => JSON.stringify(v) ?? 'missing';
  const fps = typeof doc.fps === 'number' && doc.fps > 0 ? doc.fps : 30;
  let out: unknown[] | null = null;
  clips.forEach((raw, i) => {
    let c: Record<string, unknown> | null = null;
    if (!isObj(raw)) {
      warnings.push(`clips[${i}] was ${show(raw)}, not a clip; left out`);
    } else {
      c = raw;
      const name = raw.id != null && raw.id !== '' ? `clip ${String(raw.id)}` : `clips[${i}]`;
      const set = (k: string, v: number | undefined) => {
        const next: Record<string, unknown> = {...c, [k]: v};
        if (v === undefined) delete next[k];
        c = next;
      };
      const n = num(raw.in);
      const cin = Number.isFinite(n) && n >= 0 ? n : 0;
      if (raw.in !== cin) {
        set('in', cin);
        warnings.push(`${name}: "in" was ${show(raw.in)}; read as ${cin}`);
      }
      const o = num(raw.out);
      if (Number.isFinite(o) && o <= cin) {
        // Version 1 drew it for one frame (its length is at least one frame): the shortest out that does.
        const sp = num(raw.speed);
        const one = oneFrameOut(cin, Number.isFinite(sp) && sp > 0 ? sp : 1, fps);
        set('out', one);
        warnings.push(`${name}: "out" was ${show(raw.out)}, not after "in" (${cin}); set to ${one} (one frame, as before)`);
      } else if (!Number.isFinite(o)) {
        set('out', cin + NEW_CLIP_SECONDS);
        warnings.push(`${name}: "out" was ${show(raw.out)}; set to ${cin + NEW_CLIP_SECONDS} (${NEW_CLIP_SECONDS} s after "in")`);
      } else if (raw.out !== o) {
        set('out', o);
        warnings.push(`${name}: "out" was ${show(raw.out)}; read as ${o}`);
      }
      if ('speed' in raw) {
        const sp = num(raw.speed);
        if (!(Number.isFinite(sp) && sp > 0)) {
          set('speed', undefined);
          if (raw.speed !== undefined) warnings.push(`${name}: "speed" was ${show(raw.speed)}; left out (normal speed)`);
        } else if (raw.speed !== sp) {
          set('speed', sp);
          warnings.push(`${name}: "speed" was ${show(raw.speed)}; read as ${sp}`);
        }
      }
      for (const [k, hi, none] of AUDIO_KEYS) {
        if (!(k in raw)) continue;
        const v = num(raw[k]);
        if (!Number.isFinite(v)) {
          set(k, undefined);
          if (raw[k] !== undefined) warnings.push(`${name}: "${k}" was ${show(raw[k])}; left out (${none})`);
          continue;
        }
        const fixed = Math.min(hi, Math.max(0, v));
        if (raw[k] !== fixed) {
          set(k, fixed);
          warnings.push(`${name}: "${k}" was ${show(raw[k])}; ${fixed === v ? 'read as' : 'set to'} ${fixed}`);
        }
      }
      // A guessed crop could put protected footage outside its saved mask.
      if (raw.fit !== undefined && !isClipFit(raw.fit)) throw new Error('Invalid clip framing. Choose Fill or Fit.');
      const blur = cleanMasks(raw.blur, name, warnings);
      if (blur !== raw.blur) c = {...c, blur};
      for (const [key, readIt] of [['backdrop', readBackdrop], ['effects', readEffects]] as const) {
        const value = raw[key] == null ? raw[key] : readIt(raw[key]);
        if (value === raw[key]) continue;
        const {[key]: _, ...rest} = c;
        c = value ? {...rest, [key]: value} : rest;
        warnings.push(`${name}: "${key}" was ${show(raw[key])}; ${value ? `read as ${show(value)}` : 'left out'}`);
      }
      const transition = raw.transition == null ? raw.transition : readTransition(raw.transition);
      if (transition !== raw.transition) {
        const {transition: _, ...rest} = c;
        c = transition ? {...rest, transition} : rest;
        warnings.push(`${name}: "transition" was ${show(raw.transition)}; ${transition ? `read as ${show(transition)}` : 'left out (a plain cut)'}`);
      }
    }
    if (c !== raw && !out) out = clips.slice(0, i);
    if (out && c) out.push(c);
  });
  return out ? {...doc, clips: out} : doc;
}

// Any edit.json (version 1, version 2, or a mix) as a version 2 doc. A clean version 2 doc comes
// back unchanged (the same object).
export function normalizeEdit(input: unknown): {edit: EditDoc; warnings: string[]} {
  let doc = input as Record<string, unknown>;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.clips)) throw new Error('not an edit doc (needs clips[])');
  const warnings: string[] = [];
  doc = frameNumbers(doc, warnings);
  doc = clipNumbers(doc, warnings);
  doc = stringClipIds(doc, warnings);
  validateTimeline(doc as unknown as EditDoc);
  doc = cleanSoundtrack(doc, warnings);
  doc = cleanSounds(doc, warnings);
  doc = cleanComments(doc, warnings);
  if (Array.isArray(doc.texts)) {
    const texts = cleanTexts(doc.texts, warnings, doc.fps as number);
    if (texts !== doc.texts) doc = {...doc, texts};
  }
  if (!hasLegacy(doc)) {
    if (Array.isArray(doc.texts)) return {edit: doc as unknown as EditDoc, warnings};
    warnings.push('texts[] was missing; started an empty one');
    return {edit: {...(doc as unknown as EditDoc), texts: []}, warnings};
  }
  const edit = doc.version === 2 ? foldStray(doc as unknown as MixedDoc, warnings) : migrateV1(doc as unknown as EditDocV1, warnings);
  // Words from old-style fields get the same fixes (a number caption, a repeated id).
  const texts = cleanTexts(edit.texts, warnings, edit.fps);
  return {edit: texts === edit.texts ? edit : {...edit, texts}, warnings};
}

// ---------- problems worth showing ----------
export type EditWarning = {msg: string; textId?: string; clipId?: string; soundId?: string; fix?: 'missing-clip'};

// Budget the actual overlapping windows. A word can wrap onto its own line, so
// reserve one path per selected word and layer even when they happen to fit together.
type MotionPlan = {
  drawings: Map<TextItem, ResolvedMotion>;
  issues: {textId: string; msg: string; repairable: boolean}[];
};
export function motionPlan(edit: EditDoc, spans = spanMap(edit)): MotionPlan {
  const drawings = new Map<TextItem, ResolvedMotion>();
  const issues: MotionPlan['issues'] = [];
  if (!edit.texts.some(t => t.originalMotion !== undefined)) return {drawings, issues};
  const visible = new Set<string>();
  const clipped: {textId: string; clock: string}[] = [];
  const total = timelineFrames(edit);
  const events: {frame: number; work: number; item: TextItem}[] = [];
  for (const item of edit.texts) {
    if (item.originalMotion === undefined) continue;
    try {
      const drawing = resolveMotion(item, edit.fps);
      if (!drawing || item.hidden) continue;
      const window = textSpan(edit, item, spans);
      if (!window) throw new MotionLinkError('Attach the motion to an existing clip.');
      const from = window.from + drawing.from;
      const start = Math.max(0, window.from, from);
      const end = Math.min(total, window.from + window.len, from + drawing.len);
      // A split can leave the entire stroke on just one half. The other half
      // may have a different playback speed or have moved on the timeline.
      const {anchor, design} = item.originalMotion;
      const clock = [motionOrigin(item), anchor.first, anchor.count, anchor.fingerprint, JSON.stringify(design.timing)].join('/');
      if (start >= end) {
        clipped.push({textId: item.id, clock});
        continue;
      }
      visible.add(clock);
      // Even a two-point stroke needs its own DOM measurement and SVG.
      const commands = drawing.design.layers.reduce((sum, layer) => sum + layer.path.length, 0);
      const work = Math.max(128, drawing.words.length * commands);
      events.push({frame: start, work, item}, {frame: end, work: -work, item});
      drawings.set(item, drawing);
    } catch (error) {
      if (!(error instanceof MotionError)) throw error;
      const repairable = error instanceof MotionLinkError;
      if (!item.hidden || !repairable) issues.push({textId: item.id, msg: `text ${item.id}: ${error.message}`, repairable});
    }
  }
  for (const {textId, clock} of clipped) {
    if (!visible.has(clock)) issues.push({textId, msg: `text ${textId}: Motion falls outside the visible caption. Adjust its timing.`, repairable: true});
  }
  let work = 0;
  for (const event of events.sort((a, b) => a.frame - b.frame || a.work - b.work)) {
    work += event.work;
    if (work <= MAX_COMMANDS_PER_FRAME) continue;
    issues.push({textId: event.item.id, msg: 'Too many overlapping motion paths. Stagger captions or simplify their drawings.', repairable: false});
    drawings.clear();
    break;
  }
  return {drawings, issues};
}

export function requireMotionSupport(edit: EditDoc, purpose: 'save' | 'export' = 'export'): void {
  if (!edit.texts.some(t => t.originalMotion !== undefined)) return;
  const problem = motionPlan(edit).issues.find(issue => purpose === 'export' || !issue.repairable);
  if (problem) throw new MotionError(problem.msg);
}

export function checkEdit(edit: EditDoc): EditWarning[] {
  const spans = spanMap(edit);
  const out: EditWarning[] = motionPlan(edit, spans).issues.map(({msg, textId}) => ({msg, textId}));
  const seenClip = new Set<string>();
  for (const c of edit.clips) {
    if (seenClip.has(c.id)) out.push({msg: `two clips have the id ${c.id}`, clipId: c.id});
    seenClip.add(c.id);
  }
  const seen = new Set<string>();
  const total = timelineFrames(edit);
  for (const t of edit.texts) {
    if (seen.has(t.id)) out.push({msg: `two texts have the id ${t.id}`, textId: t.id});
    seen.add(t.id);
    if (!TEXT_KINDS.includes(t.kind)) out.push({msg: `text ${t.id} has an unknown kind "${t.kind}"`, textId: t.id});
    if (t.font && !FONT_NAMES.includes(t.font)) out.push({msg: `text ${t.id} has an unknown font "${t.font}" (it uses the style's font)`, textId: t.id});
    if (t.kind === 'end' && t.clip) out.push({msg: `text ${t.id}: "clip" is ignored on the end card`, textId: t.id});
    if (isClipText(t) && !spans.has(t.clip!)) out.push({msg: `text ${t.id} is stuck to clip ${t.clip}, which doesn't exist`, textId: t.id, fix: 'missing-clip'});
    else if (!t.hidden && total) {
      // (With no clips nothing shows yet, so a new project's end card isn't worth a warning.)
      const s = textSpan(edit, t, spans);
      if (s && s.len <= 0) out.push({msg: `text ${t.id} never shows (it has no time on screen)`, textId: t.id});
      else if (s && s.from >= total) out.push({msg: `text ${t.id} starts after the video ends`, textId: t.id});
    }
  }
  for (const sound of edit.sounds ?? []) {
    const span = soundSpan(edit, sound, spans);
    const what = `sound ${sound.id} (${soundName(sound)})`;
    if (!span) out.push({msg: `${what} is stuck to clip ${sound.clip}, which doesn't exist`, soundId: sound.id, fix: 'missing-clip'});
    else if (!sound.muted && total && (span.from >= total || span.from + span.len <= 0)) out.push({msg: `${what} is outside the video, so it never plays`, soundId: sound.id});
  }
  return out;
}

// ---------- clip edits that carry texts and sounds ----------
const textsOf = (edit: EditDoc, clipId: string) => edit.texts.filter((t) => isClipText(t) && t.clip === clipId);
// Runs to its clip's end: a label, caption or bubble without dur (from its start, or the whole clip).
const toClipEnd = (t: TextItem) => t.dur == null && !hasOwnLength(t.kind);
const independentCopy = (t: TextItem): TextItem => t.originalMotion ? {...t, originalMotion: structuredClone(t.originalMotion)} : t;

// Split a clip `offset` frames in. Texts covering the whole clip go on both halves (the copy on the
// second half gets a new id). A text with a start but no length (it ran to the clip's end) stays on the
// first half, now ending at the cut, and the second half gets a whole-clip copy, so its words still
// show there (it shows from the cut: a bubble's copy pops at once, where version 1 waited 0.15 s).
// For texts that start before the cut, deleting the second half then leaves the same video as trimming
// the clip's end. A text with a length (a title or popup always has one: its own 2 s without dur) goes to
// the half where it starts and keeps its frames (it may now run past the cut); one starting after the
// cut goes with the second half, where a trim would keep it. A caption copied across the cut is held
// there (heldTexts), so it doesn't pop again. Both halves keep the volume; the fade-in stays on the first
// half and the fade-out on the second, so the audio still fades in and out where it did (a fade longer
// than its half now ends at the cut), and so does a transition: the new cut is a plain one. Both halves keep the same
// blur boxes: those are timed by the footage. A sound goes to the half where it starts.
type NewId = (item: {id: string}) => string; // for a copied text or sound
export function splitClip(edit: EditDoc, clipId: string, offset: number, newClipId: string, newTextId: NewId): EditDoc {
  const i = edit.clips.findIndex((c) => c.id === clipId);
  if (i < 0) return edit;
  const c = edit.clips[i];
  const fps = edit.fps;
  const len = clipFrames(c, fps);
  const speed = clipSpeed(c);
  // The two halves must add up to the clip's frames. The exact source time does, except where the
  // clip's exact length ends in half a frame and float error rounds the second half down: there the
  // cut moves by a fraction of a frame so both halves round the right way.
  const frames = (a: number, b: number) => clipFrames({...c, in: a, out: b}, fps);
  let cut = c.in + (offset / fps) * speed;
  if (frames(c.in, cut) !== offset || frames(cut, c.out) !== len - offset) {
    const exact = ((c.out - c.in) / speed) * fps;
    cut = c.in + ((offset + (exact - len) / 2) / fps) * speed;
  }
  if (!(offset > 0 && offset < len && cut > c.in && cut < c.out)) return edit;
  const clips = [...edit.clips];
  const {fadeOut: _fo, ...first} = c;
  const {fadeIn: _fi, ...second} = c;
  clips.splice(i, 1, sliceVisuals({...first, out: cut}, 0, offset, fps),
    sliceVisuals({...withoutTransition(second), id: newClipId, in: cut}, offset, len, fps));
  const texts: TextItem[] = [];
  for (const t of edit.texts) {
    if (!isClipText(t) || t.clip !== clipId) {
      texts.push(t);
    } else {
      const startF = Math.round((t.start ?? 0) * fps);
      if (startF >= offset) texts.push(orderText({...afterMotionSplit(t, offset, 0), clip: newClipId, start: startF - offset > 0 ? secondsFor(startF - offset, fps) : undefined}));
      else if (toClipEnd(t)) texts.push(t, orderText({...splitCaption(t, offset, startF, fps), id: newTextId(t), clip: newClipId, start: undefined}));
      else texts.push(t);
    }
  }
  const scenes = edit.scenes?.map(scene => scene.clip === clipId && scene.from >= offset
    ? {...scene, clip: newClipId, from: scene.from - offset} : scene);
  return {...splitComments(splitSounds(edit, clipId, offset, newClipId), clipId, offset, newClipId),
    ...(scenes && {scenes}), clips, texts};
}

// Copy a clip right after itself, with copies of its texts and sounds but not of its comments. The cut between the two is a plain one.
export function duplicateClip(edit: EditDoc, clipId: string, newClipId: string, newTextId: NewId): EditDoc {
  const i = edit.clips.findIndex((c) => c.id === clipId);
  if (i < 0) return edit;
  const clips = [...edit.clips];
  clips.splice(i + 1, 0, {...withoutTransition(edit.clips[i]), id: newClipId});
  const texts: TextItem[] = [];
  for (const t of edit.texts) {
    texts.push(t);
    if (isClipText(t) && t.clip === clipId) texts.push(orderText({...independentCopy(t), id: newTextId(t), clip: newClipId}));
  }
  const scenes = edit.scenes?.flatMap(scene => scene.clip === clipId
    ? [scene, {...scene, id: newTextId(scene), clip: newClipId}] : [scene]);
  return {...copySounds(edit, clipId, newClipId, newTextId), ...(scenes && {scenes}), clips, texts};
}

// Delete a clip and the texts, sounds and comments stuck to it.
export function deleteClip(edit: EditDoc, clipId: string): EditDoc {
  const scenes = edit.scenes?.filter(scene => scene.clip !== clipId);
  return {...dropComments(dropSounds(edit, clipId), clipId), ...(scenes && {scenes}), clips: edit.clips.filter((c) => c.id !== clipId), texts: edit.texts.filter((t) => !(isClipText(t) && t.clip === clipId))};
}

export {textsOf as clipTexts};

// ---------- text edits (shared by the Inspector, the lane and the canvas) ----------
export const LOOK_KEYS = ['x', 'y', 'w', 'turn', 'align', 'scale', 'font', 'color', 'highlight', 'fill'] as const;

// Change some fields of one text; a field set to undefined is removed.
export function patchText(edit: EditDoc, id: string, patch: Partial<TextItem>): EditDoc {
  return {...edit, texts: edit.texts.map((t) => (t.id === id ? orderText({...t, ...patch}) : t))};
}

export const removeText = (edit: EditDoc, id: string): EditDoc => ({...edit, texts: edit.texts.filter((t) => t.id !== id)});

// One step up (later in texts = drawn on top) or down.
export function moveText(edit: EditDoc, id: string, by: 1 | -1): EditDoc {
  const i = edit.texts.findIndex((t) => t.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= edit.texts.length) return edit;
  const texts = [...edit.texts];
  [texts[i], texts[j]] = [texts[j], texts[i]];
  return {...edit, texts};
}

// A copy right after the original (so it draws just above it).
export function duplicateText(edit: EditDoc, id: string, newId: string): EditDoc {
  const i = edit.texts.findIndex((t) => t.id === id);
  if (i < 0) return edit;
  const texts = [...edit.texts];
  texts.splice(i + 1, 0, orderText({...independentCopy(edit.texts[i]), id: newId}));
  return {...edit, texts};
}

const PLACEHOLDER: Record<TextKind, Partial<TextItem>> = {
  label: {time: '9:00 am', text: 'new label'},
  caption: {text: 'new caption'},
  bubble: {text: 'new bubble'},
  popup: {text: 'new reminder'},
  title: {text: 'day in\nmy life', sub: 'as a swe intern'},
  end: {text: 'follow for more!'},
  card: {card: 'note', ...CARDS.note.start},
  picture: {},
  drawing: {},
};

// A new text. A label, caption or bubble on a clip covers the clip, or starts when the titles over the
// clip's start are gone; a title on a clip starts with it and a popup 0.25 s in, each for its own
// length. With `at` (a frame): starts there, on the clip under it, for `dur` seconds (the T button).
export function addText(edit: EditDoc, kind: TextKind, id: string, opts: {clip?: string; at?: number; dur?: number; words?: Partial<TextItem>} = {}): EditDoc {
  const fps = edit.fps;
  const own = OWN_SECONDS[kind];
  let t: TextItem = {id, kind, text: '', ...PLACEHOLDER[kind], ...opts.words};
  if (kind === 'end') t = {...t, dur: opts.dur ?? END_SECONDS};
  else if (opts.at != null) {
    const at = clipAtFrame(edit, opts.at);
    if (at) t = {...t, clip: at.clip.id, ...(at.offset > 0 ? {start: secondsFor(at.offset, fps)} : {}), dur: opts.dur ?? own ?? FREE_SECONDS};
    else t = {...t, start: secondsFor(Math.max(0, opts.at), fps), dur: opts.dur ?? own ?? FREE_SECONDS};
  } else if (opts.clip && own != null) {
    t = {...t, clip: opts.clip, ...(kind === 'popup' ? {start: POPUP_AT} : {}), dur: opts.dur ?? own};
  } else if (opts.clip) {
    const spans = spanMap(edit);
    const s = spans.get(opts.clip);
    const titles = edit.texts.flatMap((x) => (x.kind === 'title' ? [textWindow(edit, x, spans)].filter((w): w is Span => !!w) : [])).sort((a, b) => a.from - b.from);
    let at = s?.from ?? 0;
    for (const w of titles) if (w.from <= at && at < w.from + w.len) at = w.from + w.len;
    const late = s ? at - s.from : 0;
    t = {...t, clip: opts.clip, ...(s && late > 0 && late < s.len ? {start: secondsFor(late, fps)} : {})};
  } else if (own != null) t = {...t, dur: opts.dur ?? own};
  const texts = [...edit.texts];
  insertText(texts, orderText(t));
  return {...edit, texts};
}

// Re-anchor a text: stick it to `clipId` (or to no clip) without moving it in time.
export function anchorText(edit: EditDoc, id: string, clipId: string | null): EditDoc {
  const t = edit.texts.find((x) => x.id === id);
  if (!t) return edit;
  const span = textSpan(edit, t);
  const fps = edit.fps;
  if (!span) return patchText(edit, id, {clip: clipId ?? undefined});
  if (clipId) {
    const s = spanMap(edit).get(clipId);
    if (!s) return edit;
    const off = span.from - s.from;
    return patchText(edit, id, {clip: clipId, start: off > 0 ? secondsFor(off, fps) : undefined, dur: secondsFor(span.len, fps)});
  }
  return patchText(edit, id, {clip: undefined, start: span.from > 0 ? secondsFor(span.from, fps) : undefined, dur: secondsFor(span.len, fps)});
}

// ---------- the text lane ----------
export type LaneSpan = Span & {missing: boolean; clipEnd: number | null}; // clipEnd: the frame its clip ends on

// Where a text sits on the lane, drawn or not: its span; for a text stuck to a missing clip, where it
// would sit without the clip, so it can still be seen and fixed.
export function laneSpan(edit: EditDoc, t: TextItem, spans: Map<string, ClipSpan> = spanMap(edit)): LaneSpan {
  const s = textSpan(edit, t, spans);
  const c = isClipText(t) ? spans.get(t.clip!) : undefined;
  if (s) return {...s, missing: false, clipEnd: c ? c.from + c.len : null};
  const fps = edit.fps;
  return {from: Math.round((t.start ?? 0) * fps), len: Math.round((t.dur ?? OWN_SECONDS[t.kind] ?? FREE_SECONDS) * fps), missing: true, clipEnd: null};
}

// Lane rows: in order of start (then array order), each block goes in the first row where it overlaps
// nothing. `keep` pins rows already given, so nothing jumps while a block is dragged.
export function laneRows(items: {id: string; from: number; len: number}[], keep?: Map<string, number>): Map<string, number> {
  const rows: Span[][] = [];
  const out = new Map<string, number>();
  const end = (s: Span) => s.from + Math.max(1, s.len);
  const fits = (r: number, s: Span) => !(rows[r] ?? []).some((x) => s.from < end(x) && x.from < end(s));
  const put = (id: string, r: number, s: Span) => {
    (rows[r] ??= []).push(s);
    out.set(id, r);
  };
  const rest: (Span & {id: string; i: number})[] = [];
  items.forEach((s, i) => {
    const r = keep?.get(s.id);
    if (r != null) put(s.id, r, s);
    else rest.push({...s, i});
  });
  rest.sort((a, b) => a.from - b.from || a.i - b.i);
  for (const s of rest) {
    let r = 0;
    while (!fits(r, s)) r++;
    put(s.id, r, s);
  }
  return out;
}

// Put a text on the frames [from, from + len): the lane's drags. A text stuck to a clip re-anchors to
// the clip under its new start, with start and dur written out so the window is exact. The end card
// stays at the end (only its length changes); free texts (the opening title too) count from 0:00.
export function retimeText(edit: EditDoc, id: string, from: number, len: number): EditDoc {
  const t = edit.texts.find((x) => x.id === id);
  if (!t) return edit;
  const fps = edit.fps;
  const total = timelineFrames(edit);
  const f = Math.max(0, Math.round(from));
  const n = Math.max(1, Math.round(len));
  if (t.kind === 'end') return patchText(edit, id, {dur: secondsFor(Math.min(n, Math.max(1, total)), fps)});
  const free = {start: f > 0 ? secondsFor(f, fps) : undefined, dur: secondsFor(n, fps)};
  if (!t.clip) return patchText(edit, id, free);
  const at = clipAtFrame(edit, Math.min(f, total - 1));
  if (!at) return patchText(edit, id, {...free, clip: undefined});
  const off = f - at.from;
  return patchText(edit, id, {clip: at.clip.id, start: off > 0 ? secondsFor(off, fps) : undefined, dur: secondsFor(n, fps)});
}
