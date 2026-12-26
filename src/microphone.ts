// Recording from the microphone. The browser asks the creator the first time.
import {useCallback, useEffect, useRef, useState} from 'react';

const TYPE = 'audio/webm;codecs=opus';

function why(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return 'The browser blocks the microphone here. Allow it beside the address, then try again.';
  if (name === 'NotFoundError') return 'No microphone was found.';
  if (name === 'NotReadableError') return 'The microphone can’t be opened. Another app may be using it.';
  return error instanceof Error ? error.message : String(error);
}

export type Microphone = {
  state: 'idle' | 'opening' | 'open';
  error: string;
  open: () => Promise<boolean>; // asks for it; false when it can't be had, or was closed meanwhile
  record: () => Promise<void>; // resolves as the recording begins
  stop: () => Promise<Blob | null>; // the recording, and the microphone closed
  close: () => void;
  level: () => number; // how loud it is right now, 0 to 1
};

export function useMicrophone(): Microphone {
  const [state, setState] = useState<Microphone['state']>('idle');
  const [error, setError] = useState('');
  const now = useRef<{stream: MediaStream; audio: AudioContext; meter: AnalyserNode; recorder?: MediaRecorder; parts: Blob[]} | null>(null);
  const asked = useRef(0);

  const close = useCallback(() => {
    asked.current++;
    const mic = now.current;
    now.current = null;
    if (mic) {
      if (mic.recorder?.state === 'recording') mic.recorder.stop();
      mic.stream.getTracks().forEach((track) => track.stop());
      void mic.audio.close();
    }
    setState('idle');
  }, []);
  useEffect(() => close, [close]);

  const open = useCallback(async (): Promise<boolean> => {
    close();
    const ask = ++asked.current;
    setError('');
    setState('opening');
    try {
      if (!navigator.mediaDevices || !MediaRecorder.isTypeSupported(TYPE)) throw new Error('This browser can’t record. Open Studio in Chrome.');
      const stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: false, noiseSuppression: true, autoGainControl: true}});
      if (ask !== asked.current) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      const audio = new AudioContext();
      const meter = audio.createAnalyser();
      meter.fftSize = 512;
      audio.createMediaStreamSource(stream).connect(meter);
      now.current = {stream, audio, meter, parts: []};
      setState('open');
      return true;
    } catch (failure) {
      if (ask === asked.current) {
        setError(why(failure));
        setState('idle');
      }
      return false;
    }
  }, [close]);

  const record = useCallback((): Promise<void> => {
    const mic = now.current;
    if (!mic) return Promise.reject(new Error('The microphone is closed.'));
    const recorder = (mic.recorder = new MediaRecorder(mic.stream, {mimeType: TYPE, audioBitsPerSecond: 128_000}));
    recorder.ondataavailable = ({data}) => data.size && mic.parts.push(data);
    return new Promise((resolve, reject) => {
      recorder.onstart = () => resolve();
      recorder.onerror = () => reject(new Error('The recording stopped.'));
      recorder.start();
    });
  }, []);

  const stop = useCallback(async (): Promise<Blob | null> => {
    const mic = now.current;
    const recorder = mic?.recorder;
    if (mic && recorder?.state === 'recording') {
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        recorder.stop();
      });
    }
    if (mic === now.current) close();
    return mic?.parts.length ? new Blob(mic.parts, {type: TYPE}) : null;
  }, [close]);

  const samples = useRef(new Float32Array(512));
  const level = useCallback((): number => {
    if (!now.current) return 0;
    now.current.meter.getFloatTimeDomainData(samples.current);
    const loud = Math.sqrt(samples.current.reduce((sum, x) => sum + x * x, 0) / samples.current.length);
    return Math.min(1, Math.max(0, 1 + Math.log10(loud + 1e-6) / 2.5)); // 50 dB from nothing to full
  }, []);
  return {state, error, open, record, stop, close, level};
}
