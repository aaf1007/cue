// The project's pictures, as the library and the properties of one use them.
import {useCallback, useEffect, useRef, useState} from 'react';
import type {FoundPicture, PictureFile, Shape} from '../shared/cards.ts';
import type {TextItem} from '../shared/types.ts';
import {sendFile} from './api.ts';

const address = (project: string, route: string): string => `/api/project/${encodeURIComponent(project)}/${route}`;

// The fields of a picture on the video that come from its file.
export const pictureFields = ({src, ratio, credit, whole}: PictureFile): Partial<TextItem> => ({src, ratio, credit, whole});

async function ask<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, body === undefined ? {signal} : {method: 'POST', body: JSON.stringify(body), headers: {'Content-Type': 'application/json'}, signal});
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error || 'Studio’s server did not answer. Try again.');
  return answer as T;
}
export const importPicture = (project: string, file: File, signal?: AbortSignal): Promise<PictureFile> => sendFile(address(project, 'pictures?name=' + encodeURIComponent(file.name)), file, signal);
export const cutOut = (project: string, src: string, signal?: AbortSignal): Promise<PictureFile & {box?: number[]}> => ask(address(project, 'cut-out?src=' + encodeURIComponent(src)), {}, signal);
const take = (project: string, id: number, signal: AbortSignal): Promise<PictureFile> => ask(address(project, 'pictures/found'), {id}, signal);
const make = (project: string, words: string, shape: Shape, signal: AbortSignal): Promise<PictureFile> => ask(address(project, 'pictures/made'), {words, shape}, signal);

export type Pictures = {
  all: PictureFile[] | null; // null: not read yet
  error: string;
  add: (picture: PictureFile) => void;
};

// The ones the project has, read when `open` and again when the cut shows one it doesn't know.
export function usePictures(project: string, open: boolean, shown: string[]): Pictures {
  const [all, setAll] = useState<PictureFile[] | null>(null);
  const [error, setError] = useState('');
  const missing = shown.filter((src) => !all?.some((one) => one.src === src)).join();
  useEffect(() => {
    if (!open) return;
    const {signal, abort} = watch();
    ask<{pictures: PictureFile[]}>(address(project, 'pictures'), undefined, signal).then(({pictures}) => {
      setAll(pictures);
      setError('');
    }, (failure: Error) => signal.aborted || setError(failure.message));
    return abort;
  }, [project, open, missing]);
  return {all, error, add: useCallback((picture: PictureFile) => setAll((now) => [picture, ...(now ?? []).filter(({src}) => src !== picture.src)]), [])};
}

function watch(): {signal: AbortSignal; abort: () => void} {
  const controller = new AbortController();
  return {signal: controller.signal, abort: () => controller.abort()};
}

// One thing at a time, with what went wrong. It stops when its panel closes.
export function useTask(): {busy: boolean; error: string; run: (task: (signal: AbortSignal) => Promise<void>) => Promise<void>; stop: () => void} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const now = useRef<AbortController | null>(null);
  const stop = useCallback(() => now.current?.abort(), []);
  useEffect(() => stop, [stop]);
  const run = useCallback(async (task: (signal: AbortSignal) => Promise<void>): Promise<void> => {
    if (now.current) return;
    const mine = (now.current = new AbortController());
    setBusy(true);
    setError('');
    try {
      await task(mine.signal);
    } catch (failure) {
      if (!mine.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    }
    now.current = null;
    setBusy(false);
  }, []);
  return {busy, error, run, stop};
}

// A search of Wikimedia Commons, and the picture being fetched from it. Kept while another tab of the library is open.
export type Search = {
  asked: string; // what the results are for
  found: FoundPicture[] | null;
  more?: number;
  busy: boolean;
  taking: number | null;
  error: string;
  look: (words: string) => void;
  lookOn: () => void;
  take: (id: number, use: (picture: PictureFile) => void) => void;
};
export function useSearch(project: string): Search {
  const [{asked, found, more}, setResult] = useState<{asked: string; found: FoundPicture[] | null; more?: number}>({asked: '', found: null});
  const [taking, setTaking] = useState<number | null>(null);
  const looking = useTask();
  const fetching = useTask();
  const page = (words: string, from: number) => looking.run(async (signal) => {
    const next = await ask<{found: FoundPicture[]; more?: number}>(`/api/pictures/search?q=${encodeURIComponent(words)}&from=${from}`, undefined, signal);
    const seen = from ? found ?? [] : [];
    setResult({asked: words, found: [...seen, ...next.found.filter(({id}) => !seen.some((one) => one.id === id))], more: next.more});
  });
  return {
    asked, found, more, taking, busy: looking.busy, error: looking.error || fetching.error,
    look: (words) => void (words.trim() && page(words.trim(), 0)),
    lookOn: () => void (more && page(asked, more)),
    take: (id, use) => void fetching.run(async (signal) => {
      setTaking(id);
      await take(project, id, signal).then(use).finally(() => setTaking(null));
    }),
  };
}

// A picture made with AI. It goes on while another tab of the library is open.
export type Maker = {busy: boolean; error: string; make: (words: string, shape: Shape, cut: boolean, use: (picture: PictureFile) => void) => void; stop: () => void};
export function useMaker(project: string): Maker {
  const {busy, error, run, stop} = useTask();
  return {
    busy, error, stop,
    make: (words, shape, cut, use) => void run(async (signal) => {
      const whole = await make(project, words, shape, signal);
      use(cut ? await cutOut(project, whole.src, signal) : whole);
    }),
  };
}

// Fetched and decoded ahead, so a picture is there on the first frame it shows on. Kept as long as the cut has it.
const ready = new Map<string, HTMLImageElement>();
export function usePicturesReady(urls: Record<string, string>): void {
  useEffect(() => {
    const wanted = new Set(Object.entries(urls).filter(([src]) => src.startsWith('pictures/')).map(([, url]) => url));
    for (const url of ready.keys()) if (!wanted.has(url)) ready.delete(url);
    for (const url of wanted) {
      if (ready.has(url)) continue;
      const image = new Image();
      image.src = url;
      image.decode().catch(() => ready.delete(url)); // missing: the video says so in its place
      ready.set(url, image);
    }
  }, [urls]);
}
