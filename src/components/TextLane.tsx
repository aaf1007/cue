import React, {useMemo, useState} from 'react';
import {isLaid} from '../../shared/cards.ts';
import {settledFrame} from '../../shared/motion.ts';
import {clipSpans, laneRows, laneSpan, retimeText} from '../../shared/texts.ts';
import {hasContent, totalFrames, type EditDoc, type TextItem} from '../../shared/types.ts';
import {plainName} from '../util.ts';
import {LANE_STEP, LANE_TOP, rowNames, createLaneDrag, type LaneProps} from './laneDrag.ts';
import {snapTargets} from './textSnap.ts';

type Item = {id: string; t: TextItem} & ReturnType<typeof laneSpan>;
export type TextRows = {
  items: Item[]; // the texts a block is drawn for
  row: Map<string, number>; // which row each is on
  names: string[]; // the rows, top to bottom
  hold: (held: boolean) => void; // pin the rows while a block is dragged, so nothing jumps under the pointer
};

// The rows of texts: captions, under them the other words, and then what is laid over the video, each packed into as few
// rows as it takes.
export function useTextRows(edit: EditDoc): TextRows {
  const [pinned, setPinned] = useState<Map<string, number> | null>(null);
  return useMemo(() => {
    const spans = new Map(clipSpans(edit).map((s) => [s.clip.id, s]));
    const items = edit.texts.map((t) => ({id: t.id, t, ...laneSpan(edit, t, spans)}))
      .filter(({len}) => hasContent(edit) || len > 0); // an empty video's end card has nothing to sit on yet
    const pack = (list: Item[]) => {
      const packed = laneRows(list, pinned ?? undefined);
      return {packed, count: Math.max(0, ...[...packed.values()].map((r) => r + 1))};
    };
    const captions = pack(items.filter(({t}) => t.kind === 'caption'));
    const words = pack(items.filter(({t}) => t.kind !== 'caption' && !isLaid(t)));
    const laid = pack(items.filter(({t}) => isLaid(t)));
    const above = (t: TextItem): number => (t.kind === 'caption' ? 0 : captions.count + (isLaid(t) ? words.count : 0));
    const own = new Map([...captions.packed, ...words.packed, ...laid.packed]); // each row counted in its own group
    return {
      items,
      row: new Map(items.map(({id, t}) => [id, own.get(id)! + above(t)])),
      names: [...rowNames('Captions', captions.count), ...rowNames('Text', words.count), ...rowNames('Overlays', laid.count)],
      hold: (held: boolean) => setPinned(held ? own : null),
    };
  }, [edit, pinned]);
}

type Props = LaneProps & {
  rows: TextRows;
  selectedRow?: number;
  onSeek: (frame: number) => void;
  onType: (id: string) => void;
};

// Every text as a block on the clips' time scale. Drag the body to move a text in time (it re-anchors
// to the clip under its new start), an edge to change its start or length.
export const TextLane = React.memo(function TextLane(props: Props) {
  const {edit, rows, selectedRow, pps, pad, selection, playhead, onSelect, onSeek, onType, flash} = props;
  const fps = edit.fps;
  const total = totalFrames(edit);
  const px = (f: number) => pad + (f / fps) * pps;
  const drag = createLaneDrag(props, rows.hold);

  const startDrag = (t: TextItem, from: number, len: number, mode: 'move' | 'start' | 'end') => {
    const end = from + Math.max(1, len);
    const select = () => onSelect({kind: 'text', id: t.id});
    return drag({
      id: t.id,
      mode,
      from,
      end,
      min: mode === 'end' ? from + 1 : 0,
      max: mode === 'move' ? total - 1 : mode === 'start' ? end - 1 : Math.max(total, end), // an end: not past the video's end (unless it already was)
      fixed: mode === 'move' && t.kind === 'end', // the end card stays at the end
      // (An end card with no length yet lands a frame off its dragged edge: a guide there would be wrong.)
      targets: t.kind !== 'end' || len > 0 ? () => snapTargets(edit, t.id) : undefined,
      change: (ed, start, frames) => retimeText(ed, t.id, start, frames),
      onStart: select,
      onClick: () => {
        select();
        const frame = playhead.current;
        // Into the text's window, past its way in, so the canvas shows it settled.
        if (len > 0 && (frame < from || frame >= from + len)) onSeek(from + settledFrame(t, len, fps));
      },
    });
  };

  return (
    <div className="lane" style={{height: LANE_TOP + rows.names.length * LANE_STEP}}>
      {rows.names.map((name, r) => <div key={name} className={`lane-band ${r === selectedRow ? 'on' : ''}`} style={{top: LANE_TOP + r * LANE_STEP}} />)}
      {rows.items.map(({id, t, from, len, missing, clipEnd}) => {
        const w = Math.max(6, (Math.max(0, len) / fps) * pps);
        const over = clipEnd != null && len > 0 ? from + len - Math.max(from, clipEnd) : 0;
        const sel = selection?.kind === 'text' && selection.id === id;
        const idle = !hasContent(edit); // an empty video: its title and end card wait for clips (dimmed)
        const cls = ['lane-block', `k-${t.kind}`, sel ? 'sel' : '', t.hidden || len <= 0 ? 'ghost' : '', missing ? 'missing' : '', idle ? 'idle' : '', flash.has(id) ? 'flash' : '', w < 32 ? 'narrow' : ''].filter(Boolean).join(' ');
        const why = missing ? `stuck to clip ${t.clip}, which doesn't exist` : t.hidden ? 'hidden' : len <= 0 ? 'never on screen' : idle ? `waits for clips: the video is empty (${(len / fps).toFixed(1)}s once it has some)` : `${(from / fps).toFixed(2)}–${((from + len) / fps).toFixed(2)}s`;
        return (
          <div
            key={id}
            className={cls}
            data-lane-id={id}
            style={{left: px(from), width: w, top: LANE_TOP + (rows.row.get(id) ?? 0) * LANE_STEP}}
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
});
