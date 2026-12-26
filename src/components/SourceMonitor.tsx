import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Clip, MediaInfo} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import type {SourceRange} from '../mediaEdit.ts';
import {IconClose, IconLoop, IconPlay, IconToEnd, IconToStart} from './icons.tsx';
import {insideRange, moveEdge, parseSeconds, type RangeEdge} from '../sourceRange.ts';

type TimeFieldProps = {
  label: string;
  value: number;
  max: number;
  onCommit: (seconds: number) => void;
};

// Unlike NumInput, a typed time applies once, on Enter or blur, so it is one undo step and never clamps half
// typed. Until then the field keeps its keys. Escape or ⌘Z drops the typing. After that the shortcuts work again.
function TimeField({label, value, max, onCommit}: TimeFieldProps): React.ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = String(Number(value.toFixed(3)));
  const commit = (): void => {
    setDraft(null);
    if (draft === null || draft === shown) return;
    const seconds = parseSeconds(draft);
    if (seconds !== null) onCommit(seconds);
  };
  return <label><span>{label}</span>
    <input type="number" inputMode="decimal" min={0} max={max} step={0.01} value={draft ?? shown}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onWheel={e => e.currentTarget.blur()} // scroll the panel, don't step the number
      onKeyDown={e => {
        if (draft === null) return;
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        const undoTyping = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z';
        if (e.key !== 'Escape' && !undoTyping) return;
        e.preventDefault();
        setDraft(null);
      }}/>
    <i className="unit">s</i>
  </label>;
}

type Props = {
  project: string;
  media: MediaInfo;
  selected?: Clip;
  onPrepare: () => void;
  preparing: boolean;
  onInsert: (range: SourceRange) => void;
  onClose: () => void;
};

export function SourceMonitor({project, media, selected, onPrepare, preparing, onInsert, onClose}: Props): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [range, setRange] = useState<SourceRange>({start: 0, end: media.duration});
  const {start, end} = range;
  const [note, setNote] = useState('');
  const [loop, setLoop] = useState(false);
  const [position, setPosition] = useState(0);
  const [failedSource, setFailed] = useState('');
  const src = media.protected || media.missing ? null : mediaUrl(project, media);
  const failed = failedSource === src;
  const attachVideo = React.useCallback((element: HTMLVideoElement | null) => {
    video.current = element;
    if (!element) return;
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
      video.current = null;
    };
  }, []);
  const playingRange = useRef(false);
  const undo = useRef<SourceRange[]>([]);
  const redo = useRef<SourceRange[]>([]);
  const max = media.duration;
  const span = selected ? selected.out - selected.in : 0;
  const canReplace = selected && start + span <= max + 0.00001;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const seek = (seconds: number) => {
    if (!video.current) return;
    const time = Math.max(0, Math.min(seconds, max));
    playingRange.current = false;
    video.current.pause();
    video.current.currentTime = time;
    setPosition(time);
  };
  const change = (next: SourceRange, message = ''): void => {
    setNote(message);
    if (next.start === start && next.end === end) return;
    undo.current.push(range);
    redo.current = [];
    setRange(next);
  };
  const mark = (edge: RangeEdge): void => change(moveEdge(range, edge, video.current?.currentTime ?? position, max));
  const typeEdge = (edge: RangeEdge, seconds: number): void => {
    const next = moveEdge(range, edge, seconds, max);
    const [at, name, limit] = edge === 'in' ? [next.start, 'In', 'before Out'] : [next.end, 'Out', 'after In'];
    change(next, at === seconds ? '' : `${name} was set to ${at.toFixed(2)} s. It has to be within the recording and ${limit}.`);
  };
  const restore = (forward: boolean): void => {
    const point = (forward ? redo : undo).current.pop();
    if (!point) return;
    (forward ? undo : redo).current.push(range);
    setRange(point);
    setNote('');
  };
  const play = (el: HTMLVideoElement): void => {
    void el.play().catch((error: Error) => {if (src && error.name !== 'AbortError') setFailed(src);});
  };
  const playSelection = (): void => {
    const el = video.current;
    if (!el) return;
    playingRange.current = true;
    el.currentTime = start;
    setPosition(start);
    play(el);
  };
  // At Out, Play selection stops or goes around again. Looping never restarts a video the creator paused, and a
  // seek still under way is left to onSeeking.
  const finishRange = (el: HTMLVideoElement): boolean => {
    if (!playingRange.current || el.seeking || el.currentTime < end || (loop && el.paused)) return false;
    if (loop) playSelection();
    else seek(end);
    return true;
  };
  useEffect(() => {playingRange.current = false;}, [src, failed]); // a new video element starts paused
  useEffect(() => {
    const el = video.current;
    if (!el?.requestVideoFrameCallback) return;
    let id = 0;
    const inspect = (): void => {
      finishRange(el);
      id = el.requestVideoFrameCallback(inspect);
    };
    id = el.requestVideoFrameCallback(inspect);
    return () => el.cancelVideoFrameCallback(id);
  }, [start, end, loop, src, failed]);
  const onKey = (e: KeyboardEvent | React.KeyboardEvent): void => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      restore(e.shiftKey);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!src) return;
    const letter = e.key.toLowerCase();
    if (letter === 'i' || letter === 'o') {
      e.preventDefault(); // some browsers type letters into a number field
      mark(letter === 'i' ? 'in' : 'out');
    }
    if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      const el = video.current;
      if (el?.paused) play(el);
      else el?.pause();
    }
  };
  // A clicked control gives up focus (focusRelease.ts), which puts the next key on the page behind the dialog.
  // Take it here, before the editor's own shortcuts see it.
  useEffect(() => {
    const onStrayKey = (e: KeyboardEvent): void => {
      if (!dialog.current?.contains(e.target as Node)) onKey(e);
    };
    window.addEventListener('keydown', onStrayKey, true);
    return () => window.removeEventListener('keydown', onStrayKey, true);
  });
  return createPortal(
    <dialog className="cut-review source-monitor" ref={dialog} aria-label="Source preview" onCancel={onClose} onKeyDown={onKey}>
      <div className="review-top"><b>{media.src.replace(/^raw\//, '')}</b><button className="icon-btn" aria-label="Close source" onClick={onClose}><IconClose/></button></div>
      <div className="review-body">
        <div className="review-player">
          {!src ? <p role="status">{media.missing ? 'Recording unavailable.' : 'Protected recording. Preview hidden. You can still enter In and Out times.'}</p>
            : failed ? <div className="source-failed">
            <p>This recording couldn’t play in the browser.</p>
            <button disabled={preparing} onClick={() => media.proxy ? setFailed('') : onPrepare()}>
              {preparing ? 'Preparing preview…' : media.proxy ? 'Retry preview' : 'Prepare a preview copy'}
            </button>
          </div> :
            <video key={src} ref={attachVideo} src={src} playsInline controls preload="auto"
              onLoadedMetadata={e => {if (position) e.currentTarget.currentTime = position;}}
              onError={() => setFailed(src)}
              onTimeUpdate={event => {
                const el = event.currentTarget;
                if (!finishRange(el)) setPosition(el.currentTime);
              }}
              onSeeking={event => {
                const el = event.currentTarget;
                if (el.ended || !insideRange(range, el.currentTime)) playingRange.current = false;
              }}
              onEnded={() => {
                if (loop && playingRange.current) playSelection();
                else playingRange.current = false;
              }}/>}
        </div>
        <div className="review-meta">
          {src && <>
            <div className="source-play">
              <span className="source-time">{position.toFixed(2)} / {max.toFixed(2)} s</span>
              <button disabled={failed} onClick={playSelection}><IconPlay size={14}/>Play selection</button>
              <button className={`icon-btn ${loop ? 'on' : ''}`} aria-pressed={loop} aria-label="Loop selection" title="Loop the selection"
                onClick={() => setLoop(!loop)}><IconLoop/></button>
            </div>
            <div className="source-scrub">
              <span className="source-progress" style={{left: start / max * 100 + '%', width: (end - start) / max * 100 + '%'}}/>
              <input aria-label="Source position" type="range" min={0} max={max} step={0.01} value={position} onChange={e => seek(+e.target.value)}/>
            </div>
            <div className="source-points">
              <button onClick={() => mark('in')}>Set in <kbd>I</kbd></button>
              <button className="icon-btn" title="Go to in" onClick={() => seek(start)}><IconToStart/><span className="unseen">Go to in, {start.toFixed(2)} s</span></button>
              <button onClick={() => mark('out')}>Set out <kbd>O</kbd></button>
              <button className="icon-btn" title="Go to out" onClick={() => seek(end)}><IconToEnd/><span className="unseen">Go to out, {end.toFixed(2)} s</span></button>
            </div>
          </>}
          <div className="source-range">
            <TimeField label="In" value={start} max={max} onCommit={seconds => typeEdge('in', seconds)}/>
            <TimeField label="Out" value={end} max={max} onCommit={seconds => typeEdge('out', seconds)}/>
            <button onClick={() => change({start: 0, end: max})}>Reset</button>
          </div>
          <p className="source-note" role="status">{note}</p>
          <div className="spacer"/>
          <button className="primary" onClick={() => onInsert({start, end})}>Insert {(end - start).toFixed(2)} s</button>
          {selected && <>
            <button disabled={!canReplace} onClick={() => onInsert({start, end: start + span, replace: selected})}>Replace selected clip</button>
            <p>{canReplace ? 'Uses the In point and keeps the existing duration, speed and attached text.' : 'Move In earlier to fit the selected clip.'}
              {selected.blur?.length ? ' Recheck privacy masks on the new shot.' : ''}</p>
          </>}
        </div>
      </div>
    </dialog>, document.body);
}
