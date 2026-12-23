// Records a voiceover while the cut plays without its sound, from the playhead on (Sounds, in the library).
import React, {useEffect, useRef, useState} from 'react';
import type {SoundFile} from '../../shared/sounds.ts';
import {sendFile} from '../api.ts';
import {useMicrophone} from '../microphone.ts';
import {IconMic, IconStop} from './icons.tsx';

// Plays the cut without its sound from the playhead and gives back the frame it starts on; and puts it back as it was.
export type PlayUnder = {start: () => number; stop: () => void};

const COUNT = 3; // seconds before it starts

export const VoiceRecorder: React.FC<{project: string; empty: boolean; under: PlayUnder; taken: number; onAdd: (file: SoundFile, frame: number) => void}> = ({project, empty, under, taken, onAdd}) => {
  const mic = useMicrophone();
  const [count, setCount] = useState(0);
  const [seconds, setSeconds] = useState<number | null>(null); // of recording
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const from = useRef(0);
  const take = useRef(0);
  const meter = useRef<HTMLSpanElement>(null);
  const recording = seconds !== null;

  // Another tab, or another project: what was being recorded goes.
  const playUnder = useRef(under);
  playUnder.current = under;
  useEffect(() => () => {
    if (take.current > 0) playUnder.current.stop();
    take.current = -1;
  }, []);
  useEffect(() => {
    if (mic.state !== 'open') return;
    let raf = requestAnimationFrame(function tick() {
      meter.current?.style.setProperty('--level', mic.level().toFixed(3));
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [mic.state, mic.level]);
  useEffect(() => {
    if (!recording) return;
    const began = performance.now();
    const timer = setInterval(() => setSeconds((performance.now() - began) / 1000), 200);
    return () => clearInterval(timer);
  }, [recording]);

  const cancel = () => {
    take.current = 0;
    mic.close();
    setCount(0);
  };
  const start = async () => {
    setError('');
    const mine = Date.now();
    if (!(await mic.open()) || take.current < 0) return;
    take.current = mine;
    for (let left = COUNT; left > 0; left--) {
      setCount(left);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (take.current !== mine) return;
    }
    setCount(0);
    try {
      await mic.record();
      from.current = under.start();
      setSeconds(0);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      cancel();
    }
  };
  const finish = async () => {
    take.current = 0;
    under.stop();
    setSeconds(null);
    setBusy(true);
    try {
      const said = await mic.stop();
      if (!said) throw new Error('Nothing was recorded. Check the microphone and try again.');
      onAdd(await sendFile<SoundFile>(`/api/project/${encodeURIComponent(project)}/voice?name=${encodeURIComponent(`Voiceover ${taken + 1}.webm`)}`, said), from.current);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };

  return (
    <>
      {mic.state === 'open' ? (
        <div className="voice-take" data-voice={recording ? 'recording' : 'counting'}>
          <span className="voice-dot" />
          <b role="status">{count ? `Starting in ${count}` : recording ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : 'Ready'}</b>
          <span className="voice-meter" ref={meter} aria-hidden="true" />
          {recording ? <button type="button" className="primary" onClick={() => void finish()}><IconStop size={12} />Stop</button> : <button type="button" onClick={cancel}>Cancel</button>}
        </div>
      ) : (
        <button type="button" className="big-add" disabled={empty || busy || mic.state === 'opening'} onClick={() => void start()}
          title={empty ? 'Add a clip first' : 'The cut plays without its sound from the playhead while you talk'}>
          <IconMic />{busy ? 'Adding…' : mic.state === 'opening' ? 'Asking for the microphone…' : 'Record voiceover'}
        </button>
      )}
      {error || mic.error ? <p role="alert" className="bin-error">{error || mic.error}</p> : null}
    </>
  );
};
