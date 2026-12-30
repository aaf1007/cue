// The timeline's rows of sounds, under the clips: each one a block with its waveform, as long as it plays.
import React, {useMemo, useState} from 'react';
import {framesLeft, lastSoundIn, retimeSound, skippedFrames, soundName, soundPart, soundSeconds, soundSpan} from '../../shared/sounds.ts';
import {laneRows} from '../../shared/texts.ts';
import {spanMap, type Span} from '../../shared/timing.ts';
import {hasContent, totalFrames, type Clip, type EditDoc, type Sound} from '../../shared/types.ts';
import {soundUrl} from '../api.ts';
import {PEAKS, usePeaks} from '../soundPeaks.ts';
import {waveBars} from './TimelineMedia.tsx';
import {LANE_STEP, rowNames, createLaneDrag, type LaneProps} from './laneDrag.ts';
import {snapTargets} from './textSnap.ts';

type Item = Span & {id: string; sound: Sound; missing: boolean};
export type SoundRows = {
  items: Item[]; // in order of start
  row: Map<string, number>;
  names: string[];
  hold: (held: boolean) => void;
};

export function useSoundRows(edit: EditDoc): SoundRows {
  const [pinned, setPinned] = useState<Map<string, number> | null>(null);
  return useMemo(() => {
    const spans = spanMap(edit);
    const items = (edit.sounds ?? []).map((sound) => {
      const span = soundSpan(edit, sound, spans);
      return {id: sound.id, sound, missing: !span, ...(span ?? soundSpan(edit, {...sound, clip: undefined})!)};
    }).sort((a, b) => a.from - b.from);
    const row = laneRows(items, pinned ?? undefined);
    return {items, row, names: rowNames('Sounds', Math.max(0, ...[...row.values()].map((r) => r + 1))), hold: (held: boolean) => setPinned(held ? row : null)};
  }, [edit, pinned]);
}

// A part of a sound as bars, through its volume and fades: drawn as the clips' camera audio is.
export const SoundWave: React.FC<{url: string; part: Clip; fps: number; pps: number}> = ({url, part, fps, pps}) => {
  const data = usePeaks(url);
  const width = (part.out - part.in) * pps;
  const drawing = useMemo(
    () => (data && width > 0 ? waveBars({clip: part, fps, pps, width, data, ...PEAKS}) : null),
    [data, part.in, part.out, part.volume, part.fadeIn, part.fadeOut, fps, pps, width], // what the drawing reads of the part, not which object it is
  );
  return (
    <svg className="tm-wave-svg sound-wave" viewBox={`0 0 ${Math.max(1, width).toFixed(1)} 100`} preserveAspectRatio="none" aria-hidden="true">
      {drawing ? (
        <>
          <path className="tm-env" d={drawing.shade} />
          <path className="tm-bars" d={drawing.bars} />
          <path className="tm-bars tm-hot" d={drawing.hot} />
          <path className="tm-env-line" d={drawing.line} />
        </>
      ) : null}
    </svg>
  );
};

const GAP = 8; // px between the clips and the first row
const EDGES_FROM = 24; // px: a narrower block has no edges to drag, or nothing would be left to move it by

// A new sound is selected as it comes. Its row may be under the edge of a short timeline.
function showNew(block: HTMLElement | null): void {
  const box = block?.classList.contains('sel') ? block.closest('.tl-scroll') : null;
  if (!block || !box) return;
  const hidden = block.getBoundingClientRect().bottom + GAP - box.getBoundingClientRect().top - box.clientHeight;
  if (hidden > 0) box.scrollTop += hidden;
}

type Props = LaneProps & {project: string; rows: SoundRows; selectedRow?: number};
export const SoundLane = React.memo(function SoundLane(props: Props) {
  const {edit, project, rows, selectedRow, pps, pad, selection, onSelect, flash} = props;
  const {fps} = edit;
  const total = totalFrames(edit);
  const drag = createLaneDrag(props, rows.hold);

  const startDrag = ({sound, from, len}: Item, mode: 'move' | 'start' | 'end') => {
    const end = from + len;
    const first = from - skippedFrames(sound, fps); // where its file would begin
    const select = () => onSelect({kind: 'sound', id: sound.id});
    const zero = Math.min(0, from);
    return drag({
      id: sound.id,
      mode,
      from,
      end,
      min: mode === 'end' ? from + 1 : mode === 'start' ? Math.max(zero, first) : zero,
      max: mode === 'end' ? from + framesLeft(sound, fps) : mode === 'start' ? Math.min(end - 1, first + Math.floor(lastSoundIn(soundSeconds(sound)) * fps)) : Math.max(0, total - 1),
      targets: () => snapTargets(edit, sound.id),
      change: (ed, start, frames) => retimeSound(ed, sound.id, start, frames, mode === 'start' ? start - first : undefined),
      onStart: select,
      onClick: select,
    });
  };

  if (!rows.names.length) return null;
  // The px each one has to itself in its row, up to the next.
  const room = new Map<string, number>();
  const next = new Map<number, number>(); // by row: where the one after starts
  for (const {id, from} of [...rows.items].reverse()) {
    const row = rows.row.get(id)!;
    room.set(id, (((next.get(row) ?? Infinity) - from) / fps) * pps);
    next.set(row, from);
  }
  return (
    <div className="lane sound-lane" style={{height: GAP + rows.names.length * LANE_STEP}}>
      {rows.names.map((name, r) => <div key={name} className={`lane-band ${r === selectedRow ? 'on' : ''}`} style={{top: GAP + r * LANE_STEP}} />)}
      {rows.items.map((item) => {
        const {id, sound, from, len, missing} = item;
        const width = Math.max(6, (len / fps) * pps);
        const name = soundName(sound);
        const late = Math.max(0, from + len - Math.max(from, total)); // frames it is cut short by at the video's end
        const quiet = sound.muted || sound.volume === 0;
        const words = name.length * 6.5 + 14; // px, about
        const beside = width < words && room.get(id)! > width + words;
        const why = missing ? `stuck to clip ${sound.clip}, which doesn't exist` : `${(from / fps).toFixed(2)}–${((from + len) / fps).toFixed(2)}s${quiet ? ', muted' : ''}`;
        const cls = ['lane-block', 'sound-block', selection?.kind === 'sound' && selection.id === id ? 'sel' : '', quiet ? 'quiet' : '', missing ? 'missing' : '', hasContent(edit) ? '' : 'idle', flash.has(id) ? 'flash' : '', beside ? 'beside' : width < 32 ? 'narrow' : ''].filter(Boolean).join(' ');
        return (
          <div
            key={id}
            ref={showNew}
            className={cls}
            data-sound-id={id}
            style={{left: pad + (from / fps) * pps, width, top: GAP + (rows.row.get(id) ?? 0) * LANE_STEP}}
            title={`Sound: ${name}\n${why}${late ? `\ncut off at the end of the video` : ''}${sound.clip ? '' : '\nnot tied to a clip'}`}
            onPointerDown={startDrag(item, 'move')}
            onClick={(e) => e.stopPropagation()}
          >
            <SoundWave url={soundUrl(project, sound.src)} part={soundPart(sound, skippedFrames(sound, fps), len, fps)} fps={fps} pps={pps} />
            <span className="lane-text">{name}</span>
            {late ? <div className="lane-tail" style={{width: Math.min(width, (late / fps) * pps)}} /> : null}
            {width >= EDGES_FROM ? (
              <>
                <div className="lane-edge l" onPointerDown={startDrag(item, 'start')} />
                <div className="lane-edge r" onPointerDown={startDrag(item, 'end')} />
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
});
