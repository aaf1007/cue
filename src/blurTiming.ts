import {blursAnyFrame, boxOn, framesAround, onShot, showSeconds, shownSeconds, sideProblem, type BlurSide, type Picture} from '../shared/blur.ts';
import {clipFrames, type Box, type Clip} from '../shared/types.ts';

export {BLUR_SIDES, blurAreaProblem, showSeconds, type BlurSide} from '../shared/blur.ts';
export type BlurEdge = 'from' | 'to';
export type BlurStatus = 'on' | 'off' | 'outside' | 'never';
export type BlurTimingResult = {box: Box} | {problem: string};

export const blurSeconds = (clip: Clip, box: Box, edge: BlurEdge): number => box[edge] ?? (edge === 'from' ? clip.in : clip.out);

export function blurStatus(clip: Clip, fps: number, box: Box, offset: number): BlurStatus {
  if (!blursAnyFrame(clip, fps, box)) return 'never';
  if (!onShot(clip, fps, offset)) return 'outside';
  return boxOn(clip, fps, box, offset) ? 'on' : 'off';
}

const wrongOrder = (box: Box, edge: BlurEdge): BlurTimingResult => ({
  problem: edge === 'from' ? `Start must be before the end (${showSeconds(box.to!)} s).` : `End must be after the start (${showSeconds(box.from!)} s).`,
});

// The box with one time changed, or why not. An unchanged time gives back the same box.
function setBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, seconds: number): BlurTimingResult {
  const next: Box = {...box, [edge]: seconds};
  if (next.from != null && next.to != null && next.from >= next.to) return wrongOrder(box, edge);
  if (!blursAnyFrame(clip, fps, next)) return {problem: 'No video frame falls between these times.'};
  return {box: box[edge] === seconds ? box : next};
}

export function typeBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, text: string): BlurTimingResult {
  const typed = text.trim() ? Number(text) : NaN;
  if (!Number.isFinite(typed)) return {problem: 'Type a time in seconds.'};
  // The field rounds what it shows: the shown time typed again keeps the exact one.
  if (typed === Number(showSeconds(blurSeconds(clip, box, edge)))) return {box};
  const [start, end] = shownSeconds(clip, fps);
  if (typed >= Math.min(clip.in, start) && typed <= Math.max(clip.out, end)) return setBlurTime(clip, fps, box, edge, typed);
  // The shot's own start or end, typed as shown, can round to just outside it.
  const bound = [clip.in, clip.out].find((seconds) => typed === Number(showSeconds(seconds)));
  if (bound == null) return {problem: `This shot uses ${showSeconds(clip.in)}–${showSeconds(clip.out)} s of its source.`};
  return setBlurTime(clip, fps, box, edge, bound);
}

// Blur from the shot's frame `offset` on, or up to and including it. What the shot's speed skips on that side is hidden
// too, up to the frame next to it: another speed or trim may show it. `to` is exclusive.
export function markBlurTime(clip: Clip, fps: number, box: Box, edge: BlurEdge, offset: number): BlurTimingResult {
  if (!onShot(clip, fps, offset)) return {problem: 'Move the playhead onto this shot first.'};
  const [before, after] = framesAround(clip, fps, offset);
  let seconds: number;
  if (edge === 'from') {
    seconds = offset === 0 ? Math.min(clip.in, before / fps) : Math.min(before, framesAround(clip, fps, offset - 1)[0] + 1) / fps;
  } else {
    const last = offset === clipFrames(clip, fps) - 1;
    seconds = last ? Math.max(clip.out, (after + 1) / fps) : Math.max(after + 1, framesAround(clip, fps, offset + 1)[1]) / fps;
  }
  if (!boxOn(clip, fps, {...box, [edge]: seconds}, offset)) return wrongOrder(box, edge);
  return setBlurTime(clip, fps, box, edge, seconds);
}

export function wholeShot(box: Box): Box {
  if (box.from == null && box.to == null) return box;
  const {from: _from, to: _to, ...rest} = box;
  return rest;
}

// A side as its field shows it: empty when a saved box has no number there.
export const showSide = (box: Box, side: BlurSide): string => (Number.isFinite(box[side]) ? showSeconds(box[side]) : '');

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
