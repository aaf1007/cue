import {AgentPointers} from './AgentActivity.tsx';
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type PointerSensorOptions} from '@dnd-kit/core';
import {SortableContext, horizontalListSortingStrategy, useSortable} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {trimEdge} from '../mediaEdit.ts';
import {dropShot, stepShot} from '../shotOrder.ts';
import {sceneSpans} from '../../shared/motionTimeline.ts';
import {clipSpans, isClipText, laneRows} from '../../shared/texts.ts';
import {transitionName} from '../../shared/transitions.ts';
import {hasContent, clipFrames, clipSpeed, totalFrames, type Clip, type EditDoc, type MediaInfo, type TextItem} from '../../shared/types.ts';
import {ClipFilm, ClipWave} from './TimelineMedia.tsx';
import type {Sel, Update} from './EditView.tsx';
import {SoundLane, useSoundRows} from './SoundLane.tsx';
import {TextLane, useTextRows} from './TextLane.tsx';
import {TimelineSplitter} from './Splitter.tsx';
import {mutedHere, rememberMuted} from './muteMemory.ts';
import {loadTextSnap, saveTextSnap} from './textSnap.ts';
import {commentsInOrder} from '../../shared/comments.ts';
import {plainName, releaseFocus} from '../util.ts';
import {CommentMarks} from './CommentsPanel.tsx';
import '../snapping.css';
import {IconCaptions, IconChevron, IconClip, IconCopy, IconFit, IconMagnet, IconMute, IconOverlays, IconPlus, IconSounds, IconSplit, IconText, IconTransition, IconTrash, IconVolume, IconZoomIn, IconZoomOut} from './icons.tsx';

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
  fitOnOpen?: boolean;
  leadingTools: React.ReactNode;
  trailingTools: React.ReactNode;
  onAddCaption?: () => void;
  playerMuted: boolean;
  edit: EditDoc;
  mediaBySrc: Record<string, MediaInfo>;
  project: string;
  selection: Sel;
  cut?: string; // the shot whose cut is the one picked, or the one the open transitions are for
  allCuts: boolean; // every cut has a marker, to add a transition: the transitions are open
  onCut: (id: string) => void;
  frame: number;
  onMotion?: (id:string)=>void;
  onJump: (frame: number) => void; // a typed time: a seek that also pauses
  onSelect: (s: Sel) => void;
  onAudio: () => void;
  onSeek: (frame: number) => void;
  update: Update;
  endGroup: () => void;
  onType: (id: string) => void;
  onComment: (id: string) => void;
  onAddFootage: () => void;
  onGesture: (active: boolean) => void; // a trim or a lane drag began or ended (the autosave waits)
  flash: ReadonlySet<string>; // ids changed by the last reload from disk
  onSplit: () => void;
  onDelete: () => void;
  canDelete: boolean;
  onDuplicate: () => void;
  open: boolean; // else folded to its toolbar
  onOpen: (open: boolean) => void;
};

const PAD = 4; // px before the first clip
const ZOOM_MIN = 15;
const ZOOM_MAX = 200;
// Leave space for the Add button after the last shot.
const fitScale = (width: number, seconds: number): number => (width - PAD - 64) / seconds;
// Read out with a focused shot, in place of dnd-kit's own (its keyboard sensor isn't used).
const SHOT_KEYS = {draggable: 'Press Enter or Space to select this shot. Press Shift and Up Arrow to move it one place earlier, or Shift and Down Arrow to move it one place later.'};
const two = (n: number) => String(n).padStart(2, '0');
const rulerLabel = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}:` : '') + `${two(Math.floor(s / 60) % 60)}:${two(Math.floor(s % 60))}`;
// Seconds from one named time on the ruler to the next, and how many ticks that is.
const STEPS = [[1, 4], [2, 4], [5, 5], [10, 10], [15, 3], [30, 6], [60, 6], [120, 4], [300, 5], [600, 10]] as const;

const ClipBlock: React.FC<{
  clip: Clip;
  words: string; // the clip's first text, its name when read out
  place: string; // "2 of 5"
  fps: number;
  pps: number;
  media?: MediaInfo;
  project: string;
  selected: boolean;
  flash: boolean;
  onSelect: (keepFocus?: boolean) => void;
  onAudio: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  update: Update;
  endGroup: () => void;
  onGesture: (active: boolean) => void;
}> = ({clip, words, place, fps, pps, media, project, selected, flash, onSelect, onAudio, onKeyDown, update, endGroup, onGesture}) => {
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: clip.id});
  const width = (clipFrames(clip, fps) / fps) * pps;
  const srcDur = media?.duration || Infinity;
  const file = clip.src.replace(/^raw\//, '');
  const speed = clipSpeed(clip);
  const seconds = ((clip.out - clip.in) / speed).toFixed(1);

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
    const edge0 = clip[side];
    const group = `trim:${clip.id}:${side}:${Date.now()}`;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 3) return;
        started = true;
        onGesture(true);
      }
      const dt = ((ev.clientX - x0) / pps) * clipSpeed(clip); // timeline seconds -> source seconds
      update(ed => trimEdge(ed, clip.id, side, edge0 + dt, srcDur), {group});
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
      className={`clip ${selected ? 'sel' : ''} ${isDragging ? 'drag' : ''} ${flash ? 'flash' : ''} ${clip.muted ? 'muted' : ''} ${width < 32 ? 'narrow' : ''}`}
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
      title={`Click to select this shot for editing or chat. Drag to reorder.\n${file}\n${clip.in.toFixed(2)}–${clip.out.toFixed(2)} s of the recording, ${seconds} s on screen${speed !== 1 ? ` at ${speed}x` : ''}${clip.note ? `\n${clip.note}` : ''}`}
      {...attributes}
      {...listeners}
      aria-label={`Shot ${place}: ${words || file}, ${seconds} seconds${clip.muted ? ', camera audio muted' : ''}`}
      aria-pressed={selected}
    >
      <div className="clip-name"><span>{file.replace(/\.[^.]+$/, '')}</span>{speed !== 1 ? <b>{speed}x</b> : null}</div>
      <ClipFilm project={project} clip={clip} fps={fps} pps={pps} media={media} />
      <ClipWave project={project} media={media} clip={clip} fps={fps} pps={pps} onPress={onAudio} />
      <div className="handle l" onPointerDown={startTrim('in')} />
      <div className="handle r" onPointerDown={startTrim('out')} />
    </div>
  );
};

type TrackProps = Pick<Props, 'edit' | 'mediaBySrc' | 'project' | 'selection' | 'playerMuted' | 'flash' | 'onSelect'
  | 'onAudio' | 'onSeek' | 'update' | 'endGroup' | 'onAddFootage' | 'onGesture'> & {pps: number; setMoved: (message: string) => void};

// The playhead moves every frame. The sortable shots only need to change when their own inputs do.
const ClipTrack = React.memo(function ClipTrack({
  edit, pps, mediaBySrc, project, selection, playerMuted, flash, onSelect, onAudio, onSeek,
  update, endGroup, onAddFootage, onGesture, setMoved,
}: TrackProps) {
  const fps = edit.fps;
  const onMain = selection?.kind === 'clip' ? 'on' : '';
  const sensors = useSensors(useSensor(ClipSensor, {activationConstraint: {distance: 6}}));
  const labels = useMemo(() => {
    const first = new Map<string, TextItem>();
    for (const text of edit.texts) {
      if (!isClipText(text)) continue;
      const previous = first.get(text.clip!);
      if (!previous || (previous.kind !== 'label' && text.kind === 'label')) first.set(text.clip!, text);
    }
    return new Map([...first].map(([id, text]) => [id, plainName(text)]));
  }, [edit.texts]);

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

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={{screenReaderInstructions: SHOT_KEYS}}>
      <SortableContext items={edit.clips.map((c) => c.id)} strategy={horizontalListSortingStrategy}>
        <div className={`track ${onMain} ${edit.clips.length ? '' : 'empty'} ${playerMuted ? 'off' : ''}`} style={{paddingLeft: PAD}}>
          {edit.clips.map((c, i) => (
            <ClipBlock
              key={c.id}
              clip={c}
              place={`${i + 1} of ${edit.clips.length}`}
              words={labels.get(c.id) ?? ''}
              fps={fps}
              pps={pps}
              media={mediaBySrc[c.src]}
              project={project}
              selected={selection?.kind === 'clip' && selection.id === c.id}
              flash={flash.has(c.id)}
              onSelect={(keepFocus) => selectShot(c.id, keepFocus)}
              onAudio={() => {
                onSelect({kind: 'clip', id: c.id});
                onAudio();
              }}
              onKeyDown={onShotKey(c.id)}
              update={update}
              endGroup={endGroup}
              onGesture={onGesture}
            />
          ))}
          <button className="track-add" onClick={(e) => { e.stopPropagation(); onAddFootage(); }} title="Add footage" aria-label="Add footage"><IconPlus size={18} /></button>
        </div>
      </SortableContext>
    </DndContext>
  );
});

export const Timeline: React.FC<Props> = ({fitOnOpen, leadingTools, trailingTools, onAddCaption, playerMuted,
  edit, mediaBySrc, project, selection, cut, allCuts, onCut, frame, onMotion, onJump, onSelect, onAudio, onSeek, update,
  endGroup, onType, onComment, onAddFootage, onGesture, flash, onSplit, onDelete, canDelete, onDuplicate, open, onOpen}) => {
  const texts = useTextRows(edit);
  const motion = useMemo(() => {
    const items = sceneSpans(edit);
    const rows = laneRows(items.map(({scene,from,len})=>({id:scene.id,from,len})));
    return {items,rows,count:1 + Math.max(-1,...rows.values())};
  },[edit]);
  const comments = useMemo(() => commentsInOrder(edit), [edit]);
  const sounds = useSoundRows(edit);
  const [pps, setPps] = useState(70); // pixels per second
  const initialFit = useRef(fitOnOpen);
  const [snap, setSnap] = useState(loadTextSnap);
  const [guide, setGuide] = useState<number | null>(null); // the frame a dragged text or sound is snapped to
  const toggleSnap = (): void => {
    setSnap(!snap);
    saveTextSnap(!snap);
  };
  // Enter and Space press the switch when it has the keyboard: the editor would type in the text or play.
  const keepPressKeys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
  };
  const scroller = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  // The width the tracks show in, right of their names (whose own width is the stylesheet's).
  const [viewW, setViewW] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    const names = corner.current;
    if (!el || !names) return;
    const ro = new ResizeObserver(() => setViewW(Math.max(0, el.clientWidth - names.offsetWidth)));
    ro.observe(el);
    ro.observe(names);
    return () => ro.disconnect();
  }, []);
  // A drag (trim or lane) that ends off its block sends its click to the timeline: that click must not
  // deselect what was just dragged.
  const dragging = useRef(false);
  const dragEnded = useRef(0);
  const gesture = React.useCallback((on: boolean) => {
    dragging.current = on;
    if (!on) dragEnded.current = performance.now();
    onGesture(on);
  }, [onGesture]);
  const fps = edit.fps;
  const total = totalFrames(edit);
  const secs = total / fps;
  const widthPx = (total / fps) * pps + PAD * 2 + 200;
  // A seek from chat or the preview can land well beyond the visible timeline.
  const scrubbing = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || scrubbing.current || dragging.current) return;
    // Fit short desktop cuts once. Trimming and resizing must not change the time scale under the pointer.
    if (viewW > 0 && initialFit.current) {
      initialFit.current = false;
      const scale = secs > 0 ? Math.floor(fitScale(viewW, secs)) : 0;
      if (scale >= ZOOM_MIN) {
        setPps(Math.min(scale, ZOOM_MAX));
        return;
      }
    }
    const x = PAD + frame * pps / fps;
    if (viewW > 0 && (x < el.scrollLeft || x > el.scrollLeft + viewW - 2)) {
      el.scrollLeft = Math.max(0, x - viewW * 0.25);
    }
  }, [frame, pps, fps, viewW, secs]);

  const [moved, setMoved] = useState(''); // read out after a move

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

  // At most about 2000 named times: a doc whose clips run for days (an out or a speed written by hand) still
  // draws a ruler instead of hanging the page. (None for a length that isn't a number.)
  const [named, parts] = STEPS.find(([s]) => s * pps >= 112) ?? STEPS[STEPS.length - 1];
  let step: number = named;
  while (secs / step > 2000) step *= 10;
  const ticks: number[] = [];
  const shown = Math.max(secs, (viewW - PAD) / pps); // NaN stays NaN: no ticks
  for (let i = 0; i <= shown / step; i++) ticks.push(i * step);

  const zoomTo = (v: number) => setPps(Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v))));
  const fit = () => {
    if (viewW > 0 && secs > 0) zoomTo(fitScale(viewW, secs));
  };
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

  const selectedRow = selection?.kind === 'text' ? texts.row.get(selection.id) : undefined;
  const soundRow = selection?.kind === 'sound' ? sounds.row.get(selection.id) : undefined;
  const onMain = selection?.kind === 'clip' ? 'on' : '';
  // Snapping and click-to-seek read the live frame at the gesture, even during playback.
  const playhead = useRef(frame);
  useLayoutEffect(() => { playhead.current = frame; }, [frame]);
  const lane = {edit, pps, pad: PAD, selection, playhead, onSelect, update, endGroup, onGesture: gesture, snap, onGuide: setGuide, flash};
  return (
    <section className="timeline" ref={panel} aria-label="Timeline">
      <TimelineSplitter target={panel} />
      <div className="tl-bar">
        {leadingTools}
        <div className="tl-tools">
          <button className="icon-btn" onClick={onSplit} disabled={!edit.clips.length} title="Split the clip at the playhead (S)" aria-label="Split"><IconSplit size={18} /></button>
          <button className="icon-btn" onClick={onDuplicate} disabled={!selection} title="Duplicate the selection (⌘D)" aria-label="Duplicate"><IconCopy size={18} /></button>
          <button className="icon-btn" onClick={onDelete} disabled={!canDelete} title="Delete the selection (⌫); a clip takes its texts and sounds with it" aria-label="Delete"><IconTrash size={18} /></button>
          {onAddCaption && <button className="tb-btn tl-add-text" onClick={onAddCaption} disabled={!hasContent(edit)}
            title="Add text at the playhead (T)" aria-label="Add text"><IconText size={17}/><span>Add text</span></button>}
        </div>
        <div className="spacer" />
        <button
          className={`icon-btn tl-snap ${snap ? 'on' : ''}`}
          onClick={toggleSnap}
          onKeyDown={keepPressKeys}
          aria-pressed={snap}
          title="Snap dragged texts and sounds to cuts, the playhead and each other (hold ⌥ or Alt to move freely)"
          aria-label="Snap texts and sounds"
        >
          <IconMagnet size={18} />
        </button>
        <span className="tl-sep" />
        <div className="tl-zoom">
          <button className="icon-btn" onClick={() => zoomTo(pps / 1.25)} disabled={pps <= ZOOM_MIN} title="Zoom out" aria-label="Zoom out"><IconZoomOut size={18} /></button>
          <input type="range" min={ZOOM_MIN} max={ZOOM_MAX} value={pps} style={{'--at': (pps - ZOOM_MIN) / (ZOOM_MAX - ZOOM_MIN)} as React.CSSProperties} onChange={(e) => setPps(Number(e.target.value))} title="Zoom" aria-label="Zoom" />
          <button className="icon-btn" onClick={() => zoomTo(pps * 1.25)} disabled={pps >= ZOOM_MAX} title="Zoom in" aria-label="Zoom in"><IconZoomIn size={18} /></button>
          <button className="icon-btn" onClick={fit} title="Fit the whole video" aria-label="Fit"><IconFit size={18} /></button>
        </div>
        {trailingTools}
        <button className="icon-btn tl-ghost tl-size" onClick={() => onOpen(!open)} aria-expanded={open} title={open ? 'Hide the tracks' : 'Show the tracks'} aria-label={open ? 'Hide timeline' : 'Show timeline'}>
          <IconChevron size={18} />
        </button>
      </div>
      <div className="tl-scroll" ref={scroller} onClick={() => performance.now() - dragEnded.current > 300 && onSelect(null)}>
        <div className="tl-grid" style={{gridTemplateColumns: `auto minmax(${widthPx}px, 1fr)`}}>
          <div className="tl-corner" ref={corner} />
          <div className="ruler" title="Click to jump to a frame or drag to scrub through the video" onPointerDown={scrub} onClick={(e) => e.stopPropagation()} style={{'--tick': `${(step * pps) / parts}px`, '--pad': `${PAD}px`} as React.CSSProperties}>
            {ticks.map((s) => (
              <div key={s} className="tick" style={{left: PAD + s * pps}}><span>{rulerLabel(s)}</span></div>
            ))}
            <CommentMarks comments={comments} x={(at) => PAD + (at / fps) * pps} onOpen={onComment} />
            <div className="playhead-tab" style={{left: PAD + (frame / fps) * pps}} />
          </div>
          <div className="tl-heads">
            {texts.names.map((name, r) => (
              <div key={r} className={`tl-head ${r === selectedRow ? 'on' : ''}`}>{name.startsWith('Captions') ? <IconCaptions /> : name.startsWith('Overlays') ? <IconOverlays /> : <IconText />}<span>{name}</span></div>
            ))}
          </div>
          <TextLane {...lane} rows={texts} selectedRow={selectedRow} onSeek={onSeek} onType={onType} />
          {motion.count > 0 && <>
            <div className="tl-heads tl-motion-head">
              {Array.from({length:motion.count},(_,index)=><div key={index} className="tl-head">
                <IconOverlays/><span>{index ? 'Motion '+(index+1) : 'Motion'}</span>
              </div>)}
            </div>
            <div className="tl-motion" style={{height:38*motion.count}}>{
              motion.items.map(({scene,from,len},index) => <button key={scene.id} type="button"
                aria-label={'Shot '+(index+1)+' · '+scene.name} data-scene-id={scene.id} aria-current={frame >= from && frame < from+len}
                style={{left:PAD+from*pps/fps,top:4+38*(motion.rows.get(scene.id)??0),width:Math.max(2,len*pps/fps-1)}}
                title={scene.name+' · '+len+' frames'+(scene.locked?' · locked':'')+(onMotion?' · Click to edit':'')}
                onClick={event=>{event.stopPropagation();onJump(from);onMotion?.(scene.id);}}>
                {scene.locked?'▣ ':''}{len*pps/fps>=48 ? scene.name : index+1}
              </button>)
            }</div>
          </>}
          {edit.clips.some(clip => clip.visuals?.length) && <>
            <div className="tl-heads tl-visual-head"><div className="tl-head"><IconOverlays/><span>Visuals</span></div></div>
            <div className="tl-visuals">{clipSpans(edit).flatMap(({clip,from,len}) => clip.visuals?.map(item =>
              item.from >= len ? null : <button key={clip.id + ':' + item.from} data-kind={item.kind}
                style={{left:PAD + (from+item.from)*pps/fps,width:Math.min(item.frames,len-item.from)*pps/fps}}
                title="Select this moment, then use Studio → Script to edit it"
                onClick={event => {event.stopPropagation();onJump(from+item.from);}}>
                {{punch:'Punch-in',screen:'Screen',broll:'B-roll'}[item.kind]}
              </button>) ?? [])}</div>
          </>}
          <div className={`tl-head tl-head-main ${onMain}`}>
            <IconClip /><span>Main</span>
            <button className={`tl-mute ${nMuted ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); muteAll(); }} disabled={!edit.clips.length} aria-pressed={allMuted ? true : nMuted ? 'mixed' : false} title={muteTitle} aria-label={allMuted ? 'Unmute clips' : 'Mute all clips'}>
              {allMuted ? <IconMute /> : <IconVolume />}
            </button>
          </div>
          <ClipTrack {...{edit, pps, mediaBySrc, project, selection, playerMuted, flash, onSelect, onAudio, onSeek,
            update, endGroup, onAddFootage, setMoved}} onGesture={gesture} />
          <div className="cuts">
            {clipSpans(edit).slice(1).map(({clip, index, from, len}) => {
              const type = clip.transition?.type;
              const small = (Math.min(len, clipFrames(edit.clips[index - 1], fps)) / fps) * pps < 32;
              if (!type && (!allCuts || small)) return null;
              const name = type ? transitionName(type) : 'Add a transition';
              return (
                <button
                  key={clip.id}
                  type="button"
                  className={`cut-mark ${type ? '' : 'plain'} ${small ? 'small' : ''} ${cut === clip.id ? 'on' : ''}`}
                  data-cut-id={clip.id}
                  style={{left: PAD + (from / fps) * pps}}
                  title={`${name}, shot ${index} → ${index + 1}`}
                  aria-label={`${name}, shot ${index} to ${index + 1}`}
                  aria-pressed={cut === clip.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCut(clip.id);
                  }}
                >
                  {type ? <IconTransition size={12} /> : <IconPlus size={11} />}
                </button>
              );
            })}
          </div>
          {sounds.names.length ? (
            <div className="tl-heads tl-heads-sound">
              {sounds.names.map((name, r) => <div key={r} className={`tl-head ${r === soundRow ? 'on' : ''}`}><IconSounds /><span>{name}</span></div>)}
            </div>
          ) : null}
          <SoundLane {...lane} project={project} rows={sounds} selectedRow={soundRow} />
          <div className="tl-head-fill" />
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
