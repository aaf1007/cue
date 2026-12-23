// The stage's camera button: downloads the frame under the playhead as a full-size PNG. The server draws it
// from the saved cut with the composition the MP4 uses (server/frameExport.ts), so no guides or selection.
import React, {useEffect, useRef, useState} from 'react';
import '../frameExport.css';
import {IconCamera} from './icons.tsx';

export type FrameCut = {frame: number; base: string}; // base: the hash of the saved cut the frame is from

type Props = {
  project: string;
  empty: boolean;
  capture: () => Promise<FrameCut | null>; // null: the creator changed their mind
  notify: (message: string, ms?: number, warn?: boolean) => void;
};

async function fetchFrame(project: string, {frame, base}: FrameCut, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(`/api/project/${encodeURIComponent(project)}/frame`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Base-Hash': base},
    body: JSON.stringify({frame}),
    signal,
  }).catch(() => {
    throw new Error('The editor did not answer. Check that it is still running, then try again.');
  });
  if (!response.ok) {
    const failure: {error?: string} = await response.json().catch(() => ({}));
    throw new Error(failure.error || `The frame could not be saved (${response.status}).`);
  }
  return response.blob();
}

function download(png: Blob, name: string): void {
  const url = URL.createObjectURL(png);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000); // some browsers read the file after the click returns
}

export function FrameExport({project, empty, capture, notify}: Props): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const request = useRef<AbortController | null>(null);

  // Leaving the project drops a frame still on its way.
  useEffect(() => () => request.current?.abort(), []);

  const say = (message: string, ms: number, warn = false): void => {
    setStatus(message);
    notify(message, ms, warn);
  };
  const exportFrame = async (): Promise<void> => {
    if (request.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    request.current = controller;
    setBusy(true);
    say('Saving this frame…', 120_000); // up until the result replaces it
    try {
      const cut = await capture();
      if (!cut) return say('Frame not saved', 3000);
      const png = await fetchFrame(project, cut, signal);
      if (signal.aborted) return;
      download(png, `${project}-frame-${cut.frame}.png`);
      say('Frame saved as a PNG', 3000);
    } catch (error) {
      if (!signal.aborted) say(error instanceof Error ? error.message : String(error), 6000, true);
    } finally {
      request.current = null;
      setBusy(false);
    }
  };

  // While it saves, the button is aria-disabled rather than disabled, so it keeps the keyboard's place.
  return (
    <>
      <button type="button" className="icon-btn frame-export" aria-label="Save frame as PNG" disabled={empty} aria-disabled={busy}
        title={empty ? 'Add clips first' : busy ? 'Saving this frame…' : 'Save this frame as a full-size PNG, without guides'}
        onClick={() => void exportFrame()}>
        <IconCamera size={15} />
      </button>
      <span className="frame-export-status" role="status">{status}</span>
    </>
  );
}
