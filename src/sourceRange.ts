import type {SourceRange} from './mediaEdit.ts';

export type RangeEdge = 'in' | 'out';

export const MIN_RANGE = 0.04; // seconds
const SEEK_SLACK = 0.05; // a browser may land a seek slightly before the time it was given

// Moves one edge. It stays inside the recording and MIN_RANGE away from the other edge, which never moves.
// A recording shorter than MIN_RANGE keeps its full length.
export function moveEdge({start, end}: SourceRange, edge: RangeEdge, seconds: number, duration: number): SourceRange {
  if (edge === 'in') return {start: Math.max(0, Math.min(seconds, end - MIN_RANGE)), end};
  return {start, end: Math.min(duration, Math.max(seconds, start + MIN_RANGE))};
}

// A typed time, or null when it isn't a complete number.
export function parseSeconds(text: string): number | null {
  if (!text.trim()) return null;
  const seconds = Number(text);
  return Number.isFinite(seconds) ? seconds : null;
}

// Whether a seek leaves Play selection running.
export function insideRange({start, end}: SourceRange, seconds: number): boolean {
  return seconds >= start - SEEK_SLACK && seconds < end;
}
