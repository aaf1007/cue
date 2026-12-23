import {AgentPointers} from './AgentActivity.tsx';
import {KeyboardButton} from './KeyboardGuide.tsx';
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type PointerSensorOptions} from '@dnd-kit/core';
import {SortableContext, horizontalListSortingStrategy, useSortable} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {dropShot, stepShot} from '../shotOrder.ts';
import {clipSpans, clipTexts, textName} from '../../shared/texts.ts';
import {clipFrames, clipSpeed, totalFrames, type Clip, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import type {PlayerRef} from '@remotion/player';
import {AudioLane, ClipFilm, usePlayerMuted} from './TimelineMedia.tsx';
import type {Sel, Update} from './EditView.tsx';
import {FindText} from './FindText.tsx';
import {TextLane} from './TextLane.tsx';
import {TimelineSplitter} from './Splitter.tsx';
import {mutedHere, rememberMuted} from './muteMemory.ts';
import {loadTextSnap, saveTextSnap} from './textSnap.ts';
import {releaseFocus} from '../util.ts';
import '../snapping.css';
import {IconCopy, IconFilm, IconFit, IconMagnet, IconPlus, IconRedo, IconSpeaker, IconMute, IconSplit, IconText, IconTrash, IconUndo, IconZoomIn, IconZoomOut} from './icons.tsx';
import {IconChevronUp} from './WorkspaceChrome.tsx';

// dnd-kit's pointer sensor for reordering clips, but not on a ctrl-click (the Mac's right click): its
// menu takes the release, and the clip would then follow the mouse with no button down.
class ClipSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({nativeEvent: e}: React.PointerEvent, {onActivation}: PointerSensorOptions) => {
        if (!e.isPrimary || e.button !== 0 || e.ctrlKey) return false;
        onActivation?.({event: e});
        return true;
      },
    },
  ];
}

type Props = {
  player: PlayerRef | null;
  edit: EditDoc;
  mediaBySrc: Record<string, MediaInfo>;
  project: string;
  selection: Sel;
  frame: number;
  onSelect: (s: Sel) => void;
  onAudio: () => void;
  onSeek: (frame: number) => void;
  update: Update;
  endGroup: () => void;
  onType: (id: string) => void;
  onAddCaption: () => void;
  onGesture: (active: boolean) => void; // a trim or a lane drag began or ended (the autosave waits)
  flash: ReadonlySet<string>; // ids changed by the last reload from disk
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onSplit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  // The layout's strip: compact (the cut, sized to its tracks, as in Conversation) or every track at the
  // height the splitter sets. Without onToggleCompact there is no toggle.
  compact?: boolean;
  onToggleCompact?: () => void;
};

const PAD = 12; // px before the first clip
const HEAD_W = 92; // px: the track names on the left, which stay put as the tracks scroll
const ZOOM_MIN = 15;
const ZOOM_MAX = 200;
// Read out with a focused shot, in place of dnd-kit's own (its keyboard sensor isn't used).
const SHOT_KEYS = {draggable: 'Press Enter or Space to select this shot. Press Shift and Up Arrow to move it one place earlier, or Shift and Down Arrow to move it one place later.'};
const two = (n: number) => String(n).padStart(2, '0');
const rulerLabel = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(Math.floor(s % 60))}` : `${two(Math.floor(s / 60))}:${two(Math.floor(s % 60))}`);

const ClipBlock: React.FC<{
  clip: Clip;
  words: string; // the clip's first text, as its name
  place: string; // "2 of 5"
  fps: number;
  pps: number;
  media?: MediaInfo;
  project: string;
  selected: boolean;
  flash: boolean;
  onSelect: (keepFocus?: boolean) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  update: Update;
  endGroup: () => void;
  onGesture: (active: boolean) => void;
}> = ({clip, words, place, fps, pps, media, project, selected, flash, onSelect, onKeyDown, update, endGroup, onGesture}) => {
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: clip.id});
  const width = (clipFrames(clip, fps) / fps) * pps;
  const srcDur = media?.duration || Infinity;
  const name = words || clip.src.replace(/^raw\//, '');
  const seconds = ((clip.out - clip.in) / clipSpeed(clip)).toFixed(1);

  // Drag an edge to trim. One undo step per drag.
  // Left button only (a right- or ctrl-click opens the context menu, which can swallow the pointerup),
  // and nothing changes until the pointer has moved 3 px, so a click on the handle is not a trim.
  const startTrim = (side: 'in' | 'out') => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0 || e.ctrlKey) return;
    e.preventDefault();
    releaseFocus();
    onSelect();
    const x0 = e.clientX;
    const in0 = clip.in;
    const out0 = clip.out;
    const group = `trim:${clip.id}:${side}:${Date.now()}`;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 3) return;
        started = true;
        onGesture(true);
      }
      const dt = ((ev.clientX - x0) / pps) * clipSpeed(clip); // timeline seconds -> source seconds
      update((ed) => ({
        ...ed,
        clips: ed.clips.map((c) => {
          if (c.id !== clip.id) return c;
          if (side === 'in') return {...c, in: Math.round(Math.max(0, Math.min(out0 - 0.1, in0 + dt)) * 1000) / 1000};
          return {...c, out: Math.round(Math.min(srcDur, Math.max(in0 + 0.1, out0 + dt)) * 1000) / 1000};
        }),
      }), {group});
    };
    const up = () => {
      endGroup();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (started) onGesture(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <div
      ref={setNodeRef}
      className={`clip ${selected ? 'sel' : ''} ${isDragging ? 'drag' : ''} ${flash ? 'flash' : ''} ${clip.muted ? 'muted' : ''} ${width < 110 ? 'no-label' : ''} ${width < 44 ? 'narrow' : ''}`}
      data-clip-id={clip.id}
      style={{
        width,
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      // The mouse doesn't leave the keyboard on a shot (as in focusRelease.ts), so Space plays after a click or a
      // reorder. Released once the browser has focused it. A screen reader's press (no click count) keeps it.
      onMouseDown={(e) => {
        const shot = e.currentTarget;
        if (e.detail) setTimeout(() => shot.blur());
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(!e.detail);
      }}
      onKeyDown={onKeyDown}
      title={`${clip.src}  ${clip.in.toFixed(2)}–${clip.out.toFixed(2)}s${clip.note ? `\n${clip.note}` : ''}`}
      {...attributes}
      {...listeners}
      aria-label={`Shot ${place}: ${name}, ${seconds} seconds${clip.muted ? ', camera audio muted' : ''}`}
      aria-pressed={selected}
    >
      <ClipFilm project={project} clip={clip} fps={fps} pps={pps} media={media} selected={selected} />
      <div className="handle l" onPointerDown={startTrim('in')} />
      <div className="clip-body">
        <div className="clip-label">
          {name}
        </div>
        <div className="clip-dur">
          {seconds}s{clipSpeed(clip) !== 1 ? ` · ${clipSpeed(clip)}x` : ''}
        </div>
      </div>
      {clip.muted && <span className="clip-muted" title="Camera audio muted"><IconMute size={11}/></span>}
      <div className="handle r" onPointerDown={startTrim('out')} />
    </div>
  );
};

export const Timeline: React.FC<Props> = ({player, edit, mediaBySrc, project, selection, frame, onSelect, onAudio, onSeek, update, endGroup, onType, onAddCaption, onGesture, flash, onUndo, onRedo, canUndo, canRedo, onSplit, onDelete, onDuplicate, compact = false, onToggleCompact}) => {
  const playerMuted = usePlayerMuted(player);
  const [zoom, setZoom] = useState(70); // pixels per second
  const [snap, setSnap] = useState(loadTextSnap);
  const [guide, setGuide] = useState<number | null>(null); // the frame a dragged text is snapped to
  const toggleSnap = (): void => {
    setSnap(!snap);
    saveTextSnap(!snap);
  };
  // Enter and Space press the switch when it has the keyboard: the editor would type in the text or play.
  const keepPressKeys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
  };
  const scroller = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  // The visible width, so the ruler and the tracks reach the panel's right edge on a short video.
  const [viewW, setViewW] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A drag (trim or lane) that ends off its block sends its click to the timeline: that click must not
  // deselect what was just dragged.
  const [heldScale, setHeldScale] = useState<number | null>(null);
  const dragEnded = useRef(0);
  const gesture = (on: boolean) => {
    setHeldScale(on ? pps : null);
    if (!on) dragEnded.current = performance.now();
    onGesture(on);
  };
  const sensors = useSensors(useSensor(ClipSensor, {activationConstraint: {distance: 6}}));
  const fps = edit.fps;
  const total = totalFrames(edit);
  const headWidth = compact ? 0 : HEAD_W;
  const fitScale = total > 0 && viewW ? (viewW - 2 * PAD) * fps / total : zoom;
  // Keep the drag scale fixed until release, even as trimming changes the cut's length.
  const pps = compact ? (heldScale ?? Math.min(ZOOM_MAX, Math.max(8, fitScale))) : zoom;
  const widthPx = (total / fps) * pps + PAD * 2 + (compact ? 0 : 200);
  // A seek from chat or the preview can land well beyond the visible timeline.
  const scrubbing = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || scrubbing.current || heldScale != null) return;
    const x = PAD + frame * pps / fps;
    const w = viewW - headWidth;
    if (w > 0 && (x < el.scrollLeft || x > el.scrollLeft + w - 2)) {
      el.scrollLeft = Math.max(0, x - w * 0.25);
    }
  }, [frame, pps, fps, headWidth, viewW, heldScale]);

  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const id = String(e.active.id);
    const overId = String(e.over.id);
    update((ed) => dropShot(ed, id, overId));
  };

  // A shot reached with Tab keeps the keyboard until something else is selected: a press on the video, a text or
  // a trim handle doesn't move the focus itself, and Enter and Space are the editor's again after it.
  const keptSelection = useRef<Sel>(null);
  const selectShot = (id: string, keepFocus = false): void => {
    const next: Sel = {kind: 'clip', id};
    if (keepFocus) keptSelection.current = next;
    onSelect(next);
  };
  useEffect(() => {
    if (!selection || selection === keptSelection.current) return;
    document.activeElement?.closest<HTMLElement>('.clip')?.blur();
  }, [selection]);

  // One place earlier or later, as one undo step. React keeps the focus on the shot as it moves.
  const [moved, setMoved] = useState(''); // read out after a move
  const moveShot = (shot: HTMLElement, id: string, by: -1 | 1): void => {
    let index = -1;
    let start = 0;
    update((ed) => {
      const next = stepShot(ed, id, by);
      const span = next === ed ? undefined : clipSpans(next).find((s) => s.clip.id === id);
      if (span) ({index, from: start} = span);
      return next;
    });
    if (index < 0) return;
    selectShot(id, true);
    onSeek(start); // selecting went to where the shot was
    setMoved(`Moved to ${index + 1} of ${edit.clips.length}`);
    requestAnimationFrame(() => shot.scrollIntoView({block: 'nearest', inline: 'nearest'}));
  };

  // The focused shot's own keys stop here; every other key goes on to the editor. A held key acts once.
  const onShotKey = (id: string) => (e: React.KeyboardEvent<HTMLElement>): void => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    const selects = e.key === 'Enter' || e.key === ' ';
    if (e.shiftKey ? !by : !selects) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (by) moveShot(e.currentTarget, id, by);
    else selectShot(id, true);
  };

  // Click or drag on the ruler to move the playhead.
  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.ctrlKey) return;
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const seekAt = (clientX: number) => onSeek(Math.round(((clientX - el.getBoundingClientRect().left - PAD) / pps) * fps));
    scrubbing.current = true;
    seekAt(e.clientX);
    const move = (ev: PointerEvent) => seekAt(ev.clientX);
    const up = () => {
      scrubbing.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // At most about 2000 ticks: a doc whose clips run for days (an out or a speed written by hand) still
  // draws a ruler instead of hanging the page. (No ticks for a length that isn't a number.)
  const secs = total / fps;
  let step = compact ? (pps >= 50 ? 3 : pps >= 16 ? 5 : 10) : (pps >= 60 ? 1 : pps >= 25 ? 2 : 5);
  while (secs / step > 2000) step *= 10;
  const ticks: number[] = [];
  const shown = Math.max(secs, (viewW - headWidth - PAD) / pps); // NaN stays NaN: no ticks
  for (let i = 0; i <= shown / step; i++) ticks.push(i * step);

  const zoomTo = (v: number) => setZoom(Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v))));
  // Zoom so the whole video fits the visible width.
  const fit = () => {
    const w = scroller.current?.clientWidth ?? 0;
    if (w > 0 && secs > 0) zoomTo((w - HEAD_W - PAD - 48) / secs);
  };
  const minor = Math.max(4, (step * pps) / 5); // px between the ruler's small ticks
  // The Main track's speaker mutes every clip's camera audio. It remembers which clips it muted
  // (muteMemory.ts), so the next click unmutes only those and a clip muted on purpose stays muted; with
  // nothing remembered it unmutes them all. Each click is one undo step.
  const nMuted = edit.clips.filter((c) => c.muted).length;
  const allMuted = edit.clips.length > 0 && nMuted === edit.clips.length;
  const remembered = allMuted ? mutedHere(project, edit) : null;
  const only = remembered && edit.clips.some((c) => remembered.has(c.id)) ? remembered : null;
  const muteAll = () => {
    if (!allMuted) {
      rememberMuted(project, edit, edit.clips.filter((c) => !c.muted).map((c) => c.id));
      update((e) => ({...e, clips: e.clips.map((c) => (c.muted ? c : {...c, muted: true}))}));
      return;
    }
    update((e) => ({
      ...e,
      clips: e.clips.map((c) => {
        if (only && !only.has(c.id)) return c;
        const {muted: _, ...rest} = c;
        return rest;
      }),
    }));
  };
  const muteTitle = allMuted
    ? only ? 'Unmute the clips muted from here' : 'Unmute every clip'
    : nMuted ? `${nMuted} of ${edit.clips.length} clips muted · mute them all` : 'Mute every clip (camera audio)';

  return (
    <section className={`timeline ${compact ? 'compact' : ''}`} ref={panel} aria-label={compact ? 'Sequence' : 'Timeline'}>
      <TimelineSplitter target={panel} />
      <div className="tl-bar">
        <div className="tl-title">
          <span className="tl-name">{compact ? 'Sequence' : 'Timeline'}</span>
          <span className="tl-count">
            {edit.clips.length} clip{edit.clips.length === 1 ? '' : 's'}
            {edit.clips.length && Number.isFinite(secs) ? ` · ${rulerLabel(Math.round(secs))}` : ''}
          </span>
        </div>
        <span className="tl-sep" />
        <div className="tl-tools">
          <button className="icon-btn" onClick={onUndo} disabled={!canUndo} title="Undo (⌘Z)" aria-label="Undo"><IconUndo /></button>
          <button className="icon-btn" onClick={onRedo} disabled={!canRedo} title="Redo (⇧⌘Z)" aria-label="Redo"><IconRedo /></button>
          <span className="tl-sep" />
          <button className="icon-btn" onClick={onSplit} disabled={!edit.clips.length} title="Split the clip at the playhead (S)" aria-label="Split"><IconSplit /></button>
          <button className="icon-btn" onClick={onDuplicate} disabled={!selection} title="Duplicate the selection (⌘D)" aria-label="Duplicate"><IconCopy /></button>
          <button className="icon-btn" onClick={onDelete} disabled={!selection} title="Delete the selection (⌫); a clip takes its texts with it" aria-label="Delete"><IconTrash /></button>
          <span className="tl-sep" />
          <button className="icon-btn" onClick={onAddCaption} disabled={!edit.clips.length} title="New caption at the playhead (T)" aria-label="Add text"><IconText /></button>
          {/* The compact strip has no text track to drag on. */}
          {!compact ? (
            <button
              className={`icon-btn tl-snap ${snap ? 'on' : ''}`}
              onClick={toggleSnap}
              onKeyDown={keepPressKeys}
              aria-pressed={snap}
              title="Snap dragged text to cuts, the playhead and other texts (hold ⌥ or Alt to move freely)"
              aria-label="Snap text"
            >
              <IconMagnet /><span>Snap</span>
            </button>
          ) : null}
        </div>
        <div className="spacer" />
        <span className="tl-hint muted small">drag to reorder · edges to trim</span>
        <KeyboardButton />
        <div className="tl-zoom">
          <button className="icon-btn" onClick={() => zoomTo(pps / 1.25)} title="Zoom out" aria-label="Zoom out"><IconZoomOut /></button>
          <input type="range" min={ZOOM_MIN} max={ZOOM_MAX} value={pps} onChange={(e) => setZoom(Number(e.target.value))} title="Zoom" aria-label="Zoom" />
          <button className="icon-btn" onClick={() => zoomTo(pps * 1.25)} title="Zoom in" aria-label="Zoom in"><IconZoomIn /></button>
          <button className="icon-btn" onClick={fit} title="Fit the whole video" aria-label="Fit"><IconFit /></button>
        </div>
        {onToggleCompact ? (
          <>
            <span className="tl-sep" />
            <button
              className="icon-btn tl-size"
              onClick={onToggleCompact}
              aria-expanded={!compact}
              title={compact ? 'Expand: every track, at the height you drag it to' : 'Collapse to a compact strip'}
              aria-label={compact ? 'Expand timeline' : 'Compact timeline'}
            >
              <IconChevronUp /><span>{compact ? 'Expand' : 'Compact'}</span>
            </button>
          </>
        ) : null}
      </div>
      <div className="tl-scroll" ref={scroller} onClick={() => performance.now() - dragEnded.current > 300 && onSelect(null)}>
        <div className="tl-grid" style={{gridTemplateColumns: `${headWidth}px minmax(${widthPx}px, 1fr)`}}>
          <div className="tl-corner" />
          <div className="ruler" style={{'--minor': `${minor}px`, '--pad': `${PAD}px`} as React.CSSProperties} onPointerDown={scrub} onClick={(e) => e.stopPropagation()}>
            {ticks.map((s) => (
              <div key={s} className="tick" style={{left: PAD + s * pps}}>{compact ? s + 's' : rulerLabel(s)}</div>
            ))}
          </div>
          <div className="tl-head tl-head-text">
            <FindText player={player} edit={edit} onSelect={onSelect} onSeek={onSeek} update={update} />
            <button className="icon-btn tl-head-add" onClick={(e) => { e.stopPropagation(); onAddCaption(); }} disabled={!edit.clips.length} title="New caption at the playhead (T)" aria-label="New caption"><IconPlus size={12} /></button>
          </div>
          <TextLane
            edit={edit}
            pps={pps}
            pad={PAD}
            selection={selection}
            frame={frame}
            onSelect={onSelect}
            onSeek={onSeek}
            update={update}
            endGroup={endGroup}
            onType={onType}
            onGesture={gesture}
            snap={snap}
            onGuide={setGuide}
            flash={flash}
          />
          <div className="tl-head tl-head-main" title={`${edit.clips.length} clip${edit.clips.length === 1 ? '' : 's'}`}>
            <IconFilm size={14} />
            <span>Main</span>
            <button className={`icon-btn tl-head-add ${allMuted ? 'on' : nMuted ? 'mixed' : ''}`} onClick={(e) => { e.stopPropagation(); muteAll(); }} disabled={!edit.clips.length} aria-pressed={allMuted ? true : nMuted ? 'mixed' : false} title={muteTitle} aria-label={allMuted ? 'Unmute clips' : 'Mute all clips'}>
              {allMuted ? <IconMute size={12} /> : <IconSpeaker size={12} />}
            </button>
          </div>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={{screenReaderInstructions: SHOT_KEYS}}>
            <SortableContext items={edit.clips.map((c) => c.id)} strategy={horizontalListSortingStrategy}>
              <div className="track" style={{paddingLeft: PAD}}>
                {edit.clips.map((c, i) => (
                  <ClipBlock
                    key={c.id}
                    clip={c}
                    place={`${i + 1} of ${edit.clips.length}`}
                    words={(() => {
                      const t = clipTexts(edit, c.id);
                      const first = t.find((x) => x.kind === 'label') ?? t[0];
                      return first ? textName(first) : '';
                    })()}
                    fps={fps}
                    pps={pps}
                    media={mediaBySrc[c.src]}
                    project={project}
                    selected={selection?.kind === 'clip' && selection.id === c.id}
                    flash={flash.has(c.id)}
                    onSelect={(keepFocus) => selectShot(c.id, keepFocus)}
                    onKeyDown={onShotKey(c.id)}
                    update={update}
                    endGroup={endGroup}
                    onGesture={gesture}
                  />
                ))}
                {!edit.clips.length ? <div className="track-empty">{Object.keys(mediaBySrc).length ? 'Choose footage in Media to mark a range, or use + to add it' : 'Import recordings in Media to start your cut'}</div> : null}
              </div>
            </SortableContext>
          </DndContext>
          {!compact && <>
            <div className="tl-head tl-head-audio"><IconSpeaker size={14} /><span>Audio</span></div>
            <AudioLane project={project} edit={edit} pps={pps} pad={PAD} playerMuted={playerMuted}
              selectedClipId={selection?.kind === 'clip' ? selection.id : undefined}
              onSelectClip={id => {
                onSelect({kind: 'clip', id});
                onAudio();
              }} />
          </>}
          <div className="tl-head tl-head-fill" />
          <div className="tl-fill" />
          <div className="tl-time-layer">
            <AgentPointers project={project} edit={edit} pad={PAD} pps={pps}
              onFocus={(target, frame) => {onSelect(target); onSeek(frame);}} />
            <div className="playhead" style={{left: PAD + (frame / fps) * pps}} />
            {guide != null ? <div className="snap-guide" style={{left: PAD + (guide / fps) * pps}} /> : null}
          </div>
        </div>
      </div>
      <div className="clip-moved" role="status">{moved}</div>
    </section>
  );
};
