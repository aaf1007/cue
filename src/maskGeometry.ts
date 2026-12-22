// Blur boxes on the canvas: which are on at the playhead, where a press can grab them, and what a drag does
// to one. Boxes are fractions of the frame, as in edit.json; areas are composition px.
import {canon} from '../shared/comparison.ts';
import {clipAtFrame} from '../shared/texts.ts';
import {boxOn, clipSpeed, type Box, type EditDoc} from '../shared/types.ts';
import type {Box as Area} from './components/canvasUI.ts';

export type MaskCorner = 'nw' | 'ne' | 'sw' | 'se';
export type MaskHandle = 'move' | MaskCorner;
export type ActiveMask = {index: number; box: Box}; // index: its place in clip.blur

const MIN_SIZE = 0.01; // of the frame: a corner drag stops here, so a box never disappears
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

// The clip's boxes that are on at this frame, by the composition's own clock (Vlog.tsx), or none when the
// playhead is elsewhere. Large to small: drawn in this order, a small box stays reachable inside a big one.
export function masksAt(edit: EditDoc, clipId: string, frame: number): ActiveMask[] {
  const at = clipAtFrame(edit, frame);
  if (!at || at.clip.id !== clipId) return [];
  const seconds = at.clip.in + (at.offset / edit.fps) * clipSpeed(at.clip);
  return (at.clip.blur ?? [])
    .map((box, index) => ({index, box}))
    .filter(({box}) => boxOn(box, seconds) && [box.x, box.y, box.w, box.h].every((v) => Number.isFinite(v)))
    .sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
}

// Along one axis, inside the frame. A box already past an edge (typed in the panel) doesn't jump back in, but
// goes no further out. An axis that didn't move keeps its exact number.
function moveAxis(start: number, size: number, by: number): number {
  if (!by) return start;
  const low = Math.min(0, 1 - size, start);
  const high = Math.max(0, 1 - size, start);
  return round4(Math.max(low, Math.min(high, start + by)));
}

// Along one axis, by its low (left or top) or its high edge. The other edge stays where it is.
function resizeAxis(start: number, size: number, by: number, lowEdge: boolean): [start: number, size: number] {
  if (!by) return [start, size];
  if (!lowEdge) return [start, round4(Math.max(MIN_SIZE, Math.min(Math.max(1 - start, size), size + by)))];
  const end = start + size;
  const moved = round4(Math.min(end - MIN_SIZE, Math.max(Math.min(0, start), start + by)));
  return [moved, round4(end - moved)];
}

// A box dragged by dx, dy (fractions of the frame) from where the drag began. Its other fields (from, to) stay.
export function dragMask(box: Box, handle: MaskHandle, dx: number, dy: number): Box {
  if (handle === 'move') return {...box, x: moveAxis(box.x, box.w, dx), y: moveAxis(box.y, box.h, dy)};
  const [x, w] = resizeAxis(box.x, box.w, dx, handle.endsWith('w'));
  const [y, h] = resizeAxis(box.y, box.h, dy, handle.startsWith('n'));
  return {...box, x, y, w, h};
}

// Puts `to` in place of `from`. Returns `edit` itself when the box there is no longer `from` (removed, undone
// or typed over during the drag), so a drag never lands on another box.
export function replaceMask(edit: EditDoc, clipId: string, index: number, from: Box, to: Box): EditDoc {
  const blur = edit.clips.find((c) => c.id === clipId)?.blur ?? [];
  if (!blur[index] || canon(blur[index]) !== canon(from)) return edit;
  return {...edit, clips: edit.clips.map((c) => (c.id === clipId ? {...c, blur: blur.map((b, i) => (i === index ? to : b))} : c))};
}

// Where a box is in a width x height frame, grown around its centre to at least `min` a side.
export function maskArea(box: Box, width: number, height: number, min = 0): Area {
  const w = Math.max(min, box.w * width);
  const h = Math.max(min, box.h * height);
  return {x: (box.x + box.w / 2) * width - w / 2, y: (box.y + box.h / 2) * height - h / 2, width: w, height: h};
}

const overlap = (a: Area, b: Area): Area => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y};
};
const hasSize = (a: Area): boolean => a.width > 0 && a.height > 0;

// What's left of an area around a hole in it: above, below, left and right.
function around(area: Area, hole: Area): Area[] {
  const cut = overlap(area, hole);
  if (!hasSize(cut)) return [area];
  const right = cut.x + cut.width;
  const bottom = cut.y + cut.height;
  return [
    {...area, height: cut.y - area.y},
    {...area, y: bottom, height: area.y + area.height - bottom},
    {...cut, x: area.x, width: cut.x - area.x},
    {...cut, x: right, width: area.x + area.width - right},
  ].filter(hasSize);
}

// Where a press moves a box: all of its area but the texts over it, which keep their own clicks. The outer
// `rim` always counts, so a box wholly under a text can still be moved.
export function grabAreas(area: Area, texts: Area[], rim: number): Area[] {
  const inner: Area = {x: area.x + rim, y: area.y + rim, width: area.width - 2 * rim, height: area.height - 2 * rim};
  return texts
    .map((text) => overlap(text, inner))
    .filter(hasSize)
    .reduce<Area[]>((free, hole) => free.flatMap((part) => around(part, hole)), [area]);
}
