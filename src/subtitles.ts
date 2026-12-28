// SRT and WebVTT files for the cut's captions. Out: the captions the video shows, as plain words. In: a
// file checked and placed on the timeline's frames, for the creator to look over before it is added.
import {addText, clipSpans, heldTexts, secondsFor, textWindow} from '../shared/texts.ts';
import {hasContent, totalFrames, type EditDoc} from '../shared/types.ts';
import {newId} from './util.ts';

export type SubtitleFormat = 'srt' | 'vtt';
export type CaptionCue = {from: number; to: number; text: string}; // frames of the finished video, `to` not included
type FileCue = {start: number; end: number; text: string}; // milliseconds, as the file has them
export type ParsedSubtitles = {cues: FileCue[]; warnings: string[]};
export type CaptionPlacement = {cues: CaptionCue[]; warnings: string[]};

export class SubtitleError extends Error {} // its message is for the creator

const MAX_BYTES = 1024 * 1024;
const MAX_CUES = 1000; // below newId's counter, so one import never repeats an id
const MAX_CHARACTERS = 500;
const NOT_TEXT = 'This file isn’t UTF-8 text. Save it as UTF-8 and try again.';

export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
// No blank lines: one inside a caption would end its cue in the file.
const tidy = (text: string): string => text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean).join('\n');
const byTime = (a: CaptionCue, b: CaptionCue): number => a.from - b.from || a.to - b.to;

// ---------- out ----------
// The captions drawn in the video, in order. One held from the caption before it (a split clip's copy)
// doesn't pop again on screen, so it extends that cue.
export function captionCues(edit: EditDoc): CaptionCue[] {
  if (!hasContent(edit)) return [];
  const spans = new Map(clipSpans(edit).map((span) => [span.clip.id, span]));
  const held = heldTexts(edit, spans);
  const total = totalFrames(edit);
  const drawn: (CaptionCue & {isHeld: boolean})[] = [];
  for (const item of edit.texts) {
    const shown = item.kind === 'caption' ? textWindow(edit, item, spans) : null;
    const text = tidy(item.text.replace(/\*([^*]+)\*/g, '$1')); // *stars* mark a highlight, as in remotion/text.tsx
    if (!shown || !text) continue;
    const from = Math.max(0, shown.from);
    const to = Math.min(total, shown.from + shown.len);
    if (from < to) drawn.push({from, to, text, isHeld: held.has(item.id)});
  }
  const cues: CaptionCue[] = [];
  for (const {isHeld, ...cue} of drawn.sort(byTime)) {
    const previous = isHeld ? cues.findLast((c) => c.to === cue.from && c.text === cue.text) : undefined;
    if (previous) previous.to = cue.to;
    else cues.push(cue);
  }
  return cues.sort(byTime);
}

function timestamp(frame: number, fps: number, separator: string): string {
  const ms = Math.round((frame * 1000) / fps); // rounded before it is divided up, so 59.9996 s reads 01:00.000
  const parts = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  return `${parts.map((n) => String(n).padStart(2, '0')).join(':')}${separator}${String(ms % 1000).padStart(3, '0')}`;
}

export function formatSubtitles(cues: CaptionCue[], fps: number, format: SubtitleFormat): string {
  const vtt = format === 'vtt';
  const blocks = cues.map(({from, to, text}, i) => {
    const time = [from, to].map((frame) => timestamp(frame, fps, vtt ? '.' : ',')).join(' --> ');
    // SRT has no escapes: only the arrow, which would read as a time, is replaced.
    const words = vtt ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : text.replace(/-->/g, '→');
    return `${vtt ? '' : `${i + 1}\n`}${time}\n${words}\n`;
  });
  return (vtt ? ['WEBVTT\n', ...blocks] : blocks).join('\n');
}

// ---------- in ----------
const TIME = String.raw`(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{3})`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?:\s.*)?$`);
// WebVTT escapes a < that is a word, so anything in brackets is a tag or a word's time.
const VTT_TAGS = /<\/?[a-z][^<>]*>|<\d[\d:]*\.\d{3}>|\{\\[^{}]*\}/gi;
// SRT has no escapes, so only the tags players and converters write, and {\an8} positions: "a <b and c> d" are words.
const tag = (names: string): string => String.raw`<\/?(?:${names})\s*\/?>|<(?:${names})\s+[\w:-]+\s*=[^<>]*>`;
const NEW_LINE = new RegExp(tag('br|p|div'), 'gi');
const SRT_TAGS = new RegExp([
  tag('b|i|u|s|em|strong|strike|del|font|span|ruby|rt|rp|script'),
  String.raw`<c(?:\.[\w-]+)+>|(?<=^|\n)<v(?:\.[\w-]+)*\s[^<>]+>`, // WebVTT's, kept by some converters
  String.raw`<(?:\d+:)?\d\d:\d\d[.,]\d{3}>`,
  String.raw`\{\\[^{}]*\}`,
].join('|'), 'gi');
// WebVTT's too, but one letter is a word by itself: "press <c>". A tag only when the caption also closes it.
const VTT_PAIRS = [['</c>', /<\/?c>/gi], ['</v>', /<\/v>|<v(?:\.[\w-]+)*(?:\s[^<>]+)?>/gi]] as const;
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const ENTITIES: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f'};

const milliseconds = ([h, m, s, ms]: string[]): number => ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);

function withoutTags(raw: string, vtt: boolean): string {
  const lines = raw.replace(NEW_LINE, '\n');
  if (vtt) return lines.replace(VTT_TAGS, '');
  const paired = VTT_PAIRS.filter(([close]) => lines.toLowerCase().includes(close));
  return paired.reduce((text, [, pattern]) => text.replace(pattern, ''), lines).replace(SRT_TAGS, '');
}

// Tags are removed before entities are read, so an escaped "<b>" stays words. Nothing is drawn as HTML.
function plainWords(bare: string, vtt: boolean): string {
  const text = vtt ? bare.replace(/&(amp|lt|gt|quot|#39|nbsp|lrm|rlm);/g, (_, name: string) => ENTITIES[name]) : bare;
  return tidy(text.replace(CONTROLS, ''));
}

export function parseSubtitles(source: string): ParsedSubtitles {
  if (source.includes('\0')) throw new SubtitleError(NOT_TEXT);
  const lines = source.replace(/^\ufeff/, '').split(/\r\n?|\n/);
  const vtt = /^WEBVTT(?:\s|$)/.test(lines[0]);
  const cues: FileCue[] = [];
  let untimed = 0;
  let empty = 0;
  let tagged = 0;
  let next = 0;
  // WebVTT's header ends at a blank line or the first time.
  if (vtt) while (next < lines.length && lines[next].trim() && !lines[next].includes('-->')) next++;
  while (next < lines.length) {
    const first = next;
    while (next < lines.length && lines[next].trim()) next++;
    const block = lines.slice(first, next++);
    if (!block.length || (vtt && /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block[0]))) continue;
    const arrows = block.flatMap((line, i) => (line.includes('-->') ? [i] : []));
    if (!arrows.length) {
      untimed++;
      continue;
    }
    const stray = arrows.find((at, i) => at > 1 || i > 0);
    if (stray !== undefined) throw new SubtitleError(`Line ${first + stray + 1}: leave a blank line between captions, and keep “-->” out of their words.`);
    const line = `Line ${first + arrows[0] + 1}`;
    const timing = TIMING.exec(block[arrows[0]]);
    if (!timing) throw new SubtitleError(`${line}: this time can’t be read. It should look like 00:00:01,000 --> 00:00:02,500.`);
    const start = milliseconds(timing.slice(1, 5));
    const end = milliseconds(timing.slice(5, 9));
    if (end < start) throw new SubtitleError(`${line}: this caption ends before it starts.`);
    const raw = block.slice(arrows[0] + 1).join('\n');
    const bare = withoutTags(raw, vtt);
    const text = plainWords(bare, vtt);
    if (!text) {
      empty++;
      continue;
    }
    if (text.length > MAX_CHARACTERS) throw new SubtitleError(`${line}: this caption is too long (over ${MAX_CHARACTERS} characters).`);
    if (cues.length === MAX_CUES) throw new SubtitleError(`This file has over ${MAX_CUES} captions. Split it into smaller files.`);
    if (bare !== raw) tagged++;
    cues.push({start, end, text});
  }
  if (!cues.length) throw new SubtitleError('No captions found. Choose an SRT or WebVTT file with timed captions.');
  const warnings: string[] = [];
  if (untimed) warnings.push(`Left out ${plural(untimed, 'block')} of text without a time.`);
  if (empty) warnings.push(`Left out ${plural(empty, 'caption')} with no words.`);
  if (tagged) warnings.push(`Removed formatting from ${plural(tagged, 'caption')}.`);
  return {cues, warnings};
}

export async function readSubtitleFile(file: Blob): Promise<ParsedSubtitles> {
  if (file.size > MAX_BYTES) throw new SubtitleError('This file is over 1 MB. Choose a smaller SRT or WebVTT file.');
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    throw new SubtitleError(NOT_TEXT);
  }
  return parseSubtitles(text);
}

// The file's cues on the timeline's frames, cut to the video's length, and what the creator should know.
export function placeSubtitles(parsed: ParsedSubtitles, edit: EditDoc): CaptionPlacement {
  const total = hasContent(edit) ? totalFrames(edit) : 0;
  const frame = (ms: number): number => Math.round((ms * edit.fps) / 1000);
  const cues: CaptionCue[] = [];
  let late = 0;
  let brief = 0;
  let trimmed = 0;
  for (const {start, end, text} of parsed.cues) {
    const from = frame(start);
    const to = frame(end);
    if (from >= total) late++;
    else if (to <= from) brief++;
    else {
      if (to > total) trimmed++;
      cues.push({from, to: Math.min(to, total), text});
    }
  }
  const current = captionCues(edit);
  const overlapping = cues.filter((cue) => current.some((c) => cue.from < c.to && c.from < cue.to)).length;
  const crossing = cues.filter((cue) => cues.some((c) => c !== cue && cue.from < c.to && c.from < cue.to)).length;
  const starred = cues.filter((cue) => /\*[^*]+\*/.test(cue.text)).length;
  const warnings = [...parsed.warnings];
  if (late) warnings.push(`Left out ${plural(late, 'caption')} after the video ends.`);
  if (brief) warnings.push(`Left out ${plural(brief, 'caption')} shorter than one frame.`);
  if (trimmed) warnings.push(`Trimmed ${plural(trimmed, 'caption')} to the video’s end.`);
  if (starred) warnings.push(`*Starred* words in ${plural(starred, 'caption')} will be highlighted.`);
  if (crossing) warnings.push(`${plural(crossing, 'caption')} in this file overlap each other and will cover each other’s words.`);
  if (overlapping) warnings.push(`Your current captions stay. ${plural(overlapping, 'caption')} will overlap them.`);
  return {cues, warnings};
}

// Free captions, timed from 0:00. Like any new caption they go below the titles and the end card.
export function appendCaptions(edit: EditDoc, cues: CaptionCue[]): EditDoc {
  return cues.reduce((doc, {from, to, text}) => addText(doc, 'caption', newId('t'), {
    words: {text, start: secondsFor(from, edit.fps), dur: secondsFor(to - from, edit.fps)},
  }), edit);
}

// Changes when a frame of the video would show another moment: an import checked before that is out of date.
export const timelineKey = (project: string, edit: EditDoc): string =>
  JSON.stringify([project, edit.fps, edit.clips.map((clip) => [clip.id, clip.src, clip.in, clip.out, clip.speed])]);
