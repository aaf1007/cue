// The cut's one music track: its controls (Sounds, in the library), the import of music and sounds, and the alert a preview
// shows when one of the files can't be played.
import React, {useEffect, useId, useRef, useState} from 'react';
import {isStudioSound, playedSounds, soundName} from '../../shared/sounds.ts';
import {audibleSoundtrack, exportedSoundtrack, lastMusicStart, soundtrackClip, type MusicFile} from '../../shared/soundtrack.ts';
import {VOLUME_MAX, clipFrames, totalFrames, type EditDoc, type Soundtrack} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import type {SoundsPart} from '../workspace.ts';
import type {Update} from './EditView.tsx';
import {Check, Num} from './InspectorParts.tsx';
import '../soundtrack.css';

export type AudioImport = {busy: boolean; error: string; start: (file: File) => Promise<void>};

// `use` puts the imported file in the cut. Closing the project stops the upload, and the server then drops the partial file.
export function useAudioImport(project: string, route: 'soundtrack' | 'sounds', use: (file: MusicFile) => void): AudioImport {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => upload.current?.abort(), []);
  const start = async (file: File): Promise<void> => {
    if (upload.current) return;
    const {signal} = (upload.current = new AbortController());
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/project/' + encodeURIComponent(project) + '/' + route + '?name=' + encodeURIComponent(file.name), {
        method: 'POST', body: file, headers: {'Content-Type': 'application/octet-stream'}, signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Import failed.');
      if (!signal.aborted) use(result as MusicFile);
    } catch (failure) {
      if (!signal.aborted) setError(file.name + ' · ' + (failure instanceof Error ? failure.message : String(failure)));
    }
    upload.current = null;
    setBusy(false);
  };
  return {busy, error, start};
}

const clock = (seconds: number): string => {
  const whole = Math.round(seconds);
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
};

// Where the music is heard. Mute silences it everywhere; Include only decides about the MP4.
function status(edit: EditDoc, track: Soundtrack): string {
  if (exportedSoundtrack(edit)) return 'Included: the preview and the MP4 both have this music.';
  if (audibleSoundtrack(edit)) return 'Preview only: the MP4 leaves this music out, so you can add it in Instagram.';
  const [why, fix] = track.muted ? ['Muted', 'Unmute it'] : ['Volume is 0%', 'Turn it up'];
  return why + ': no music in the preview or the MP4.' + (track.includeInExport ? ' ' + fix + ' to include it.' : '');
}

function summary(edit: EditDoc): string {
  const part = soundtrackClip(edit);
  if (!part) return 'Add a clip to hear it under the cut.';
  const rest = (totalFrames(edit) - clipFrames(part, edit.fps)) / edit.fps;
  const range = 'Plays ' + part.in.toFixed(1) + '–' + part.out.toFixed(1) + ' s of the music from the start of the cut';
  return rest > 0 ? range + ', then stops ' + rest.toFixed(1) + ' s before the end.' : range + ' to its end.';
}

type Props = {
  project: string;
  edit: EditDoc;
  update: Update;
  endGroup: () => void;
  music: AudioImport;
};

export function SoundtrackPanel({project, edit, update, endGroup, music}: Props): React.ReactElement {
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const track = edit.soundtrack;
  const part = soundtrackClip(edit);
  const seconds = part ? clipFrames(part, edit.fps) / edit.fps : track?.duration ?? 0; // the longest a fade can be
  // A value back at its default (from the start, full volume, no fade) leaves the field out of the doc.
  const setNumber = (key: 'start' | 'volume' | 'fadeIn' | 'fadeOut', value: number, max: number): void =>
    update(e => {
      if (!e.soundtrack) return e;
      const next = Math.min(max, Math.max(0, Math.round(value * 100) / 100));
      const soundtrack: Soundtrack = {...e.soundtrack, [key]: next === (key === 'volume' ? 1 : 0) ? undefined : next};
      return {...e, soundtrack};
    }, {group: 'soundtrack:' + key});
  const setFlag = (key: 'muted' | 'includeInExport', on: boolean): void =>
    update(e => (e.soundtrack ? {...e, soundtrack: {...e.soundtrack, [key]: on || undefined}} : e));
  const remove = (event: React.MouseEvent): void => {
    update(({soundtrack: _s, ...rest}) => rest);
    if (event.detail === 0) choose.current?.focus(); // pressed from the keyboard, and the button is gone
  };
  return (
    <div data-soundtrack>
      {track ? (
        <div className="music-file">
          <b>{track.name}</b>
          <span className="muted small">{clock(track.duration)}</span>
        </div>
      ) : (
        <p className="muted small">One file under the whole cut, to time your edit. The MP4 leaves it out unless you include it.</p>
      )}
      <input ref={picker} hidden type="file" accept=".mp3,.wav,.m4a" disabled={music.busy}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void music.start(file);
        }} />
      <div className="insp-btns">
        <button ref={choose} type="button" disabled={music.busy} onClick={() => picker.current?.click()}>
          {music.busy ? 'Importing…' : track ? 'Change file' : 'Import music'}
        </button>
        {track ? (
          <button type="button" onClick={remove} aria-label="Remove music from the cut" title="Remove from the cut. The imported copy stays in the project, so Undo brings it back.">Remove</button>
        ) : null}
      </div>
      {music.error ? <p role="alert" className="bin-error">{music.error}</p> : null}
      {track ? (
        <>
          <label className="field check">
            <span>Include music in MP4</span>
            <input type="checkbox" className="switch" checked={!!track.includeInExport} aria-describedby={statusId} onChange={e => setFlag('includeInExport', e.target.checked)} />
          </label>
          <p id={statusId} role="status" className="muted small" data-soundtrack-status>{status(edit, track)}</p>
          <Check label="Mute music" checked={!!track.muted} onChange={on => setFlag('muted', on)} />
          <Num label="Start at" unit="s" field="musicStart" value={track.start ?? 0} step={0.1} min={0} max={lastMusicStart(track.duration)} slider={{min: 0, max: lastMusicStart(track.duration), step: 0.1}} onChange={v => setNumber('start', v, lastMusicStart(track.duration))} onBlur={endGroup} />
          <Num label="Volume" unit="%" field="musicVolume" value={Math.round((track.volume ?? 1) * 100)} step={5} min={0} max={VOLUME_MAX * 100} slider={{min: 0, max: VOLUME_MAX * 100, step: 1}} onChange={v => setNumber('volume', v / 100, VOLUME_MAX)} onBlur={endGroup} />
          <div className="row">
            <Num label="Fade in" unit="s" field="musicFadeIn" value={track.fadeIn ?? 0} step={0.1} min={0} max={seconds} slider={{min: 0, max: Math.min(5, seconds), step: 0.1}} onChange={v => setNumber('fadeIn', v, seconds)} onBlur={endGroup} />
            <Num label="Fade out" unit="s" field="musicFadeOut" value={track.fadeOut ?? 0} step={0.1} min={0} max={seconds} slider={{min: 0, max: Math.min(5, seconds), step: 0.1}} onChange={v => setNumber('fadeOut', v, seconds)} onBlur={endGroup} />
          </div>
          {audibleSoundtrack(edit) ? <p className="muted small" data-soundtrack-summary>{summary(edit)}</p> : null}
        </>
      ) : null}
    </div>
  );
}

// The addresses of these the browser can't play. It is asked for the files themselves: a missing one would otherwise just be
// silence.
function useUnplayable(urls: string[]): ReadonlySet<string> {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const probes = urls.map(url => {
      const probe = new Audio();
      const found = (bad: boolean) => () => setFailed(before => {
        const next = new Set(before);
        return bad ? next.add(url) : next.delete(url) ? next : before;
      });
      probe.preload = 'metadata';
      probe.onloadedmetadata = found(false);
      probe.onerror = found(true);
      probe.src = url;
      return probe;
    });
    return () => probes.forEach(probe => {
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
    });
  }, [urls.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  return failed;
}

// Beside every preview of a cut. `onOpen` shows the library's Sounds, on the part that needs a look.
export function SoundAlert({project, edit, onOpen}: {project: string; edit: EditDoc; onOpen?: (part: SoundsPart) => void}): React.ReactElement | null {
  const track = audibleSoundtrack(edit);
  const sounds = new Map(playedSounds(edit).filter(({sound}) => !isStudioSound(sound.src)).map(({sound}) => [mediaUrl(project, sound.src), soundName(sound)]));
  const music = track ? mediaUrl(project, track.src) : '';
  const failed = useUnplayable([...(music ? [music] : []), ...sounds.keys()]);
  const lost = [...sounds].flatMap(([url, name]) => (failed.has(url) ? ['“' + name + '”'] : []));
  const many = lost.length > 1;
  const next = exportedSoundtrack(edit)
    ? ' To export, choose the file again and include it, or turn off “Include music in MP4”.'
    : ' You can still export: the MP4 doesn’t use it.';
  return (
    <>
      {track && failed.has(music) ? (
        <div className="banner error" role="alert" data-soundtrack-missing>
          <span>This preview has no music: “{track.name}” is missing or can’t be read.{onOpen ? next : ''}</span>
          {onOpen ? <button type="button" onClick={() => onOpen('music')}>Open Sounds</button> : null}
        </div>
      ) : null}
      {lost.length ? (
        <div className="banner error" role="alert" data-sounds-missing>
          <span>This preview plays without {lost.join(', ')}: {many ? 'they are' : 'it is'} missing or can’t be read.{onOpen ? ` To export, take ${many ? 'them' : 'it'} off the timeline. You can import ${many ? 'them' : 'it'} again.` : ''}</span>
          {onOpen ? <button type="button" onClick={() => onOpen('effects')}>Open Sounds</button> : null}
        </div>
      ) : null}
    </>
  );
}
