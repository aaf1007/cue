import {clipSpans} from '../shared/texts.ts';
import {boxOn, clipFrames, clipSpeed, type Box, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {canon, newId} from './util.ts';

export type SourceRange = {start: number; end: number; replace?: Clip};
type InsertOptions = {edit: EditDoc; media: MediaInfo; afterId?: string; range?: SourceRange};
type InsertResult = {edit: EditDoc; id: string; frame: number};

const END_SLACK = 0.00001; // how far past a recording's measured length a range may end
const HAIR = 0.000001; // seconds: float rounding then never turns a timed mask on a frame late

export class InvalidSourceRange extends Error {}

const readable = (media: MediaInfo): boolean => Number.isFinite(media.duration) && media.duration > 0;
const fits = (clip: Clip, start: number, media: MediaInfo): boolean => start + (clip.out - clip.in) <= media.duration + END_SLACK;

function checkDuration(media: MediaInfo): void {
  if (readable(media)) return;
  throw new InvalidSourceRange(`The length of ${media.src.replace(/^raw\//, '')} could not be read. Rescan Media or import it again.`);
}

// The Out that keeps a shot's exact frame count from a new In. A length ending in half a frame could
// otherwise round the other way and move every later shot.
function outFrom(clip: Clip, start: number, fps: number): number {
  const out = start + (clip.out - clip.in);
  const frames = clipFrames(clip, fps);
  return [out, out + HAIR, out - HAIR].find(end => clipFrames({...clip, in: start, out: end}, fps) === frames) ?? out;
}

// The composition trims the picture to whole source frames but times masks from the exact In. This is the
// In that keeps the two in step on a given frame.
const frameIn = (frame: number, fps: number): number => frame === 0 ? 0 : frame / fps + HAIR;
const maskTime = (clip: Clip, frame: number, fps: number): number => clip.in + (frame / fps) * clipSpeed(clip);
const maskLead = (clip: Clip, fps: number): number => clip.in - Math.round(clip.in * fps) / fps;
const hasTimedMask = (clip: Clip): boolean => !!clip.blur?.some(box => box.from != null || box.to != null);

// The first of `count` frames that passes a test every later one passes too, or `count` when none does.
function firstFrame(count: number, passes: (frame: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (passes(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

// The first and last of a shot's frames a mask is on, or null when it never shows. Mask time only moves
// forward, so each end of the window is searched for on its own, by the same rule the composition uses.
export function maskedFrames(box: Box, clip: Clip, fps: number): [number, number] | null {
  const count = clipFrames(clip, fps);
  const opening: Box = {...box, to: undefined};
  const closing: Box = {...box, from: undefined};
  const first = firstFrame(count, frame => boxOn(opening, maskTime(clip, frame, fps)));
  const end = firstFrame(count, frame => !boxOn(closing, maskTime(clip, frame, fps)));
  return first < end ? [first, end - 1] : null;
}

// Widens a timed mask only as far as it must to be on from one moment through another. Half a HAIR
// absorbs float rounding, and keeps the next move from widening it again.
function coverMoments(box: Box, first: number, last: number): Box {
  const wide = {...box};
  if (box.from != null && box.from > first - HAIR / 2) wide.from = Math.max(0, first - HAIR);
  if (box.to != null && box.to < last + HAIR / 2) wide.to = last + HAIR;
  return wide;
}

// Another recording: timed masks move with In, so they stay on the same frames of the shot.
// One that would end before the recording starts can never show, so it is left out.
function moveMasks(clip: Clip, next: Clip, fps: number): Box[] {
  const boxes = clip.blur ?? [];
  const by = next.in - clip.in;
  if (!by) return boxes;
  return boxes.map(box => {
    const moved = {...box};
    if (box.from != null) moved.from = Math.max(0, box.from + by);
    if (box.to != null) moved.to = box.to + by;
    const on = maskedFrames(box, clip, fps);
    return on ? coverMoments(moved, maskTime(next, on[0], fps), maskTime(next, on[1], fps)) : moved;
  }).filter(box => box.to == null || box.to > 0);
}

// The same recording: timed masks keep their source seconds, so they stay on the footage they hide. One on
// the shot's first or last frame stretches to cover what the new range brings in there.
function keepMasks(clip: Clip, next: Clip, fps: number): Box[] {
  const shift = maskLead(next, fps) - maskLead(clip, fps);
  return (clip.blur ?? []).map(box => {
    const on = maskedFrames(box, clip, fps);
    if (!on) return box;
    const first = maskTime(clip, on[0], fps) + shift;
    const last = maskTime(clip, on[1], fps) + shift;
    return coverMoments(
      box,
      on[0] === 0 ? Math.min(first, next.in) : first,
      on[1] === clipFrames(clip, fps) - 1 ? Math.max(last, next.out) : last,
    );
  });
}

// The same shot from another In of its own recording.
function moveWithin(clip: Clip, start: number, fps: number): Clip {
  const next = {...clip, in: start, out: outFrom(clip, start, fps)};
  return clip.blur ? {...next, blur: keepMasks(clip, next, fps)} : next;
}

// The In for the frame a chosen In plays from, or for the one before when rounding up would run past the end.
// The shot must fit from the chosen In: frame 0 then always fits, so this never goes below it.
function wholeFrameIn(clip: Clip, start: number, media: MediaInfo, fps: number): number {
  const frame = Math.round(start * fps);
  const whole = frameIn(frame, fps);
  return fits(clip, whole, media) ? whole : frameIn(frame - 1, fps);
}

// Insert after the selected shot (or append). Replacing preserves the shot id,
// its clip-relative captions, speed, crop, privacy masks and audio settings.
export function insertSource({edit, media, afterId, range}: InsertOptions): InsertResult {
  checkDuration(media);
  const {start, end, replace} = range ?? {start: 0, end: Math.min(2.5, media.duration)};
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > media.duration + END_SLACK) {
    throw new InvalidSourceRange('Choose an In and Out point within this recording.');
  }
  const clips = [...edit.clips];
  const id = replace?.id ?? newId('c');
  if (replace) {
    const index = clips.findIndex(clip => clip.id === id);
    if (index === -1 || canon(clips[index]) !== canon(replace)) {
      throw new InvalidSourceRange('That shot changed while the preview was open. Select it again to replace it.');
    }
    // The shot keeps its own length, which may be a hair longer than the chosen range, so that must fit too.
    if (Math.abs((replace.out - replace.in) - (end - start)) > 0.00001 || !fits(replace, start, media)) {
      throw new InvalidSourceRange('Move the In point earlier to leave room for the selected shot.');
    }
    if (media.src !== replace.src) {
      const next: Clip = {...replace, src: media.src, in: start, out: outFrom(replace, start, edit.fps)};
      if (replace.blur) next.blur = moveMasks(replace, next, edit.fps);
      delete next.note;
      clips[index] = next;
    } else if (start !== replace.in) {
      clips[index] = moveWithin(replace, hasTimedMask(replace) ? wholeFrameIn(replace, start, media, edit.fps) : start, edit.fps);
    }
  } else {
    const index = clips.findIndex(clip => clip.id === afterId);
    clips.splice(index === -1 ? clips.length : index + 1, 0, {id, src: media.src, in: start, out: end});
  }
  const result = {...edit, clips};
  return {edit: result, id, frame: clipSpans(result).find(s => s.clip.id === id)!.from};
}

// Swap the recording under a shot, from the same In when it fits, else from the latest In that does.
// A recording too short for the shot is refused, never used to shorten it.
export function replaceSource(edit: EditDoc, id: string, media: MediaInfo): EditDoc {
  const clip = edit.clips.find(item => item.id === id);
  if (!clip) return edit;
  checkDuration(media);
  const span = clip.out - clip.in;
  if (span > media.duration + END_SLACK) {
    throw new InvalidSourceRange(`${media.src.replace(/^raw\//, '')} is ${media.duration.toFixed(2)} s, but this shot uses ${span.toFixed(2)} s. Trim the shot first or choose a longer recording.`);
  }
  const start = clip.out <= media.duration ? clip.in : Math.max(0, media.duration - span);
  return insertSource({edit, media, range: {start, end: start + span, replace: clip}}).edit;
}

// The In one frame earlier (-1) or later (1), or null when that range is not within a readable recording.
// The composition trims to whole frames, so this steps on them too: each step moves the picture by exactly one.
export function slippedIn(clip: Clip, media: MediaInfo, fps: number, by: 1 | -1): number | null {
  const frame = Math.round(clip.in * fps) + by;
  if (!readable(media) || !(clip.out > clip.in) || frame < 0) return null;
  const start = frameIn(frame, fps);
  return fits(clip, start, media) ? start : null;
}

// Slip: a frame earlier or later of the same recording in the same shot, with timed masks on their footage.
export function slipSource(edit: EditDoc, id: string, media: MediaInfo, by: 1 | -1): EditDoc {
  const clip = edit.clips.find(item => item.id === id);
  if (!clip || clip.src !== media.src) return edit;
  const start = slippedIn(clip, media, edit.fps, by);
  if (start === null) return edit;
  const next = moveWithin(clip, start, edit.fps);
  return {...edit, clips: edit.clips.map(item => item === clip ? next : item)};
}
