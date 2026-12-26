import {blurredFrames, firstFrame, shownSeconds} from '../shared/blur.ts';
import {updateClip} from '../shared/captionTiming.ts';
import {styleNewClip} from '../shared/desktopStyle.ts';
import {clipSpans} from '../shared/texts.ts';
import {clipFrames, type Box, type Clip, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {canon, newId} from './util.ts';

export type SourceRange = {start: number; end: number; replace?: Clip};
type InsertOptions = {edit: EditDoc; media: MediaInfo; afterId?: string; range?: SourceRange};
type InsertResult = {edit: EditDoc; id: string; frame: number};

const END_SLACK = 0.00001; // how far past a recording's measured length a range may end
const HAIR = 0.000001; // seconds: more than float rounding moves an Out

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

type Times = Pick<Box, 'from' | 'to'>;
// null for ones written by hand that can't be read.
const readTimes = (saved: unknown): Times | null => {
  if (!saved || typeof saved !== 'object') return null;
  const {from, to} = saved as Times;
  return [from, to].every(time => time == null || Number.isFinite(time)) ? {from, to} : null;
};
const timesOf = ({from, to}: Times): Times => ({...(from != null ? {from: Number(from)} : {}), ...(to != null ? {to: Number(to)} : {})});

// Times on a recording, stretched when the mask is on the shot's first or last frame, to cover what the new range
// shows there.
function reach(clip: Clip, next: Clip, fps: number, box: Box, {from, to}: Times): Times {
  const on = blurredFrames(clip, fps, box);
  const [start, end] = shownSeconds(next, fps);
  return timesOf({
    from: from != null && on?.[0] === 0 ? Math.min(from, start) : from,
    to: to != null && on?.[1] === clipFrames(clip, fps) - 1 ? Math.max(to, end) : to,
  });
}

// Another recording. Timed masks move with the picture, so they stay on the same frames of the shot. But one that was
// on that recording before goes back to the footage it hid there. One that ends before the recording starts stays in
// the list, off, for that way back.
function swapMasks(clip: Clip, next: Clip, fps: number): Box[] {
  const by = (firstFrame(next, fps) - firstFrame(clip, fps)) / fps;
  return (clip.blur ?? []).map(box => {
    const {from, to, was, ...area} = box;
    const swapped: Box = {...area, was: {...(typeof was === 'object' ? was : {}), [clip.src]: timesOf(box)}};
    if (from == null && to == null) return swapped; // the whole shot, on any recording
    const before = readTimes(was?.[next.src]);
    if (before) return {...swapped, ...reach(clip, next, fps, box, before)};
    const moved = timesOf({from: from != null ? Number(from) + by : from, to: to != null ? Number(to) + by : to});
    if (moved.from != null && !(moved.to != null && moved.to <= 0)) moved.from = Math.max(0, moved.from);
    return {...swapped, ...moved};
  });
}

// The same recording: timed masks keep their source seconds, so they stay on the footage they hide.
function keepMasks(clip: Clip, next: Clip, fps: number): Box[] {
  return (clip.blur ?? []).map(box => {
    const {from, to} = reach(clip, next, fps, box, box);
    return from === box.from && to === box.to ? box : {...box, ...timesOf({from, to})};
  });
}

// The same shot from another In of its own recording.
function moveWithin(clip: Clip, start: number, fps: number): Clip {
  const next = {...clip, in: start, out: outFrom(clip, start, fps)};
  return clip.blur ? {...next, blur: keepMasks(clip, next, fps)} : next;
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
      if (replace.blur) next.blur = swapMasks(replace, next, edit.fps);
      delete next.note;
      clips[index] = next;
    } else if (start !== replace.in) {
      clips[index] = moveWithin(replace, start, edit.fps);
    }
  } else {
    const index = clips.findIndex(clip => clip.id === afterId);
    const clip = styleNewClip({id, src: media.src, in: start, out: end}, edit.preset);
    clips.splice(index === -1 ? clips.length : index + 1, 0, clip);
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

// One edge of a shot dragged to `seconds` of its recording, which stays inside the recording and 0.1 s from the other.
export function trimEdge(edit: EditDoc, id: string, edge: 'in' | 'out', seconds: number, duration = Infinity): EditDoc {
  return updateClip(edit, id, clip => {
    const to = edge === 'in' ? Math.max(0, Math.min(clip.out - 0.1, seconds)) : Math.min(duration, Math.max(clip.in + 0.1, seconds));
    return {...clip, [edge]: Math.round(to * 1000) / 1000};
  });
}

// The In some frames earlier (below 0) or later, or null when that range is not within a readable recording.
// The composition trims to whole frames, so this steps on them too: a step moves the picture by exactly one.
export function slippedIn(clip: Clip, media: MediaInfo, fps: number, by: number): number | null {
  const frame = Math.round(clip.in * fps) + by;
  if (!readable(media) || !(clip.out > clip.in) || frame < 0) return null;
  const start = frame / fps;
  return fits(clip, start, media) ? start : null;
}

// Slip: frames earlier or later of the same recording in the same shot, with timed masks on their footage.
export function slipSource(edit: EditDoc, id: string, media: MediaInfo, by: number): EditDoc {
  const clip = edit.clips.find(item => item.id === id);
  if (!clip || clip.src !== media.src) return edit;
  const start = slippedIn(clip, media, edit.fps, by);
  if (start === null) return edit;
  const next = moveWithin(clip, start, edit.fps);
  return {...edit, clips: edit.clips.map(item => item === clip ? next : item)};
}
