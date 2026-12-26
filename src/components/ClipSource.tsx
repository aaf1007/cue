// The clip panel's source controls: which recording a shot plays, the part of it on a strip, and a one-frame slip.
import React, {useLayoutEffect, useRef, useState} from 'react';
import {clipSpans} from '../../shared/texts.ts';
import {clipSpeed, type Clip, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {InvalidSourceRange, replaceSource, slippedIn, slipSource, trimEdge} from '../mediaEdit.ts';
import {releaseFocus} from '../util.ts';
import type {Update} from './EditView.tsx';
import {ClipFilm, SourcePoster} from './TimelineMedia.tsx';
import {IconSwap} from './icons.tsx';

type PickerProps = {project: string; clip: Clip; media: MediaInfo[]; update: Update};

export function SourcePicker({project, clip, media, update}: PickerProps): React.ReactElement {
  const [refused, setRefused] = useState<{clip: Clip; reason: string} | null>(null);
  const [swappedTo, setSwappedTo] = useState('');
  const replace = (src: string): void => {
    const recording = media.find(item => item.src === src);
    if (!recording) return;
    try {
      update(edit => replaceSource(edit, clip.id, recording));
      setRefused(null);
      setSwappedTo(src);
    } catch (error) {
      if (!(error instanceof InvalidSourceRange)) throw error;
      setRefused({clip, reason: error.message});
    }
  };
  // A refusal shows until the shot changes; the mask check stays while the new recording does.
  const messages: string[] = [];
  if (refused?.clip === clip) messages.push(`${refused.reason} The shot is unchanged.`);
  if (swappedTo === clip.src && clip.blur?.length) {
    messages.push('New recording, same blur boxes. Play the shot and check they still hide everything private.');
  }
  const name = clip.src.replace(/^raw\//, '');
  return (
    <>
      <div className="src-card" title="Play another recording in this shot">
        <SourcePoster project={project} src={clip.src} at={clip.in} media={media.find(item => item.src === clip.src)}/>
        <b>{name}</b>
        <span aria-hidden="true"><IconSwap/>Replace</span>
        <select aria-label="Source" value={clip.src} onChange={e => replace(e.target.value)}>
          {media.map(item => <option key={item.src} value={item.src}>{item.src.replace(/^raw\//, '')}</option>)}
          {media.some(item => item.src === clip.src) ? null : <option value={clip.src}>{name}</option>}
        </select>
      </div>
      <div role="status" data-source-message>
        {messages.length ? <div className="warnings">{messages.map(text => <div key={text} className="warning">{text}</div>)}</div> : null}
      </div>
    </>
  );
}

type TrimProps = {project: string; edit: EditDoc; clip: Clip; recording: MediaInfo; frame: number; update: Update; endGroup: () => void};

// The recording around the shot, with what the shot plays framed on it: an edge trims, the middle slips.
export function TrimStrip({project, edit, clip, recording, frame, update, endGroup}: TrimProps): React.ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const size = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0));
    size.observe(box.current!);
    return () => size.disconnect();
  }, []);
  // All of a short recording. Of a long one, enough around the shot to work on, which stays put during a drag.
  const [held, setHeld] = useState<{from: number; length: number} | null>(null);
  const length = Math.min(recording.duration, Math.max(3, (clip.out - clip.in) * 4));
  const from = Math.max(0, Math.min(recording.duration - length, (clip.in + clip.out - length) / 2));
  const shown = held ?? {from, length};
  const pps = width / shown.length;
  const start = clipSpans(edit).find(span => span.clip.id === clip.id)?.from ?? 0;
  const at = clip.in + ((frame - start) / edit.fps) * clipSpeed(clip);

  const drag = (part: 'in' | 'out' | 'slip') => (e: React.PointerEvent<HTMLElement>): void => {
    e.stopPropagation();
    if (e.button !== 0 || e.ctrlKey) return;
    e.preventDefault();
    releaseFocus();
    const el = e.currentTarget;
    const x0 = e.clientX;
    const group = `strip:${clip.id}:${part}:${Date.now()}`;
    let moved = false;
    let slipped = 0;
    const move = (ev: PointerEvent): void => {
      const seconds = (ev.clientX - x0) / pps;
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      if (!moved) setHeld(shown);
      moved = true;
      if (part !== 'slip') {
        update(doc => ({...doc, clips: doc.clips.map(item => (item.id === clip.id ? trimEdge(item, part, clip[part] + seconds, recording.duration) : item))}), {group});
        return;
      }
      // Whole frames, as far as the recording goes.
      const first = Math.round(clip.in * edit.fps);
      const last = Math.floor((recording.duration - (clip.out - clip.in)) * edit.fps);
      const to = Math.max(-first, Math.min(last - first, Math.round(seconds * edit.fps)));
      const by = to - slipped;
      if (!by) return;
      slipped = to;
      update(doc => slipSource(doc, clip.id, recording, by), {group});
    };
    const end = (): void => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', end);
      setHeld(null);
      if (moved) endGroup();
    };
    el.setPointerCapture(e.pointerId);
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', end);
  };
  const px = (seconds: number): number => (seconds - shown.from) * pps;
  return (
    <div className="trim" aria-hidden="true">
      <div className="trim-strip" ref={box}>
        {width ? <ClipFilm project={project} clip={{id: clip.id, src: clip.src, in: shown.from, out: shown.from + shown.length}} fps={edit.fps} pps={pps} media={recording}/> : null}
        <i className="trim-out" style={{left: 0, width: Math.max(0, px(clip.in))}}/>
        <i className="trim-out" style={{left: px(clip.out), right: 0}}/>
        <div className="trim-frame" style={{left: px(clip.in), width: Math.max(12, px(clip.out) - px(clip.in))}} onPointerDown={drag('slip')} title="Drag to slip: another part of the recording, same length">
          <i className="l" onPointerDown={drag('in')} title="Drag to trim"/>
          <i className="r" onPointerDown={drag('out')} title="Drag to trim"/>
        </div>
        {at >= clip.in && at < clip.out ? <i className="trim-at" style={{left: px(at)}}/> : null}
      </div>
      <span>{shown.from.toFixed(1)} s</span><span>{(shown.from + shown.length).toFixed(1)} s</span>
    </div>
  );
}

type SlipProps = {clip: Clip; recording?: MediaInfo; fps: number; update: Update};

export function SlipControl({clip, recording, fps, update}: SlipProps): React.ReactElement {
  const canSlip = (by: 1 | -1): boolean => !!recording && slippedIn(clip, recording, fps, by) !== null;
  const slip = (by: 1 | -1): void => {
    if (recording) update(edit => slipSource(edit, clip.id, recording, by));
  };
  const earlier = canSlip(-1);
  const later = canSlip(1);
  const timedMasks = clip.blur?.some(box => box.from != null || box.to != null);
  const note = !recording ? 'Recording not found'
    : !earlier && !later ? 'The whole recording is in use'
    : !earlier ? 'At the start of the recording'
    : !later ? 'At the end of the recording'
    : timedMasks ? 'Timed blur boxes stay on their footage' : '';
  return (
    <>
      <div className="field slip" role="group" aria-label="Slip the source range">
        <span>Slip</span>
        <span className="insp-btns">
        <button type="button" data-slip="earlier" disabled={!earlier} onClick={() => slip(-1)} title="Start and end one frame earlier in the recording, same length">−1 frame</button>
        <button type="button" data-slip="later" disabled={!later} onClick={() => slip(1)} title="Start and end one frame later in the recording, same length">+1 frame</button>
        </span>
      </div>
      <p className="muted small" role="status" data-slip-note>{note}</p>
    </>
  );
}
