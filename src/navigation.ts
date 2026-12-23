// Where the playhead can jump to: the cut's edits, and a time typed in the transport. All in whole frames of
// the finished video; nothing here changes the edit.
import {clipSpans} from '../shared/texts.ts';
import {totalFrames, type EditDoc} from '../shared/types.ts';

// At a fractional rate (29.97) most seconds begin between two frames: a second's first frame is the next whole
// one. SLACK absorbs the rounding of second * fps.
const SLACK = 1e-6;
const secondStart = (second: number, fps: number): number => Math.ceil(second * fps - SLACK);

const two = (n: number): string => String(n).padStart(2, '0');

// hours:minutes:seconds:frames, always four groups, so 30 s never reads as 30 minutes.
export const timecode = (frame: number, fps: number): string[] => {
  const f = Math.max(0, Math.floor(frame));
  const s = Math.floor((f + SLACK) / fps);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, f - secondStart(s, fps)].map(two);
};

// The frame a typed time means, kept inside the video: HH:MM:SS:FF, MM:SS or decimal seconds. Null for anything
// else (three groups could be read two ways, so they are refused too).
export function parseTimecode(value: string, fps: number, total: number): number | null {
  const text = value.trim();
  const inside = (frame: number): number => Math.max(0, Math.min(total - 1, frame));
  if (/^(\d+\.?\d*|\.\d+)$/.test(text)) {
    const seconds = Number(text);
    // The nearest frame, but never one that still shows the second before.
    return inside(Math.max(secondStart(Math.floor(seconds), fps), Math.round(seconds * fps)));
  }
  if (!/^\d+:\d{1,2}(:\d{1,2}:\d{1,3})?$/.test(text)) return null;
  const groups = text.split(':').map(Number);
  const full = groups.length === 4;
  const [hours, minutes, seconds, frames] = full ? groups : [0, ...groups, 0];
  if (seconds > 59 || frames >= fps || (full && minutes > 59)) return null;
  const second = (hours * 60 + minutes) * 60 + seconds;
  const frame = secondStart(second, fps) + frames;
  const nextSecond = secondStart(second + 1, fps);
  // A fractional rate leaves some seconds a frame short: that frame is refused, not read as the next second.
  // Numbers too large to compare exactly are only ever past the end.
  if (frame >= nextSecond && Number.isSafeInteger(nextSecond)) return null;
  return inside(frame);
}

// The nearest clip start before or after a frame, or the first or last frame when there is none.
export function adjacentEdit(edit: Pick<EditDoc, 'clips' | 'fps'>, frame: number, direction: -1 | 1): number {
  const spans = clipSpans(edit);
  if (direction < 0) return spans.findLast((span) => span.from < frame)?.from ?? 0;
  return spans.find((span) => span.from > frame)?.from ?? totalFrames(edit) - 1;
}
