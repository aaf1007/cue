import React, {useMemo, useState} from 'react';
import {clipSpans, laneRows, laneSpan, retimeText, textName} from '../../shared/texts.ts';
import {totalFrames, type EditDoc, type TextItem} from '../../shared/types.ts';
import {releaseFocus} from '../util.ts';
import type {Sel, Update} from './EditView.tsx';

type Props = {
  edit: EditDoc;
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
  flash: ReadonlySet<string>;
};

export const LANE_HEAD = 7; // px above the first row of blocks (the track's name is in the timeline's left column)
export const LANE_ROW = 27; // px per row of blocks

const Link: React.FC = () => (
  <svg className="lane-link" width="11" height="11" viewBox="0 0 12 12" aria-label="stuck to its clip">
    <path d="M5 7 7 5M4.2 5.6 3 6.8a1.8 1.8 0 0 0 2.5 2.5L6.7 8.1M7.8 6.4 9 5.2A1.8 1.8 0 0 0 6.5 2.7L5.3 3.9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

type Mode = 'move' | 'start' | 'end';

// Every text as a block on the clips' time scale, in packed rows. Drag the body to move a text in
// time (it re-anchors to the clip under its new start), an edge to change its start or length.
export const TextLane: React.FC<Props> = ({edit, pps, pad, selection, frame, onSelect, onSeek, update, endGroup, onType, onGesture, flash}) => {
  const fps = edit.fps;
  const total = totalFrames(edit);
  const items = useMemo(() => {
    const spans = new Map(clipSpans(edit).map((s) => [s.clip.id, s]));
    return edit.texts.map((t) => ({id: t.id, t, ...laneSpan(edit, t, spans)}));
  }, [edit]);
  // Rows are pinned while a block is dragged, so nothing jumps under the pointer.
  const [pinned, setPinned] = useState<Map<string, number> | null>(null);
  const rows = useMemo(() => laneRows(items, pinned ?? undefined), [items, pinned]);
  const nRows = Math.max(1, ...[...rows.values()].map((r) => r + 1));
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
    let dragging = false;
    let lastX = x0;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const df = Math.round(((lastX - x0) / pps) * fps);
      let from = from0;
      let len = Math.max(1, len0);
      if (mode === 'move') from = Math.max(0, Math.min(total - 1, from0 + df));
      else if (mode === 'start') {
        from = Math.max(0, Math.min(end0 - 1, from0 + df));
        len = end0 - from;
      } else len = Math.max(1, Math.min(Math.max(total - from0, end0 - from0), end0 - from0 + df)); // not past the video's end (unless it already was)
      update((ed) => retimeText(ed, t.id, from, len), {group});
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      if (!dragging) {
        if (Math.abs(lastX - x0) < 3 || !canMove) return; // a click, not a drag
        dragging = true;
        onGesture(true);
        setPinned(new Map(rows));
        onSelect({kind: 'text', id: t.id});
      }
      if (!raf) raf = requestAnimationFrame(apply); // one update per animation frame
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragging) {
        if (raf) cancelAnimationFrame(raf);
        apply();
        endGroup();
        setPinned(null);
        onGesture(false);
        return;
      }
      onSelect({kind: 'text', id: t.id});
      // Into the text's window, past its pop (8 frames), so the canvas shows it settled.
      if (len0 > 0 && (frame < from0 || frame >= from0 + len0)) onSeek(from0 + Math.min(8, len0 - 1));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <div className="lane" style={{height: LANE_HEAD + nRows * LANE_ROW + 6}}>
      {items.map(({id, t, from, len, missing, clipEnd}) => {
        if (!edit.clips.length && len <= 0) return null; // nothing to sit on yet: no 6 px ghost squares
        const w = Math.max(6, (Math.max(0, len) / fps) * pps);
        const over = clipEnd != null && len > 0 ? from + len - Math.max(from, clipEnd) : 0;
        const sel = selection?.kind === 'text' && selection.id === id;
        const idle = !edit.clips.length; // an empty video: its title and end card wait for clips (dimmed)
        const cls = ['lane-block', `k-${t.kind}`, sel ? 'sel' : '', t.hidden || len <= 0 ? 'ghost' : '', missing ? 'missing' : '', idle ? 'idle' : '', flash.has(id) ? 'flash' : '', w < 56 ? 'no-link' : '', w < 40 ? 'narrow' : ''].filter(Boolean).join(' ');
        const why = missing ? `stuck to clip ${t.clip}, which doesn't exist` : t.hidden ? 'hidden' : len <= 0 ? 'never on screen' : idle ? `waits for clips: the video is empty (${(len / fps).toFixed(1)}s once it has some)` : `${(from / fps).toFixed(2)}–${((from + len) / fps).toFixed(2)}s`;
        return (
          <div
            key={id}
            className={cls}
            data-lane-id={id}
            style={{left: px(from), width: w, top: LANE_HEAD + (rows.get(id) ?? 0) * LANE_ROW}}
            title={`${t.kind} ${id}: ${textName(t)}\n${why}${over > 0 ? `\nruns ${(over / fps).toFixed(2)}s past its clip` : ''}`}
            onPointerDown={startDrag(t, from, len, 'move')}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onType(id);
            }}
          >
            {t.clip && !missing ? <Link /> : null}
            <span className="lane-text">{textName(t)}</span>
            {over > 0 ? <div className="lane-tail" style={{width: (over / fps) * pps}} /> : null}
            <div className="lane-edge l" onPointerDown={startDrag(t, from, len, 'start')} />
            {t.kind !== 'end' ? <div className="lane-edge r" onPointerDown={startDrag(t, from, len, 'end')} /> : null}
          </div>
        );
      })}
    </div>
  );
};
