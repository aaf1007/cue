// "Save this frame": downloads the frame under the playhead as a full-size PNG. The server draws it from the saved
// cut with the composition the MP4 uses (server/frameExport.ts), so no guides or selection.
import {useEffect, useRef, useState} from 'react';

export type FrameCut = {frame: number; base: string}; // base: the hash of the saved cut the frame is from

type Props = {
  project: string;
  capture: () => Promise<FrameCut | null>; // null: the creator changed their mind
  notify: (message: string, ms?: number, warn?: boolean) => void;
};

export async function fetchFrame(project: string, {frame, base, withoutText}: FrameCut & {withoutText?:boolean}, signal: AbortSignal): Promise<Blob> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch(`/api/project/${encodeURIComponent(project)}/frame`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Base-Hash': base},
      body: JSON.stringify({frame, withoutText}),
      signal,
    }).catch(() => {
      throw new Error('Studio isn’t answering. Check that it is running, then try again.');
    });
    // A just-closed cover picker may still be finishing its last render.
    if (withoutText && response.status === 429 && Date.now() < deadline) {
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 400));
      continue;
    }
    if (!response.ok) {
      const failure: {error?: string} = await response.json().catch(() => ({}));
      throw new Error(failure.error || `The frame could not be saved (${response.status}).`);
    }
    return response.blob();
  }
}

export function download(png: Blob, name: string): void {
  const url = URL.createObjectURL(png);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000); // some browsers read the file after the click returns
}

// status: the last thing it said, to be read out.
export function useFrameExport({project, capture, notify}: Props): {busy: boolean; status: string; saveFrame: () => Promise<void>} {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const request = useRef<AbortController | null>(null);

  // Leaving the project drops a frame still on its way.
  useEffect(() => () => request.current?.abort(), []);

  const say = (message: string, ms: number, warn = false): void => {
    setStatus(message);
    notify(message, ms, warn);
  };
  const saveFrame = async (): Promise<void> => {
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
  return {busy, status, saveFrame};
}
