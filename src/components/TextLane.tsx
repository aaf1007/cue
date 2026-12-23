import React, {useMemo, useRef, useState} from 'react';
import {settledFrame} from '../../shared/motion.ts';
import {clipSpans, laneRows, laneSpan, retimeText} from '../../shared/texts.ts';
import {totalFrames, type EditDoc, type TextItem} from '../../shared/types.ts';
import {plainName, releaseFocus} from '../util.ts';
import type {Sel, Update} from './EditView.tsx';
import {snapReach, snapTargets, snapTo} from './textSnap.ts';

type Item = {id: string; t: TextItem} & ReturnType<typeof laneSpan>;
export type TextRows = {
  items: Item[]; // the texts a block is drawn for
  row: Map<string, number>; // which row each is on
  names: string[]; // the rows, top to bottom
  hold: (held: boolean) => void; // pin the rows while a block is dragged, so nothing jumps under the pointer
};

// The rows of texts: captions, and under them every other text, each packed into as few rows as it takes.
export function useTextRows(edit: EditDoc): TextRows {
  const [pinned, setPinned] = useState<Map<string, number> | null>(null);
  return useMemo(() => {
    const spans = new Map(clipSpans(edit).map((s) => [s.clip.id, s]));
    const items = edit.texts.map((t) => ({id: t.id, t, ...laneSpan(edit, t, spans)}))
      .filter(({len}) => edit.clips.length || len > 0); // an empty video's end card has nothing to sit on yet
    const pack = (list: Item[]) => {
      const packed = laneRows(list, pinned ?? undefined);
      return {packed, count: Math.max(0, ...[...packed.values()].map((r) => r + 1))};
    };
    const captions = pack(items.filter(({t}) => t.kind === 'caption'));
    const words = pack(items.filter(({t}) => t.kind !== 'caption'));
    const own = new Map([...captions.packed, ...words.packed]); // each row counted in its own group
    const named = (name: string, count: number) => Array.from({length: count}, (_, i) => (count > 1 ? `${name} ${i + 1}` : name));
    return {
      items,
      row: new Map(items.map(({id, t}) => [id, own.get(id)! + (t.kind === 'caption' ? 0 : captions.count)])),
      names: [...named('Captions', captions.count), ...named('Text', words.count)],
      hold: (held: boolean) => setPinned(held ? own : null),
    };
  }, [edit, pinned]);
}

type Props = {
  edit: EditDoc;
  rows: TextRows;
  selectedRow?: number;
  pps: number; // pixels per second, shared with the clip track
  pad: number; // px before frame 0
  selection: Sel;
  frame: number;
  onSelect: (s: Sel) => void;
  onSeek: (frame: number) => void;
  update: Update;
  endGroup: () => void;
  onType: (id: string) => void;
  onGesture: (active: boolean) => void;
  snap: boolean; // drags snap to cuts, the playhead and other texts (not while ⌥ is held)
  onGuide: (frame: number | null) => void; // the frame a drag is snapped to, null when it isn't
  flash: ReadonlySet<string>;
};

const TOP = 4; // px above the first row (its name is in the timeline's left column, styles.css)
const STEP = 38; // px from one row to the next

type Mode = 'move' | 'start' | 'end';

// Every text as a block on the clips' time scale. Drag the body to move a text in time (it re-anchors
// to the clip under its new start), an edge to change its start or length.
export const TextLane: React.FC<Props> = ({edit, rows, selectedRow, pps, pad, selection, frame, onSelect, onSeek, update, endGroup, onType, onGesture, snap, onGuide, flash}) => {
  const fps = edit.fps;
  const total = totalFrames(edit);
  const playhead = useRef(frame); // where it is now, for a drag under way while the video plays
  playhead.current = frame;
  const px = (f: number) => pad + (f / fps) * pps;

  const startDrag = (t: TextItem, from0: number, len0: number, mode: Mode) => (e: React.PointerEvent) => {
    if (e.button !== 0 || e.ctrlKey) return; // not ctrl-click, the Mac's right click
    e.stopPropagation();
    e.preventDefault();
    releaseFocus();
    const x0 = e.clientX;
    const end0 = from0 + Math.max(1, len0);
    const group = `lane:${t.id}:${mode}:${Date.now()}`;
    const canMove = mode !== 'move' || t.kind !== 'end'; // the end card stays at the end
    // The frame that follows the pointer (the dragged edge, or a move's start) and how far it may go.
    const at0 = mode === 'end' ? end0 : from0;
    const min = mode === 'end' ? from0 + 1 : 0;
    const max = mode === 'move' ? total - 1 : mode === 'start' ? end0 - 1 : Math.max(total, end0); // an end: not past the video's end (unless it already was)
    const clamp = (f: number): number => Math.max(min, Math.min(max, f));
    const edges = mode === 'move' ? [0, end0 - from0] : [0];
    // (An end card with no length yet lands a frame off its dragged edge: a guide there would be wrong.)
    // The playhead comes last, brought up to date each frame.
    const targets = snap && (t.kind !== 'end' || len0 > 0) ? [...snapTargets(edit, t.id), frame] : null;
    let dragging = false;
    let lastX = x0;
    let bypass = false; // ⌥ held as the pointer last moved
    let raf = 0;
    const apply = () => {
      raf = 0;
      const shift = ((lastX - x0) / pps) * fps;
      if (targets) targets[targets.length - 1] = playhead.current;
      const snapped = targets && !bypass ? snapTo(clamp(at0 + shift), {edges, targets, reach: snapReach(pps, fps), min, max}) : null;
      const at = snapped?.at ?? clamp(at0 + Math.round(shift));
      const from = mode === 'end' ? from0 : at;
      const len = mode === 'end' ? at - from0 : mode === 'start' ? end0 - at : end0 - from0;
      onGuide(snapped?.guide ?? null);
      update((ed) => retimeText(ed, t.id, from, len), {group});
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      bypass = ev.altKey;
      if (!dragging) {
        if (Math.abs(lastX - x0) < 3 || !canMove) return; // a click, not a drag
        dragging = true;
        onGesture(true);
        rows.hold(true);
        onSelect({kind: 'text', id: t.id});
      }
      if (!raf) raf = requestAnimationFrame(apply); // one update per animation frame
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragging) {
        // Only a move not drawn yet: the text stays where it was last seen, even if the playhead has moved on.
        if (raf) {
          cancelAnimationFrame(raf);
          apply();
        }
        onGuide(null);
        endGroup();
        rows.hold(false);
        onGesture(false);
        return;
      }
      onSelect({kind: 'text', id: t.id});
      // Into the text's window, past its way in, so the canvas shows it settled.
      if (len0 > 0 && (frame < from0 || frame >= from0 + len0)) onSeek(from0 + settledFrame(t, len0, fps));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <div className="lane" style={{height: rows.names.length ? TOP + rows.names.length * STEP : TOP}}>
      {rows.names.map((name, r) => <div key={name} className={`lane-band ${r === selectedRow ? 'on' : ''}`} style={{top: TOP + r * STEP}} />)}
      {rows.items.map(({id, t, from, len, missing, clipEnd}) => {
        const w = Math.max(6, (Math.max(0, len) / fps) * pps);
        const over = clipEnd != null && len > 0 ? from + len - Math.max(from, clipEnd) : 0;
        const sel = selection?.kind === 'text' && selection.id === id;
        const idle = !edit.clips.length; // an empty video: its title and end card wait for clips (dimmed)
        const cls = ['lane-block', `k-${t.kind}`, sel ? 'sel' : '', t.hidden || len <= 0 ? 'ghost' : '', missing ? 'missing' : '', idle ? 'idle' : '', flash.has(id) ? 'flash' : '', w < 32 ? 'narrow' : ''].filter(Boolean).join(' ');
        const why = missing ? `stuck to clip ${t.clip}, which doesn't exist` : t.hidden ? 'hidden' : len <= 0 ? 'never on screen' : idle ? `waits for clips: the video is empty (${(len / fps).toFixed(1)}s once it has some)` : `${(from / fps).toFixed(2)}–${((from + len) / fps).toFixed(2)}s`;
        return (
          <div
            key={id}
            className={cls}
            data-lane-id={id}
            style={{left: px(from), width: w, top: TOP + (rows.row.get(id) ?? 0) * STEP}}
            title={`${t.kind[0].toUpperCase() + t.kind.slice(1)}: ${plainName(t)}\n${why}${over > 0 ? `\nruns ${(over / fps).toFixed(2)}s past its clip` : ''}${t.clip || t.kind === 'end' ? '' : '\nnot tied to a clip'}`}
            onPointerDown={startDrag(t, from, len, 'move')}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onType(id);
            }}
          >
            <span className="lane-text">{plainName(t)}</span>
            {over > 0 ? <div className="lane-tail" style={{width: (over / fps) * pps}} /> : null}
            <div className="lane-edge l" onPointerDown={startDrag(t, from, len, 'start')} />
            {t.kind !== 'end' ? <div className="lane-edge r" onPointerDown={startDrag(t, from, len, 'end')} /> : null}
          </div>
        );
      })}
    </div>
  );
};
