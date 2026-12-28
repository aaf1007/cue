import React, {useEffect, useState} from 'react';
import {IconChevron, IconComment, IconCursor, IconFullscreen, IconMute, IconPause, IconPen, IconPlace, IconPlay, IconVolume} from '../components/icons.tsx';
import {PLAYBACK_RATES} from './preferences.ts';
import {boundRange, previewClock, type FrameRange} from './session.ts';

type Props = {
  frame: number; duration: number; fps: number; muted: boolean; rate: number; playing: boolean;
  range?: FrameRange; enabled: boolean;
  toggle: () => void; jump: (frame: number) => void; setRange: (range?: FrameRange) => void;
  placing: boolean; onComment?: () => void; onFullscreen: () => void;
  onPreview: (change: {muted?: boolean; playbackRate?: number}) => void;
};

export function CutHeader({format, versions, comments, onChat, onComments, onHistory, onDraw}: {
  format: React.ReactNode; versions: boolean; comments: boolean; onComments: () => void; onDraw?: () => void; onChat: () => void; onHistory: () => void;
}): React.ReactElement {
  return <div className="cue-cut-head">
    <button className="cue-pill" aria-expanded={versions} title="Browse saved versions or return to an earlier cut" onClick={onHistory}>Current cut <IconChevron size={14}/></button>
    {comments ? <button className="cue-pill" onClick={onChat}>Back to chat</button> :
      <button className="cue-icon" aria-label="Show comments" title="Review saved comments or leave a note for the whole frame" onClick={onComments}>
        <IconComment size={16}/>
      </button>}
    {format}
    <button className="cue-pill" disabled={!onDraw} onClick={onDraw} title="Draw on this frame and animate the strokes" aria-haspopup="dialog"><IconPen/>Draw</button>
  </div>;
}

export function AgentTransport({frame, duration, fps, muted, rate, playing, range, enabled, toggle,
  jump, setRange, placing, onComment, onFullscreen, onPreview}: Props): React.ReactElement {
  const [start, mark] = useState<number>();
  const last = Math.max(0, duration - 1);
  const at = Math.min(last, frame);
  useEffect(() => { if (!enabled) mark(undefined); }, [duration, enabled]);
  const selected = start === undefined ? range : boundRange(start, at, duration);
  const from = selected ? 100 * selected.from / duration : 0;
  const to = selected ? 100 * selected.to / duration : 0;
  const playLabel = playing ? 'Pause' : 'Play';
  function choose(): void {
    if (start === undefined) {
      mark(at);
      if (playing) toggle();
      setRange(undefined);
    } else {
      setRange(boundRange(start, at, duration));
      mark(undefined);
    }
  }
  return <div className="cue-transport">
    <div className="cue-scrub">
      {selected && <div style={{left:from + '%', width:(to - from) + '%'}}/>}
      <input aria-label="Playhead" title="Click to seek or drag to scrub through the saved cut" type="range" min={0} max={last} step={1} value={at} disabled={!enabled}
        aria-valuetext={previewClock(at,fps) + ', frame ' + at}
        onChange={event => jump(event.target.valueAsNumber)}
        style={{'--played': (last ? 100 * at / last : 0) + '%'} as React.CSSProperties}/>
    </div>
    <div className="cue-playback">
      <button className="cue-icon" aria-label={playLabel} title={playLabel+' the saved cut (Space)'} disabled={!enabled} onClick={toggle}>
        {playing ? <IconPause size={17}/> : <IconPlay size={17}/>}
      </button>
      <span>{previewClock(at, fps)}</span><span className="cue-total">/</span><span className="cue-total">{previewClock(duration, fps)}</span>
      <PreviewSpeed rate={rate} onPreview={onPreview}/>
      <button className="cue-icon" title="Toggle sound during playback only. Export audio stays the same." aria-label={muted ? 'Unmute preview' : 'Mute preview'} onClick={() => onPreview({muted: !muted})}>
        {muted ? <IconMute size={17}/> : <IconVolume size={17}/>}
      </button>
      <button className="cue-icon" aria-label="Full screen" disabled={!enabled} onClick={onFullscreen}><IconFullscreen size={17}/></button>
    </div>
    <div className="cue-range-tools">
      {selected && start === undefined ? <button className="cue-pill" onClick={() => setRange(undefined)} title="Clear range">
        {previewClock(selected.from,fps)}–{previewClock(selected.to,fps)} ×</button> :
        <button aria-pressed={start !== undefined} className="cue-pill" disabled={!enabled} onClick={choose}
          title={start===undefined?'Mark the start of a section to discuss with Cue':'Mark the end and focus chat on this range'}>
          <IconCursor size={16}/>{start === undefined ? 'Select range' : 'Set end here'}</button>}
      {start !== undefined && <button className="cue-pill" onClick={() => mark(undefined)}>Cancel</button>}
      <button className="cue-pill" disabled={!enabled || !onComment} onClick={onComment} aria-pressed={placing}
        aria-label={placing ? 'Cancel comment placement' : undefined}
        title={!onComment ? 'Finish or cancel the open comment first' :
          placing ? 'Click a spot on the video, press Enter for the center or Escape to cancel' :
            'Pause and pick a spot on the video (C). You can also click the picture directly.'}>
        <IconPlace size={16}/>{placing ? 'Click the video ×' : 'Comment here'}
      </button>
    </div>
  </div>;
}

export function PreviewSpeed({rate, onPreview}: Pick<Props, 'rate' | 'onPreview'>): React.ReactElement {
  return <label className="cue-preview-speed" title="Change playback speed here. Export timing stays the same.">{rate}×
    <select aria-label="Preview speed" value={rate} onChange={e => onPreview({playbackRate: Number(e.target.value)})}>
      {PLAYBACK_RATES.map(item => <option value={item} key={item}>{item}×</option>)}
    </select>
  </label>;
}
