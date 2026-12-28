// How a text comes on and goes. Each kind has a way of its own (a caption pops, a title fades out), which it keeps on
// the side where it sets none. The pictures of it are drawn in remotion/textMotion.ts.
import {drawFrames} from './freehand.ts';
import {isDrawn} from './cards.ts';
import {TEXT_MOTIONS, type TextFollow, type TextItem, type TextMotion} from './types.ts';

export const MOTION_NAMES: Record<TextMotion, string> = {
  none: 'None', fade: 'Fade', slide: 'Slide', scale: 'Scale', pop: 'Pop', fall: 'Fall', blur: 'Blur', zoom: 'Zoom', rise: 'Rise', spin: 'Spin', type: 'Typewriter', words: 'Word by word',
};
export type MotionSide = 'enter' | 'exit';
export const MOTION_KEYS = ['enter', 'exit', 'shake'] as const;

// One side in words: "slide in", "out at once".
export function motionWords(side: MotionSide, motion?: TextMotion | null): string {
  const way = side === 'enter' ? 'in' : 'out';
  return motion === 'none' ? way + ' at once' : motion ? MOTION_NAMES[motion].toLowerCase() + ' ' + way : 'default way ' + way;
}

export const hasMotion = (text: TextItem): boolean => text.kind !== 'popup' && MOTION_KEYS.some((key) => text[key]); // a popup has only its own

const SECONDS: Partial<Record<TextMotion, number>> = {pop: 0.45, fall: 0.6, spin: 0.5};
const EACH = {type: 0.035, words: 0.12}; // seconds a character or a word takes
const LEAVING = {type: 0.5, words: 0.5, other: 0.75}; // the way out is quicker
const MOST: Record<MotionSide, number> = {enter: 0.6, exit: 0.4}; // of the text's time, so the rest can be read
const OWN_FRAMES = {enter: 8, exit: 4}; // what the kinds' own ways take at most

// A line's plain and *starred* pieces, in order.
export const pieces = (text: string): {words: string; starred: boolean}[] =>
  text.split(/(\*[^*]+\*)/g).map((part) => (part.length > 2 && part.startsWith('*') && part.endsWith('*') ? {words: part.slice(1, -1), starred: true} : {words: part, starred: false}));

// A line's characters as the eye counts them: a flag emoji is one, not two halves.
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export const graphemes = (s: string): string[] => Array.from(segmenter.segment(s), (x) => x.segment);

// How many characters a line shows (the stars don't count).
export const visibleLength = (text: string): number => pieces(text).reduce((n, p) => n + graphemes(p.words).length, 0);

// What comes on one after another: characters, or words with the space after them.
export type By = 'type' | 'words';
export const unitsOf = (words: string, by: By): string[] => (by === 'type' ? graphemes(words) : words.match(/\s*\S+\s*/g) ?? []);
export const countUnits = (text: string, by: By): number => pieces(text).reduce((n, p) => n + unitsOf(p.words, by).length, 0);

// The lines a side works on, in order. A title's sub types on by itself once the title is there.
export const movingLines = (text: TextItem, side: MotionSide): string[] =>
  text.kind === 'picture' || isDrawn(text) ? [] : text.kind === 'label' ? [text.time ?? '', text.text] : text.kind === 'title' && side === 'exit' ? [text.text, text.sub ?? ''] : [text.text];

// How one side of a text goes. One without words can't come on word by word: it fades.
export function motionOf(text: TextItem, side: MotionSide): TextMotion | undefined {
  const motion = text[side];
  return (motion === 'type' || motion === 'words') && !movingLines(text, side).some((line) => countUnits(line, motion)) ? 'fade' : motion;
}

// The frames one side takes on a text that is on screen for `len` of them; 0 when it is there, or gone, at once.
export function motionFrames(text: TextItem, side: MotionSide, len: number, fps: number): number {
  const motion = motionOf(text, side);
  if (!motion || motion === 'none' || text.kind === 'popup') return 0;
  const by = motion === 'type' || motion === 'words' ? motion : null;
  const seconds = by ? EACH[by] * movingLines(text, side).reduce((n, line) => n + countUnits(line, by), 0) : SECONDS[motion] ?? 0.4;
  const quicker = side === 'exit' ? LEAVING[by ?? 'other'] : 1;
  return Math.min(Math.floor(len * MOST[side]), Math.max(1, Math.round(seconds * quicker * fps)));
}

// The first of a text's frames that shows it at rest, and the last one before it goes.
export function settledFrame(text: TextItem, len: number, fps: number): number {
  if (text.kind === 'drawing' && text.ink && !text.enter) return drawFrames(text.ink.seconds, len, fps) - 1;
  return Math.max(0, Math.min(len - 1, text.enter && text.kind !== 'popup' ? motionFrames(text, 'enter', len, fps) : OWN_FRAMES.enter));
}
export const lastFullFrame = (text: TextItem, len: number, fps: number): number =>
  len - 1 - (text.exit && text.kind !== 'popup' ? motionFrames(text, 'exit', len, fps) : OWN_FRAMES.exit);

// The frame halfway through one side: the way the kind has by itself, when the text sets none.
export function movingFrame(text: TextItem, side: MotionSide, len: number, fps: number): number {
  if (text.kind === 'drawing' && side === 'enter' && !text.enter) return Math.ceil(settledFrame(text, len, fps) / 2);
  const half = Math.ceil((motionFrames(text, side, len, fps) || OWN_FRAMES[side]) / 2);
  return Math.max(0, Math.min(len - 1, side === 'enter' ? half : len - half));
}

// One written by hand, by its value or by the name Studio shows, in any case.
export function readMotion(value: unknown): TextMotion | undefined {
  const name = String(value).trim().toLowerCase();
  return TEXT_MOTIONS.find((motion) => motion === name || MOTION_NAMES[motion].toLowerCase() === name.replace(/[-_\s]+/g, ' '));
}

// The drawing and the spoken word must land on the same output frame. Offsets and tails
// are creative choices in playback seconds, independent of the recording's speed.
export function wordFrame(follow: TextFollow, seconds: number, fps: number, offset = 0): number {
  const clock = follow.clock;
  if (!clock) return Math.round((seconds + offset) * fps);
  const time = (seconds - clock.elapsed) / clock.rate;
  return Math.round((time + offset) * fps + 1e-8); // splitting exactly on a half-frame can round down
}

// How many words of a caption that follows speech have been said by frame `f` of it. A caption with more words than times
// has the last ones said together.
export const wordsSaid = (follow: TextFollow, f: number, fps: number, words: number): number => {
  const {at} = follow;
  const said = at.filter((seconds) => wordFrame(follow, seconds, fps) <= f).length;
  return said >= at.length ? words : Math.min(words, said);
};

// One written by hand: the same when it is fine as it is, corrected, or undefined.
export function readFollow(value: unknown): TextFollow | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const {type, at} = value as {type?: unknown; at?: unknown};
  if ((type !== 'highlight' && type !== 'build') || !Array.isArray(at) || !at.length) return undefined;
  const {clock} = value as TextFollow;
  if (clock !== undefined && (!Number.isFinite(clock?.elapsed) || !Number.isFinite(clock?.rate) || clock.rate <= 0)) return undefined;
  const fine = at.every((one) => typeof one === 'number' && Number.isFinite(one) && one >= 0);
  return fine ? (value as TextFollow) : undefined;
}
