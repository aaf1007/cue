// Magnetic snapping for drags on the rows of texts and sounds: which frames pull, and where a dragged edge lands. Off
// until asked for, kept per browser (never in the edit).
import {playedSounds} from '../../shared/sounds.ts';
import {clipSpans, textWindow} from '../../shared/texts.ts';
import {clipFrames, type EditDoc} from '../../shared/types.ts';

const KEY = 'studio.textSnap';
const SNAP_PX = 6; // screen px: how near an edge must come, at any zoom

export const loadTextSnap = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};
export const saveTextSnap = (on: boolean): void => {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {}
};

// SNAP_PX in frames, at `pps` pixels per second.
export const snapReach = (pps: number, fps: number): number => (SNAP_PX / pps) * fps;

// The frames that pull the text or sound `id`: every cut (the video's start and end too) and where each other text that
// shows and sound that plays starts and ends. A hidden text, a muted sound, or one on a missing clip has no place in the
// video to line up with.
export function snapTargets(edit: EditDoc, id: string): number[] {
  const clips = clipSpans(edit);
  const spans = new Map(clips.map((s) => [s.clip.id, s]));
  const texts = edit.texts.filter((t) => t.id !== id).map((t) => textWindow(edit, t, spans)).filter((w) => w !== null);
  const sounds = playedSounds(edit).filter(({sound}) => sound.id !== id).map(({from, part}) => ({from, len: clipFrames(part, edit.fps)}));
  return [...new Set([...clips, ...texts, ...sounds].flatMap(({from, len}) => [from, from + len]))];
}

export type SnapRules = {
  edges: readonly number[]; // the edges that may snap, in frames after the dragged point
  targets: readonly number[];
  reach: number; // frames
  min: number; // where the dragged point may go, both ends included
  max: number;
};
export type Snap = {at: number; guide: number}; // where the dragged point lands, and the target its edge is on

// The nearest target an edge can reach from `at` (a fraction of a frame counts, so the pull is the same at any
// zoom). On a tie the earlier edge wins, then the earlier target. It runs on every frame of a drag: one pass,
// no lists.
export function snapTo(at: number, {edges, targets, reach, min, max}: SnapRules): Snap | null {
  let bestGap = Infinity;
  let bestEdge = 0;
  let bestGuide = 0;
  for (const edge of edges) {
    for (const guide of targets) {
      const landing = guide - edge;
      const gap = Math.abs(landing - at);
      const fits = gap <= reach && landing >= min && landing <= max; // never for a frame that isn't a number
      if (!fits || (gap - bestGap || edge - bestEdge || guide - bestGuide) >= 0) continue;
      bestGap = gap;
      bestEdge = edge;
      bestGuide = guide;
    }
  }
  return bestGap < Infinity ? {at: bestGuide - bestEdge, guide: bestGuide} : null;
}
