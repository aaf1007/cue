import {boxOn, clipFrames, clipSpeed, type Box, type Clip, type EditDoc} from '../shared/types.ts';

export const BLUR_SIDES = ['x', 'y', 'w', 'h'] as const;
export type BlurSide = (typeof BLUR_SIDES)[number];
type Picture = Pick<EditDoc, 'width' | 'height'>;
export type BlurEdge = 'from' | 'to';
export type BlurStatus = 'on' | 'off' | 'outside' | 'never';
export type BlurTimingResult = {box: Box} | {problem: string};

// The source second Vlog.tsx draws on the shot's frame `offset`. The same arithmetic, term for term: a
// saved time is compared with it exactly, so a rounding difference would cover a frame too many or too few.
export const sourceAt = (clip: Clip, fps: number, offset: number): number => clip.in + (offset / fps) * clipSpeed(clip);

export const showSeconds = (seconds: number): string => String(Number(seconds.toFixed(3)));
export const blurSeconds = (clip: Clip, box: Box, edge: BlurEdge): number => box[edge] ?? (edge === 'from' ? clip.in : clip.out);

const onShot = (clip: Clip, fps: number, offset: number): boolean => offset >= 0 && offset < clipFrames(clip, fps);

// Only the first frame at or after `from` needs checking: if the box is off there, it is off on every later
// one. Frame times only rise, so halving finds it (this runs on every frame while the video plays).
function blursAnyFrame(clip: Clip, fps: number, box: Box): boolean {
  let low = 0;
  let high = box.from == null ? 0 : clipFrames(clip, fps);
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sourceAt(clip, fps, middle) < box.from!) low = middle + 1;
    else high = middle;
  }
  return onShot(clip, fps, low) && boxOn(box, sourceAt(clip, fps, low));
}

export function blurStatus(clip: Clip, fps: number, box: Box, offset: number): BlurStatus {
  if (!blursAnyFrame(clip, fps, box)) return 'never';
  if (!onShot(clip, fps, offset)) return 'outside';
  return boxOn(box, sourceAt(clip, fps, offset)) ? 'on' : 'off';
}

// The box with one time changed, or why not. An unchanged time gives back the same box.
function setBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, seconds: number): BlurTimingResult {
  const next: Box = {...box, [edge]: seconds};
  if (next.from != null && next.to != null && next.from >= next.to) {
    return {problem: edge === 'from' ? `Start must be before the end (${showSeconds(next.to)} s).` : `End must be after the start (${showSeconds(next.from)} s).`};
  }
  if (!blursAnyFrame(clip, fps, next)) return {problem: 'No video frame falls between these times.'};
  return {box: box[edge] === seconds ? box : next};
}

export function typeBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, text: string): BlurTimingResult {
  const typed = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(typed)) return {problem: 'Type a time in seconds.'};
  // The field rounds what it shows: the shown time typed again keeps the exact one.
  if (typed === Number(showSeconds(blurSeconds(clip, box, edge)))) return {box};
  if (typed >= clip.in && typed <= clip.out) return setBlurTime(clip, fps, box, edge, typed);
  // The shot's own start or end, typed as shown, can round to just outside it.
  const bound = [clip.in, clip.out].find((seconds) => typed === Number(showSeconds(seconds)));
  if (bound == null) return {problem: `This shot uses ${showSeconds(clip.in)}–${showSeconds(clip.out)} s of its source.`};
  return setBlurTime(clip, fps, box, edge, bound);
}

// Make the shot's frame `offset` the first or the last blurred one. `to` is exclusive: the next frame's time.
export function markBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, offset: number): BlurTimingResult {
  if (!onShot(clip, fps, offset)) return {problem: 'Move the playhead onto this shot first.'};
  if (edge === 'from') return setBlurTime(clip, fps, box, edge, sourceAt(clip, fps, offset));
  const last = offset === clipFrames(clip, fps) - 1;
  return setBlurTime(clip, fps, box, edge, last ? clip.out : Math.min(clip.out, sourceAt(clip, fps, offset + 1)));
}

export function wholeShot(box: Box): Box {
  if (box.from == null && box.to == null) return box;
  const {from: _from, to: _to, ...rest} = box;
  return rest;
}

// A side as its field shows it: empty when a saved box has no number there.
export const showSide = (box: Box, side: BlurSide): string => (Number.isFinite(box[side]) ? showSeconds(box[side]) : '');

// Under one pixel of the picture, float noise aside. False for NaN: a missing number is reported as that.
const thin = (part: number, pixels: number): boolean => part * pixels < 1 - 1e-6;

// Why this side keeps the box from covering a pixel of the picture, or null. A box may cross any edge. The
// opposite number's own fault isn't blamed on this one, so two bad numbers can be put right one at a time.
function sideProblem(picture: Picture, box: Box, side: BlurSide): string | null {
  if (!Number.isFinite(box[side])) return `${side} must be a number.`;
  const across = side === 'x' || side === 'w';
  const [start, size, pixels] = across ? [box.x, box.w, picture.width] : [box.y, box.h, picture.height];
  const least = Math.ceil(1000 / pixels) / 1000; // one pixel, in the three decimals a field shows
  const isSize = side === 'w' || side === 'h';
  if (isSize && thin(size, pixels)) return `${side} must be at least ${least}, or the box covers nothing.`;
  if (!isSize && thin(1 - start, pixels)) return `${side} must be at most ${showSeconds(1 - least)}, or the box is outside the picture.`;
  if (!thin(size, pixels) && thin(start + size, pixels)) return `${across ? 'x + w' : 'y + h'} must be at least ${least}, or the box is outside the picture.`;
  return null;
}

export function blurAreaProblem(picture: Picture, box: Box): string | null {
  for (const side of BLUR_SIDES) {
    const problem = sideProblem(picture, box, side);
    if (problem) return problem;
  }
  return null;
}

export function typeBlurArea(picture: Picture, box: Box, side: BlurSide, text: string): BlurTimingResult {
  const typed = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(typed)) return {problem: `Type a number for ${side}.`};
  // As with the times, the shown number typed again keeps the exact one.
  const same = typed === box[side] || typed === Number(showSide(box, side) || NaN);
  const next: Box = same ? box : {...box, [side]: typed};
  // A saved box past the top or left edge can move back in steps, never further out.
  if (next[side] < 0 && !(next[side] >= box[side])) return {problem: `${side} can't be negative.`};
  const problem = sideProblem(picture, next, side);
  return problem ? {problem} : {box: next};
}
