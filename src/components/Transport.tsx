import React, {useEffect, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {IconFullscreen, IconMute, IconPause, IconPlay, IconVolume} from './icons.tsx';

// The Player's own controls are off (a click on the video selects text), so this is the transport under
// the player: timecode, play/pause, frame size, mute, full screen.
const two = (n: number) => String(n).padStart(2, '0');
// hours:minutes:seconds:frames, always four groups, so 30 s never reads as 30 minutes.
export const timecode = (frame: number, fps: number) => {
  const f = Math.max(0, Math.floor(frame));
  const s = Math.floor(f / fps);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, Math.floor(f % fps)].map(two);
};

const Timecode: React.FC<{frame: number; fps: number}> = ({frame, fps}) => {
  const [h, m, s, f] = timecode(frame, fps);
  return (
    <>
      {h}:{m}:{s}
      <span className="tp-frames">:{f}</span>
    </>
  );
};

// The frame's shape as a ratio, 1080×1920 → 9:16.
const ratioOf = (w: number, h: number) => {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = w > 0 && h > 0 ? gcd(Math.round(w), Math.round(h)) : 0;
  return g ? `${Math.round(w) / g}:${Math.round(h) / g}` : `${w}×${h}`;
};

export const Transport: React.FC<{player: PlayerRef | null; onToggle: () => void; frame: number; duration: number; fps: number; playing: boolean; width: number; height: number}> = ({player, onToggle, frame, duration, fps, playing, width, height}) => {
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
        <span className="tp-time" title="hours:minutes:seconds:frames">
          <b><Timecode frame={frame} fps={fps} /></b>
          <span className="tp-total"> / <Timecode frame={duration} fps={fps} /></span>
        </span>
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
