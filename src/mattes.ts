// The person in each recording the cut needs one from: found as soon as an edit asks for it, whoever made the edit, and shown
// by the preview when it is ready.
import {useCallback, useEffect, useRef, useState} from 'react';
import {personShots, personSources, textsBehind} from '../shared/behind.ts';
import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {api, onEvent} from './api.ts';

export type Mattes = {
  at: Readonly<Record<string, number>>; // the recordings being looked at now, and how far each is, 0 to 1
  failed: Readonly<Record<string, string>>; // why one has none
};

const without = <T,>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const {[key]: _, ...rest} = record;
  return rest;
};

export function useMattes(project: string, edit: EditDoc | null, media: MediaInfo[], onReady: (src: string, matte: string) => void): Mattes {
  const [at, setAt] = useState<Record<string, number>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>()); // by the file they are made from, so one that is replaced is looked at again
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  useEffect(() => onEvent((event) => {
    if (event.type === 'matte' && event.project === project) setAt((now) => (event.src in now ? {...now, [event.src]: event.progress} : now));
  }), [project]);
  const find = useCallback(async (src: string): Promise<void> => {
    setAt((now) => ({...now, [src]: 0}));
    setFailed((now) => without(now, src));
    try {
      const matte = await api.matte(project, src);
      if (open.current) onReady(src, matte);
    } catch (error) {
      if (open.current) setFailed((now) => ({...now, [src]: error instanceof Error ? error.message : String(error)}));
    } finally {
      if (open.current) setAt((now) => without(now, src));
    }
  }, [project, onReady]);
  useEffect(() => {
    if (!edit) return;
    for (const src of personSources(edit)) {
      const file = media.find((one) => one.src === src);
      const key = `${src} ${file?.revision}`;
      if (!file || file.matte || asked.current.has(key)) continue;
      asked.current.add(key);
      void find(src);
    }
  }, [edit, media, find]);
  return {at, failed};
}

// The same cut with nothing behind the person in this recording.
export function withoutPerson(edit: EditDoc, src: string): EditDoc {
  const shots = new Set(personShots(edit).filter((clip) => clip.src === src).map(({id}) => id));
  if (!shots.size) return edit;
  const kept = textsBehind(edit, (other) => other !== src);
  return {
    ...edit,
    clips: edit.clips.map((clip) => {
      if (!shots.has(clip.id) || !clip.backdrop) return clip;
      const {backdrop: _, ...plain} = clip;
      return plain;
    }),
    texts: edit.texts.map((text) => {
      if (!text.behind || kept.has(text.id)) return text;
      const {behind: _, ...plain} = text;
      return plain;
    }),
  };
}
