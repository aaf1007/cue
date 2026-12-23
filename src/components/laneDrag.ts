// What the timeline's rows of texts and of sounds share: what each gets, and the drag of a block. Its body moves it in time,
// an edge trims it, and a press that doesn't move is a click.
import React, {useRef} from 'react';
import type {EditDoc} from '../../shared/types.ts';
import {releaseFocus} from '../util.ts';
import type {Sel, Update} from './EditView.tsx';
import {snapReach, snapTo} from './textSnap.ts';

export type LaneProps = {
  edit: EditDoc;
  pps: number; // pixels per second, shared with the clip track
  pad: number; // px before frame 0
  selection: Sel;
  frame: number;
  onSelect: (s: Sel) => void;
  update: Update;
  endGroup: () => void;
  onGesture: (active: boolean) => void;
  snap: boolean; // drags snap to cuts, the playhead and the other blocks (not while ⌥ is held)
  onGuide: (frame: number | null) => void; // the frame a drag is snapped to, null when it isn't
  flash: ReadonlySet<string>;
};

export const LANE_TOP = 4; // px above the first row (its name is in the timeline's left column, styles.css)
export const LANE_STEP = 38; // px from one row to the next

// A group's rows by name, counted when there are several.
export const rowNames = (name: string, count: number): string[] => Array.from({length: count}, (_, i) => (count > 1 ? `${name} ${i + 1}` : name));

type Drag = {
  id: string;
  mode: 'move' | 'start' | 'end';
  from: number; // the block's frames as the drag begins
  end: number;
  min: number; // how far what follows the pointer may go: the dragged edge, or a move's start
  max: number;
  fixed?: boolean; // it can only be clicked
  targets?: () => number[]; // the frames that pull it, besides the playhead
  change: (edit: EditDoc, from: number, len: number) => EditDoc;
  onStart: () => void;
  onClick: () => void;
};

// `hold` pins the rows while a block is dragged, so nothing jumps under the pointer.
export function useLaneDrag({edit: {fps}, pps, frame, snap, update, endGroup, onGesture, onGuide}: LaneProps, hold: (held: boolean) => void): (drag: Drag) => (e: React.PointerEvent) => void {
  const playhead = useRef(frame); // where it is now, for a drag under way while the video plays
  playhead.current = frame;
  return ({id, mode, from: from0, end: end0, min, max, fixed, targets, change, onStart, onClick}) => (e) => {
    if (e.button !== 0 || e.ctrlKey) return; // not ctrl-click, the Mac's right click
    e.stopPropagation();
    e.preventDefault();
    releaseFocus();
    const x0 = e.clientX;
    const group = `lane:${id}:${mode}:${Date.now()}`;
    const at0 = mode === 'end' ? end0 : from0;
    const clamp = (f: number): number => Math.max(min, Math.min(max, f));
    const edges = mode === 'move' ? [0, end0 - from0] : [0];
    // The playhead comes last, brought up to date each frame.
    const pulls = snap && targets ? [...targets(), frame] : null;
    let dragging = false;
    let lastX = x0;
    let bypass = false; // ⌥ held as the pointer last moved
    let raf = 0;
    const apply = () => {
      raf = 0;
      const shift = ((lastX - x0) / pps) * fps;
      if (pulls) pulls[pulls.length - 1] = playhead.current;
      const snapped = pulls && !bypass ? snapTo(clamp(at0 + shift), {edges, targets: pulls, reach: snapReach(pps, fps), min, max}) : null;
      const at = snapped?.at ?? clamp(at0 + Math.round(shift));
      const from = mode === 'end' ? from0 : at;
      const len = mode === 'end' ? at - from0 : mode === 'start' ? end0 - at : end0 - from0;
      onGuide(snapped?.guide ?? null);
      update((ed) => change(ed, from, len), {group});
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      bypass = ev.altKey;
      if (!dragging) {
        if (Math.abs(lastX - x0) < 3 || fixed) return; // a click, not a drag
        dragging = true;
        onGesture(true);
        hold(true);
        onStart();
      }
      if (!raf) raf = requestAnimationFrame(apply); // one update per animation frame
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!dragging) return onClick();
      // Only a move not drawn yet: the block stays where it was last seen, even if the playhead has moved on.
      if (raf) {
        cancelAnimationFrame(raf);
        apply();
      }
      onGuide(null);
      endGroup();
      hold(false);
      onGesture(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
}
