// When a blur box is on, and whether it hides anything: a pixel of the picture, on a frame of its shot. The
// composition, the Inspector, the edits that move masks and the checks before an export all ask here.
//
// A box belongs to the footage it hides, not to a place in the shot, so its times are seconds of the recording. At
// normal speed the video only ever shows the recording at whole frames of its own fps: the picture starts on the one
// nearest the shot's In, up to half a frame away. Another speed also shows it between two of them, where the picture
// can be the one before, the one after or, in a faster recording, one in between. So a box is on there when it is on
// at either, which can blur a frame beside the ones marked. What a marked frame shows stays hidden through any trim,
// slip, split or speed change, unless the recording is slower than the video.
import {clipFrames, clipSpeed, type Box, type Clip, type EditDoc} from './types.ts';

// Masks are in canvas coordinates. Only a whole-frame mask is independent of the recording's crop.
export const coversFrame = ({x, y, w, h}: Box): boolean => x <= 0 && y <= 0 && 1 - x - w <= 0 && 1 - y - h <= 0;
export const hasPartialMask = ({blur}: Clip): boolean =>
  blur !== undefined && (!Array.isArray(blur) || blur.some(box => !box || !coversFrame(box)));

export const BLUR_SIDES = ['x', 'y', 'w', 'h'] as const;
export type BlurSide = (typeof BLUR_SIDES)[number];
export type Picture = Pick<EditDoc, 'width' | 'height'>;

export const showSeconds = (seconds: number): string => String(Number(Number(seconds).toFixed(3))); // one written as text too

const HAIR = 1e-6; // float noise, in frames or seconds

// Where the composition starts the picture (its trimBefore), in frames of the source at the video's fps.
export const firstFrame = (clip: Clip, fps: number): number => Math.round(clip.in * fps);

// The whole frames of the recording around what the shot's frame `offset` shows: the same one twice at normal speed.
export function framesAround(clip: Clip, fps: number, offset: number): [before: number, after: number] {
  const at = firstFrame(clip, fps) + offset * clipSpeed(clip);
  return [Math.floor(at + HAIR), Math.ceil(at - HAIR)];
}

// The seconds of the recording the shot shows. They can pass its In and Out by up to a frame or so.
export function shownSeconds(clip: Clip, fps: number): [start: number, end: number] {
  const [, last] = framesAround(clip, fps, clipFrames(clip, fps) - 1);
  return [firstFrame(clip, fps) / fps, (last + 1) / fps];
}

// A box is on at every whole frame that any part of [from, to) falls in: a time typed or written between two frames
// hides both sides of it. (The box's number stands alone: one written as text still compares as a number.)
const started = (box: Box, frame: number, fps: number): boolean => box.from == null || (frame + 1) / fps - HAIR > box.from;
const ended = (box: Box, frame: number, fps: number): boolean => box.to != null && !(frame / fps + HAIR < box.to);

export const hidesFrame = (box: Box, fps: number, frame: number): boolean => started(box, frame, fps) && !ended(box, frame, fps);

// The first and last whole frames a box is on, whatever shot shows them. Without a time there is no end to that side.
export const markedFrames = (box: Box, fps: number): [first: number, last: number] => [
  box.from == null ? -Infinity : Math.floor((Number(box.from) + HAIR) * fps),
  box.to == null ? Infinity : Math.ceil((Number(box.to) - HAIR) * fps) - 1,
];

export const boxOn = (clip: Clip, fps: number, box: Box, offset: number): boolean =>
  framesAround(clip, fps, offset).some((frame) => hidesFrame(box, fps, frame));

export const onShot = (clip: Clip, fps: number, offset: number): boolean => offset >= 0 && offset < clipFrames(clip, fps);

// The first of the shot's frames that passes a test every later one passes too, or its length when none does.
// The recording only runs forward, so halving finds it (this runs on every frame while the video plays). A hand-written
// length can give more frames than whole numbers can count, even Infinity, where halving would never end: the
// search stops at the last safe one.
function firstOffset(clip: Clip, fps: number, passes: (around: [before: number, after: number]) => boolean): number {
  let low = 0;
  let high = Math.min(clipFrames(clip, fps), Number.MAX_SAFE_INTEGER);
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (passes(framesAround(clip, fps, middle))) high = middle;
    else low = middle + 1;
  }
  return low;
}

// The first and last of the shot's frames a box is on, or null when it never shows.
export function blurredFrames(clip: Clip, fps: number, box: Box): [first: number, last: number] | null {
  const first = firstOffset(clip, fps, ([, after]) => started(box, after, fps));
  const end = firstOffset(clip, fps, ([before]) => ended(box, before, fps));
  // Times the wrong way round hide no frame, although one can lie between them.
  return first < end && boxOn(clip, fps, box, first) ? [first, end - 1] : null;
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
