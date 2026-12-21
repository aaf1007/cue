import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Clip, MediaInfo} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import type {SourceRange} from '../mediaEdit.ts';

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
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(media.duration);
  const [position, setPosition] = useState(0);
  const [failedSource, setFailed] = useState('');
  const src = mediaUrl(project, media.proxy ?? media.src);
  const failed = failedSource === src;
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
  const mark = (edge: 'in' | 'out') => {
    const at = Math.min(max, video.current?.currentTime ?? position);
    undo.current.push({start, end});
    redo.current = [];
    if (edge === 'in') setStart(Math.max(0, Math.min(at, end - 0.04)));
    else setEnd(Math.min(max, Math.max(at, start + 0.04)));
  };
  const restore = (forward: boolean) => {
    const point = (forward ? redo : undo).current.pop();
    if (!point) return;
    (forward ? undo : redo).current.push({start, end});
    setStart(point.start);
    setEnd(point.end);
  };
  useEffect(() => {
    const el = video.current;
    if (!el?.requestVideoFrameCallback) return;
    let id = 0;
    const inspect = () => {
      if (playingRange.current && el.currentTime >= end) seek(end);
      id = el.requestVideoFrameCallback(inspect);
    };
    id = el.requestVideoFrameCallback(inspect);
    return () => el.cancelVideoFrameCallback(id);
  }, [end, src, failed]);
  return createPortal(
    <dialog className="cut-review source-monitor" ref={dialog} aria-label="Source preview" onCancel={onClose}
      onKeyDown={e => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          restore(e.shiftKey);
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key.toLowerCase() === 'i') mark('in');
        if (e.key.toLowerCase() === 'o') mark('out');
        if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          const v = video.current;
          if (v?.paused) void v.play().catch(error => {if (error.name !== 'AbortError') setFailed(src);});
          else v?.pause();
        }
      }}>
      <div className="review-top"><b>{media.src.replace(/^raw\//, '')}</b><button aria-label="Close source" onClick={onClose}>×</button></div>
      <div className="review-body">
        <div className="review-player">
          {failed ? <div className="source-failed">
            <p>This recording couldn’t play in the browser.</p>
            <button disabled={preparing} onClick={() => media.proxy ? setFailed('') : onPrepare()}>
              {preparing ? 'Preparing preview…' : media.proxy ? 'Retry preview' : 'Prepare a preview copy'}
            </button>
          </div> :
            <video key={src} ref={video} src={src} playsInline controls preload="auto"
              onLoadedMetadata={e => {if (position) e.currentTarget.currentTime = position;}}
              onError={() => setFailed(src)}
              onTimeUpdate={event => {
                const el = event.currentTarget;
                if (playingRange.current && el.currentTime >= end) seek(end);
                else setPosition(el.currentTime);
              }}
              onEnded={() => {playingRange.current = false;}}/>}
        </div>
        <div className="review-meta">
          <b>Select a moment</b>
          <p>Scrub through the recording. Press I to mark the start and O to mark the end.</p>
          <span className="source-time">{position.toFixed(2)} / {max.toFixed(2)} s</span>
          <div className="source-progress"><span style={{left: start / max * 100 + '%', width: (end - start) / max * 100 + '%'}}/></div>
          <input aria-label="Source position" type="range" min={0} max={max} step={0.01} value={position} onChange={e => seek(+e.target.value)}/>
          <div className="source-points">
            <button onClick={() => mark('in')}>In · I</button><button onClick={() => seek(start)}>{start.toFixed(2)} s</button>
            <button onClick={() => mark('out')}>Out · O</button><button onClick={() => seek(end)}>{end.toFixed(2)} s</button>
          </div>
          <button disabled={failed} onClick={() => {
            const el = video.current;
            if (!el) return;
            el.currentTime = start;
            playingRange.current = true;
            void el.play().catch(error => {if (error.name !== 'AbortError') setFailed(src);});
          }}>Play selection</button>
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
