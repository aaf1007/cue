// The library's sound effects: Studio's own and the imported ones in the cut. A press plays one, + puts it at the playhead.
import React, {useEffect, useRef, useState} from 'react';
import {isStudioSound, soundName, soundSeconds, type SoundFile} from '../../shared/sounds.ts';
import {hasContent, SOUND_NAMES, type EditDoc} from '../../shared/types.ts';
import {soundUrl} from '../api.ts';
import {PEAKS, usePeaks} from '../soundPeaks.ts';
import {IconPlay, IconPlus, IconStop} from './icons.tsx';
import type {AudioImport} from './SoundtrackPanel.tsx';
import {VoiceRecorder, type PlayUnder} from './VoiceRecorder.tsx';
import {ReadAloud} from './ReadAloud.tsx';
import '../sounds.css';
import '../voice.css';

const BARS = 15; // across a tile

// How loud each part of a sound is, against its loudest.
function barsOf(peaks: Uint8Array): number[] {
  const each = peaks.length / BARS;
  const loudest = (from: number, to: number): number => {
    let max = 0;
    for (let i = Math.floor(from); i < to && i < peaks.length; i++) max = Math.max(max, peaks[i]);
    return max && 10 ** ((1 - max / 255) * (PEAKS.floorDb / 20));
  };
  const all = Array.from({length: BARS}, (_, i) => loudest(i * each, (i + 1) * each));
  const most = Math.max(...all);
  return all.map((one) => (most ? one / most : 0));
}

const Bars: React.FC<{levels: number[]; className?: string}> = ({levels, className = ''}) => (
  <span className={`sound-bars ${className}`} aria-hidden="true">{levels.map((level, i) => <i key={i} style={{'--level': level} as React.CSSProperties} />)}</span>
);

const Tile: React.FC<{project: string; file: SoundFile; playing: boolean; onPlay: () => void; onAdd?: () => void}> = ({project, file, playing, onPlay, onAdd}) => {
  const name = soundName(file);
  const seconds = soundSeconds(file);
  const peaks = usePeaks(soundUrl(project, file.src));
  const levels = React.useMemo(() => (peaks ? barsOf(peaks) : []), [peaks]);
  return (
    <div className={`sound-tile ${playing ? 'on' : ''}`} data-sound={file.src}>
      <button type="button" className="cut-tile" aria-label={`${playing ? 'Stop' : 'Play'} ${name}`} title={`${name}, ${seconds.toFixed(seconds < 1 ? 2 : 1)} s`} onClick={onPlay}>
        <span className="cut-face sound-face" style={{'--sound-seconds': `${seconds}s`} as React.CSSProperties}>
          <Bars levels={levels} />
          {playing ? <Bars levels={levels} className="played" /> : null}
          <span className="sound-press">{playing ? <IconStop size={12} /> : <IconPlay size={18} />}</span>
        </span>
        <span className="preset-name">{name}</span>
      </button>
      <button type="button" className="sound-add" aria-label={`Add ${name} at the playhead`} title={onAdd ? 'Add at the playhead' : 'Add a clip first'} disabled={!onAdd} onClick={onAdd}><IconPlus size={14} /></button>
    </div>
  );
};

// Plays a file by itself, one at a time. The same one again stops it.
function useListen(): {playing: string | null; press: (url: string) => void} {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const press = (url: string): void => {
    audio.current?.pause();
    if (playing === url) return setPlaying(null);
    const now = (audio.current = new Audio(url));
    const over = () => audio.current === now && setPlaying(null);
    now.onended = over;
    now.onerror = over;
    setPlaying(url);
    now.play().catch(over); // also when another is pressed before it starts
  };
  return {playing, press};
}

export const SoundsPanel: React.FC<{project: string; edit: EditDoc; imports: AudioImport; under: PlayUnder; onAdd: (file: SoundFile, frame?: number) => void}> = ({project, edit, imports, under, onAdd}) => {
  const picker = useRef<HTMLInputElement>(null);
  const {playing, press} = useListen();
  const empty = !hasContent(edit);
  const imported = new Map((edit.sounds ?? []).filter(({src}) => !isStudioSound(src)).map(({src, name, duration}) => [src, {src, name, duration}]));
  const grid = (files: SoundFile[]) => (
    <div className="cut-grid">
      {files.map((file) => {
        const url = soundUrl(project, file.src);
        return <Tile key={file.src} project={project} file={file} playing={playing === url} onPlay={() => press(url)} onAdd={empty ? undefined : () => onAdd(file)} />;
      })}
    </div>
  );
  return (
    <>
      <input ref={picker} hidden type="file" accept=".mp3,.wav,.m4a" disabled={imports.busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void imports.start(file);
        }} />
      <button type="button" className="big-add" disabled={imports.busy || empty} title={empty ? 'Add a clip first' : 'An MP3, WAV or M4A, added at the playhead'} onClick={() => picker.current?.click()}>
        {imports.busy ? 'Importing…' : 'Import sound'}
      </button>
      {imports.error ? <p role="alert" className="bin-error">{imports.error}</p> : null}
      <div className="voice-ways">
        <VoiceRecorder project={project} empty={empty} under={under} taken={[...imported.values()].filter(({name}) => name?.startsWith('Voiceover ')).length} onAdd={onAdd} />
        <ReadAloud project={project} empty={empty} onAdd={(file) => onAdd(file)} />
      </div>
      {imported.size ? (
        <>
          <h3>In this cut</h3>
          {grid([...imported.values()])}
        </>
      ) : null}
      <h3>Built in</h3>
      {grid(SOUND_NAMES.map((src) => ({src})))}
    </>
  );
};
