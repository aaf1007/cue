// When a blur box is on, and whether it hides anything: a pixel of the picture, on a frame of its shot. The
// composition, the Inspector, the edits that move masks and the checks before an export all ask here.
//
// A box belongs to the footage it hides, not to a place in the shot. So it is timed by the source frame on
// screen, never by the shot's exact In: the picture starts on the whole frame nearest that In, up to half a frame
// away. Once a source frame is hidden, no trim, slip, split or speed change can show it.
import {clipFrames, clipSpeed, type Box, type Clip, type EditDoc} from './types.ts';

export const BLUR_SIDES = ['x', 'y', 'w', 'h'] as const;
export type BlurSide = (typeof BLUR_SIDES)[number];
export type Picture = Pick<EditDoc, 'width' | 'height'>;

export const showSeconds = (seconds: number): string => String(Number(seconds.toFixed(3)));

const HAIR = 1e-6; // float noise, in frames or seconds

// Where the composition starts the picture (its trimBefore), in frames of the source at the video's fps.
export const firstFrame = (clip: Clip, fps: number): number => Math.round(clip.in * fps);

// The source frame on screen on the shot's frame `offset`, counted at the video's fps.
export const drawnFrame = (clip: Clip, fps: number, offset: number): number =>
  Math.floor(firstFrame(clip, fps) + offset * clipSpeed(clip) + HAIR);

// The second that source frame starts on.
export const sourceAt = (clip: Clip, fps: number, offset: number): number => drawnFrame(clip, fps, offset) / fps;

// A box is on for every source frame that any part of [from, to) falls in: a time typed or written between two
// frames hides both sides of it. (The box's number stands alone: one written as text still compares as a number.)
const started = (box: Box, frame: number, fps: number): boolean => box.from == null || (frame + 1) / fps - HAIR > box.from;
const ended = (box: Box, frame: number, fps: number): boolean => box.to != null && !(frame / fps + HAIR < box.to);

export const hidesSource = (box: Box, fps: number, frame: number): boolean => started(box, frame, fps) && !ended(box, frame, fps);

export const boxOn = (clip: Clip, fps: number, box: Box, offset: number): boolean => hidesSource(box, fps, drawnFrame(clip, fps, offset));

export const onShot = (clip: Clip, fps: number, offset: number): boolean => offset >= 0 && offset < clipFrames(clip, fps);

// The first of the shot's frames that passes a test every later one passes too, or its length when none does.
// Source frames only rise, so halving finds it (this runs on every frame while the video plays). A hand-written
// length can give more frames than whole numbers can count, even Infinity, where halving would never end: the
// search stops at the last safe one.
function firstOffset(clip: Clip, fps: number, passes: (frame: number) => boolean): number {
  let low = 0;
  let high = Math.min(clipFrames(clip, fps), Number.MAX_SAFE_INTEGER);
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (passes(drawnFrame(clip, fps, middle))) high = middle;
    else low = middle + 1;
  }
  return low;
}

// The first and last of the shot's frames a box is on, or null when it never shows.
export function blurredFrames(clip: Clip, fps: number, box: Box): [first: number, last: number] | null {
  const first = firstOffset(clip, fps, (frame) => started(box, frame, fps));
  const end = firstOffset(clip, fps, (frame) => ended(box, frame, fps));
  return first < end ? [first, end - 1] : null;
}

export const blursAnyFrame = (clip: Clip, fps: number, box: Box): boolean => blurredFrames(clip, fps, box) !== null;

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
