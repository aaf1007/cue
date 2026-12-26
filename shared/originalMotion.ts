import {pieces, readFollow, wordFrame} from './motion.ts';
import {MAX_MOTION_SECONDS, MotionError, validateCaptionMotion, validateMotionDesign, type CaptionMotion, type MotionDesign} from './motionDesign.ts';
import type {Span} from './timing.ts';
import type {TextItem} from './types.ts';

// An incomplete binding can be saved and repaired, but never silently exported.
export class MotionLinkError extends MotionError {}

type CaptionWord = {word: string; start: number; end: number};
type Selection = {first: number; count: number};
export type ResolvedMotion = Span & {design: MotionDesign; words: CaptionWord[]};

// Followed and Revealed count words within each styled piece. DOM Range uses UTF-16
// offsets in the visible text, including whitespace but excluding markup.
export function captionWords(text: string): CaptionWord[] {
  if (text.length > 2048) throw new MotionError('Shorten the caption to 2048 characters before adding motion.');
  const result: CaptionWord[] = [];
  let offset = 0;
  for (const {words} of pieces(text)) {
    for (const match of words.matchAll(/\S+/g)) {
      const start = offset + match.index;
      result.push({word: match[0], start, end: start + match[0].length});
    }
    offset += words.length;
  }
  return result;
}

// A local change detector, never a search for the next similar phrase. Include the word
// count so deleting one occurrence cannot silently move the link to its identical neighbor.
function fingerprint(words: {word: string}[], total: number): number {
  let value = total;
  for (const {word} of words) {
    for (let i = 0; i < word.length; i++) value = Math.imul(value, 16777619) ^ word.charCodeAt(i);
    value = Math.imul(value, 16777619) ^ 32;
  }
  return value >>> 0;
}

export function bindMotion(item: TextItem, design: unknown, {first, count, fps}: Selection & {fps: number}): CaptionMotion {
  validateMotionDesign(design);
  const words = captionWords(item.text);
  const anchor = {first, count, fingerprint: fingerprint(words.slice(first, first + count), words.length)};
  const motion: CaptionMotion = {design: structuredClone(design), anchor};
  if (item.originalMotion?.split) motion.split = {...item.originalMotion.split};
  resolveMotion({...item, originalMotion: motion}, fps);
  return motion;
}

// Frame zero is the caption's first frame. A negative start is intentional when a
// drawing continues over a cut or the caption appears partway through a clip effect.
export function resolveMotion(item: TextItem, fps: number): ResolvedMotion | null {
  if (item.originalMotion === undefined) return null;
  validateCaptionMotion(item);
  const {design, anchor, split} = item.originalMotion;
  const {first, count} = anchor;
  const all = captionWords(item.text);
  const words = all.slice(first, first + count);
  if (words.length !== count || fingerprint(words, all.length) !== anchor.fingerprint) {
    throw new MotionLinkError('Motion lost its link. Select replacement words or remove the drawing.');
  }
  const {timing} = design;
  const frame = (seconds: number): number => Math.round(seconds * fps);
  let from: number;
  let len: number;
  if (timing.relativeTo === 'words') {
    const follow = readFollow(item.follow);
    if (!follow || follow.at.length !== all.length || follow.at.some((time, index) => index > 0 && time < follow.at[index - 1])) {
      throw new MotionLinkError('Missing or inconsistent word times. Restore the timing or use caption timing.');
    }
    from = wordFrame(follow, follow.at[first], fps, timing.offset);
    len = wordFrame(follow, follow.at[first + count - 1], fps, timing.tail) - from;
  } else {
    if (timing.relativeTo === 'clip' && !item.clip) throw new MotionLinkError('Attach the caption to a clip or use caption timing.');
    const elapsed = timing.relativeTo === 'clip' ? frame(item.start ?? 0) + (split?.clip ?? 0) : split?.caption ?? 0;
    from = frame(timing.offset) - elapsed;
    len = frame(timing.duration);
  }
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(len) || len < 1 || len > MAX_MOTION_SECONDS * fps) {
    throw new MotionError(`Motion timing must cover at least one frame and at most ${MAX_MOTION_SECONDS} seconds. Shorten the selection or adjust the timing.`);
  }
  return {design, words, from, len};
}

// Splits that put all ink on one half still belong together after a speed change
// or reorder. The local identity travels with the copy and never enters the design.
export function motionOrigin(item: TextItem): number {
  return item.originalMotion?.split?.origin ?? fingerprint([{word: item.id}], 1);
}

// A caption moved wholly to the second shot has elapsed clip time but no elapsed
// caption time. A copy carrying on at the cut has both.
export function afterMotionSplit(item: TextItem, clipFrames: number, captionFrames: number): TextItem {
  const motion = item.originalMotion;
  if (!motion) return item;
  try {
    validateCaptionMotion(item);
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    // Never rewrite a clock from a version we cannot interpret.
    return item;
  }
  const clip = (motion.split?.clip ?? 0) + clipFrames;
  const caption = (motion.split?.caption ?? 0) + captionFrames;
  return {...item, originalMotion: {...structuredClone(motion), split: {clip, caption, origin: motionOrigin(item)}}};
}
