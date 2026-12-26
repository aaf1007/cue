// Where the clips sit in the finished video, in frames: what texts, sounds and the timeline measure from.
import {clipFrames, type Clip} from './types.ts';

export type ClipSpan = {clip: Clip; index: number; from: number; len: number}; // frames
export type Span = {from: number; len: number}; // frames
type Cut = {clips: Clip[]; fps: number};

export function clipSpans(edit: Cut): ClipSpan[] {
  let from = 0;
  return edit.clips.map((clip, index) => {
    const len = clipFrames(clip, edit.fps);
    const s = {clip, index, from, len};
    from += len;
    return s;
  });
}

export const spanMap = (edit: Cut) => new Map(clipSpans(edit).map((s) => [s.clip.id, s]));

// The sum of the clips, 0 when there are none (the end card then has nowhere to go).
export const clipsTotal = (edit: Cut) => edit.clips.reduce((n, c) => n + clipFrames(c, edit.fps), 0);

// The clip under a frame, and how far into it (null past the end).
export function clipAtFrame(edit: Cut, frame: number): ClipSpan & {offset: number} | null {
  for (const s of clipSpans(edit)) if (frame >= s.from && frame < s.from + s.len) return {...s, offset: frame - s.from};
  return null;
}

// The shortest decimal number of seconds that rounds back to the same frame count.
export function secondsFor(frames: number, fps: number): number {
  for (let d = 0; d <= 6; d++) {
    const x = Number((frames / fps).toFixed(d));
    if (Math.round(x * fps) === frames) return x;
  }
  return frames / fps;
}
