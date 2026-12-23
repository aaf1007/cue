// Text to speech (Sounds, in the library): words, a voice and a speed, listened to and then added at the playhead.
import React, {useEffect, useRef, useState} from 'react';
import type {SoundFile} from '../../shared/sounds.ts';
import {SPEECH, VOICES, isVoice, voiceName, type VoiceModel} from '../../shared/voices.ts';
import {api, keepVoice, say} from '../api.ts';
import {read, write} from '../workspace.ts';
import {Num} from './InspectorParts.tsx';
import {IconPlay, IconPlus, IconSpeech, IconStop} from './icons.tsx';

const megabytes = (bytes: number): number => Math.round(bytes / 1e6);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const ReadAloud: React.FC<{project: string; empty: boolean; onAdd: (file: SoundFile) => void}> = ({project, empty, onAdd}) => {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState<VoiceModel | null>(null);
  const [text, setText] = useState('');
  const [voice, setVoice] = useState(() => {
    const last = read('studio.voice');
    return isVoice(last) ? last : VOICES[0].names[0];
  });
  const [speed, setSpeed] = useState(1);
  const [doing, setDoing] = useState<'listen' | 'add' | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const made = useRef<{of: string; sound: Blob} | null>(null); // the last reading, so adding what was heard is at once
  const audio = useRef<HTMLAudioElement | null>(null);
  const work = useRef(new AbortController());
  useEffect(() => {
    work.current = new AbortController();
    return () => {
      work.current.abort();
      audio.current?.pause();
    };
  }, []);

  const waiting = open && (!model || model.state === 'downloading');
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const ask = () => void api.voices().then((next) => live && setModel(next), (failure) => live && setError(message(failure)));
    ask();
    const timer = setInterval(ask, 700);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [waiting]);

  const reading = async (): Promise<Blob> => {
    const words = {text: text.trim(), voice, speed};
    const of = JSON.stringify(words);
    if (made.current?.of !== of) made.current = {of, sound: await say(words, work.current.signal)};
    return made.current.sound;
  };
  const attempt = async (what: 'listen' | 'add', then: (sound: Blob) => Promise<void> | void) => {
    const {signal} = work.current;
    setError('');
    setDoing(what);
    try {
      const sound = await reading();
      if (!signal.aborted) await then(sound);
    } catch (failure) {
      if (!signal.aborted) setError(message(failure));
    }
    if (!signal.aborted) setDoing(null);
  };
  const quiet = () => {
    audio.current?.pause();
    setPlaying(false);
  };
  const listen = () => playing ? quiet() : void attempt('listen', (sound) => {
    const url = URL.createObjectURL(sound);
    const now = (audio.current = new Audio(url));
    now.onended = now.onerror = () => {
      setPlaying(false);
      URL.revokeObjectURL(url);
    };
    setPlaying(true);
    return now.play();
  });
  const add = () => void attempt('add', async (sound) => {
    quiet();
    // Its name in the cut is how the words begin.
    const start = text.trim().replace(/[\s/\\]+/g, ' ');
    onAdd(await keepVoice(project, (start.length > 40 ? start.slice(0, 39).trimEnd() + '…' : start) + '.wav', sound));
  });

  const ready = model?.state === 'ready';
  const nothing = !text.trim();
  return (
    <>
      <button type="button" className={`big-add ${open ? 'on' : ''}`} aria-expanded={open} disabled={empty} title={empty ? 'Add a clip first' : 'Words read aloud by a made-up voice'} onClick={() => setOpen(!open)}>
        <IconSpeech />Text to speech
      </button>
      {open ? (
        <div className="read-aloud" data-read-aloud={model?.state}>
          {ready ? (
            <>
              <textarea rows={4} maxLength={SPEECH.letters} aria-label="What to say" placeholder="What should it say?" value={text} onChange={(event) => setText(event.target.value)} />
              <label className="field">
                <span>Voice</span>
                <select value={voice} onChange={(event) => {
                  setVoice(event.target.value);
                  write('studio.voice', event.target.value);
                }}>
                  {VOICES.map(({group, names}) => <optgroup key={group} label={group}>{names.map((name) => <option key={name} value={name}>{voiceName(name)}</option>)}</optgroup>)}
                </select>
              </label>
              <Num label="Speed" unit="×" field="voiceSpeed" value={speed} step={0.05} min={SPEECH.slowest} max={SPEECH.fastest} slider={{min: SPEECH.slowest, max: SPEECH.fastest, step: 0.05}}
                onChange={(v) => setSpeed(Math.min(SPEECH.fastest, Math.max(SPEECH.slowest, Math.round(v * 100) / 100)))} />
              <div className="insp-btns">
                <button type="button" disabled={nothing || !!doing} onClick={listen}>{playing ? <IconStop size={12} /> : <IconPlay size={12} />}{doing === 'listen' ? 'Making it…' : playing ? 'Stop' : 'Listen'}</button>
                <button type="button" className="primary" disabled={nothing || !!doing} title="Add at the playhead" onClick={add}><IconPlus size={14} />{doing === 'add' ? 'Adding…' : 'Add'}</button>
              </div>
            </>
          ) : model ? (
            <>
              <p className="muted small">The voices run on your Mac. Download them once, {megabytes(model.total)} MB.</p>
              {model.state === 'downloading' ? (
                <div className="voice-load" role="status"><progress value={model.done} max={model.total} aria-label="Downloading the voices" />{megabytes(model.done)} of {megabytes(model.total)} MB</div>
              ) : (
                <button type="button" className="primary" onClick={() => void api.downloadVoices().then(setModel, (failure) => setError(message(failure)))}>Download voices</button>
              )}
            </>
          ) : null}
          {error || model?.error ? <p role="alert" className="bin-error">{error || model?.error}</p> : null}
        </div>
      ) : null}
    </>
  );
};
