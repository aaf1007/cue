// Talk instead of typing, in the chat's message box. Press once to start and again to stop; the words then go in the box.
import React, {useEffect, useRef, useState} from 'react';
import {sendFile} from '../api.ts';
import {useMicrophone} from '../microphone.ts';
import {IconMic, IconStop} from './icons.tsx';

export const Dictate: React.FC<{disabled: boolean; onWords: (text: string) => void; onError: (message: string) => void; onListening: (on: boolean) => void}> = ({disabled, onWords, onError, onListening}) => {
  const mic = useMicrophone();
  const [reading, setReading] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const listening = mic.state === 'open';
  useEffect(() => onListening(listening), [listening]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mic.error) onError(mic.error);
  }, [mic.error]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!listening) return;
    let raf = requestAnimationFrame(function tick() {
      button.current?.style.setProperty('--level', mic.level().toFixed(3));
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [listening, mic.level]);
  const press = async () => {
    if (!listening) {
      if (await mic.open()) await mic.record().catch((error: Error) => onError(error.message));
      return;
    }
    setReading(true);
    try {
      const said = await mic.stop();
      const {text} = said ? await sendFile<{text: string}>('/api/dictate', said) : {text: ''};
      if (text) onWords(text);
      else onError('No words were heard. Check the microphone and try again.');
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
    setReading(false);
  };
  const label = reading ? 'Writing it down…' : listening ? 'Stop and write it down' : 'Dictate';
  return (
    <button ref={button} type="button" className={`chat-dictate ${listening ? 'on' : ''} ${reading ? 'reading' : ''}`} disabled={disabled || reading || mic.state === 'opening'}
      aria-label={label} title={label} aria-pressed={listening} onClick={() => void press()}>
      {listening ? <IconStop /> : <IconMic />}
    </button>
  );
};
