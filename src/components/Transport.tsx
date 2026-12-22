import React, {useEffect, useId, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {parseTimecode, timecode} from '../navigation.ts';
import '../transport.css';
import {IconFullscreen, IconMute, IconPause, IconPlay, IconVolume} from './icons.tsx';

// The Player's own controls are off (a click on the video selects text), so this is the transport under
// the player: timecode, play/pause, frame size, mute, full screen.
const Timecode: React.FC<{frame: number; fps: number}> = ({frame, fps}) => {
  const [h, m, s, f] = timecode(frame, fps);
  return (
    <>
      {h}:{m}:{s}
      <span className="tp-frames">:{f}</span>
    </>
  );
};

// The playhead's time over the video's length. The playhead's time is also a field laid over its own text
// (transport.css): Enter jumps to the time typed; Escape, or leaving the field, drops it and nothing moves.
const TimeJump: React.FC<{frame: number; duration: number; fps: number; disabled: boolean; onSeek: (frame: number) => void}> = ({frame, duration, fps, disabled, onSeek}) => {
  const hintId = useId();
  const [draft, setDraft] = useState<string | null>(null); // null: not being typed in
  const [invalid, setInvalid] = useState(false);
  const now = timecode(frame, fps).join(':');
  const shortSeconds = Number.isInteger(fps) ? '' : ` (${Math.floor(fps) - 1} in some seconds)`;
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') return e.currentTarget.blur();
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const target = parseTimecode(e.currentTarget.value, fps, duration);
    if (target === null) return setInvalid(true);
    onSeek(target);
    e.currentTarget.blur(); // the editor's keys work right after
  };
  // Focus from here, not from the press itself, which would put a caret in place of the selection.
  const onMouseDown = (e: React.MouseEvent<HTMLInputElement>): void => {
    if (e.button !== 0 || document.activeElement === e.currentTarget) return;
    e.preventDefault();
    e.currentTarget.focus();
  };
  return (
    <span className="tp-jump">
      <span className="tp-time" title="hours:minutes:seconds:frames">
        <b>
          <span aria-hidden="true"><Timecode frame={frame} fps={fps} /></span>
          <input
            type="text"
            className="tp-input"
            aria-label="Current time"
            aria-describedby={hintId}
            aria-invalid={invalid}
            title="Click to jump to a time · ↑ ↓ previous / next edit · Home End first / last frame"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            disabled={disabled}
            value={draft ?? now}
            onMouseDown={onMouseDown}
            onFocus={(e) => {
              setDraft(now);
              e.currentTarget.select();
            }}
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => {
              setDraft(null);
              setInvalid(false);
            }}
          />
        </b>
        <span className="tp-total"> / <Timecode frame={duration} fps={fps} /></span>
      </span>
      <span id={hintId} className="tp-hint">
        <span className="tp-error" role="alert">{invalid ? `Not a valid time. In a timecode, seconds go up to 59 and frames up to ${Math.ceil(fps) - 1}${shortSeconds}.` : ''}</span>
        <span>Type HH:MM:SS:FF, MM:SS or seconds (12.5), then press Enter.</span>
        <span>Outside this field: ↑ ↓ previous / next edit, Home / End first / last frame.</span>
      </span>
    </span>
  );
};

// The frame's shape as a ratio, 1080×1920 → 9:16.
const ratioOf = (w: number, h: number) => {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = w > 0 && h > 0 ? gcd(Math.round(w), Math.round(h)) : 0;
  return g ? `${Math.round(w) / g}:${Math.round(h) / g}` : `${w}×${h}`;
};

export const Transport: React.FC<{player: PlayerRef | null; onToggle: () => void; onSeek: (frame: number) => void; frame: number; duration: number; fps: number; playing: boolean; width: number; height: number}> = ({player, onToggle, onSeek, frame, duration, fps, playing, width, height}) => {
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!player) return;
    const fn = () => setMuted(player.isMuted());
    fn();
    player.addEventListener('mutechange', fn);
    return () => player.removeEventListener('mutechange', fn);
  }, [player]);
  return (
    <div className="transport">
      <div className="tp-side">
        <TimeJump frame={frame} duration={duration} fps={fps} disabled={!player} onSeek={onSeek} />
      </div>
      <button className="tp-play" data-play={playing ? 'playing' : 'paused'} disabled={!player} onClick={onToggle} title="Play / pause (Space)" aria-label={playing ? 'Pause' : 'Play'}>
        {playing ? <IconPause size={14} /> : <IconPlay size={14} />}
      </button>
      <div className="tp-side tp-right">
        <span className="tp-ratio" title={`Frame size ${width}×${height}`}>{ratioOf(width, height)}</span>
        <button className="icon-btn tp-mute" disabled={!player} onClick={() => (muted ? player?.unmute() : player?.mute())} title={muted ? 'Unmute the preview' : 'Mute the preview'} aria-label={muted ? 'Unmute' : 'Mute'}>
          {muted ? <IconMute /> : <IconVolume />}
        </button>
        <button className="icon-btn" disabled={!player} onClick={() => player?.requestFullscreen()} title="Full screen preview" aria-label="Full screen">
          <IconFullscreen />
        </button>
      </div>
    </div>
  );
};
