// Whether a blur box hides anything: a pixel of the picture, on a frame of its shot. Shared by the
// Inspector and the check on chat proposals, so both refuse the same boxes.
import {boxOn, clipFrames, clipSpeed, type Box, type Clip, type EditDoc} from './types.ts';

export const BLUR_SIDES = ['x', 'y', 'w', 'h'] as const;
export type BlurSide = (typeof BLUR_SIDES)[number];
export type Picture = Pick<EditDoc, 'width' | 'height'>;

export const showSeconds = (seconds: number): string => String(Number(seconds.toFixed(3)));

// The source second Vlog.tsx draws on the shot's frame `offset`. The same arithmetic, term for term: a
// saved time is compared with it exactly, so a rounding difference would cover a frame too many or too few.
export const sourceAt = (clip: Clip, fps: number, offset: number): number => clip.in + (offset / fps) * clipSpeed(clip);

export const onShot = (clip: Clip, fps: number, offset: number): boolean => offset >= 0 && offset < clipFrames(clip, fps);

// Only the first frame at or after `from` needs checking: if the box is off there, it is off on every later
// one. Frame times only rise, so halving finds it (this runs on every frame while the video plays). A
// hand-written length can give more frames than whole numbers can count, even Infinity, where halving would
// never end: the search stops at the last safe one.
export function blursAnyFrame(clip: Clip, fps: number, box: Box): boolean {
  let low = 0;
  let high = box.from == null ? 0 : Math.min(clipFrames(clip, fps), Number.MAX_SAFE_INTEGER);
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (sourceAt(clip, fps, middle) < box.from!) low = middle + 1;
    else high = middle;
  }
  return onShot(clip, fps, low) && boxOn(box, sourceAt(clip, fps, low));
}

// Under one pixel of the picture, float noise aside. False for NaN: a missing number is reported as that.
const thin = (part: number, pixels: number): boolean => part * pixels < 1 - 1e-6;

// Why this side keeps the box from covering a pixel of the picture, or null. A box may cross any edge. The
// opposite number's own fault isn't blamed on this one, so two bad numbers can be put right one at a time.
export function sideProblem(picture: Picture, box: Box, side: BlurSide): string | null {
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
