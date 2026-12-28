// Captions from what is said in the cut (Captions, in the library): pick how they read, and Studio listens to the shots
// that aren't muted and to voiceovers. Picking another way later changes them at once.
import React, {useLayoutEffect, useRef, useState} from 'react';
import {captionWay, spokenSources, withAutoCaptions, withoutAutoCaptions, type CaptionWay, type Heard} from '../../shared/captions.ts';
import {styleAutoCaptions} from '../../shared/desktopStyle.ts';
import {hasContent, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {lookFor} from '../../remotion/styles.ts';
import {api} from '../api.ts';
import {plural} from '../subtitles.ts';
import {newId} from '../util.ts';
import type {Update} from './EditView.tsx';
import {IconNone} from './icons.tsx';
import {mini} from './tileText.ts';
import '../autoCaptions.css';

const WAYS: [CaptionWay, string, string][] = [
  ['lines', 'Lines', 'A few words at a time'],
  ['highlight', 'Highlight', 'The word being said changes colour'],
  ['build', 'Build', 'Each word shows as it is said'],
  ['single', 'One word', 'One big word at a time'],
];

export type AutoCaptionsJob = {working: string; note: string; error: string; run: (way: CaptionWay) => Promise<void>; remove: () => void};

// Kept by the library, so another tab doesn't stop it.
export function useAutoCaptions(project: string, edit: EditDoc, update: Update, media: MediaInfo[]): AutoCaptionsJob {
  const [working, setWorking] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const latest = useRef(edit);
  latest.current = edit;
  const job = useRef(0);
  // Voiceovers live in the video's own sounds folder. Camera audio needs a current media row.
  const available = React.useMemo(() => new Set(media.filter(item => !item.protected && !item.missing).map(item => item.src)), [media]);
  const canListen = (src: string): boolean => /^sounds\//i.test(src) || available.has(src);
  const pending = useRef<string[]>([]);
  useLayoutEffect(() => () => void job.current++, []);
  useLayoutEffect(() => {
    if (pending.current.every(canListen)) return;
    pending.current = [];
    job.current++;
    setWorking('');
    setError('A recording is now protected or unavailable. Run captions again to skip it.');
  }, [available]);
  const run = async (way: CaptionWay): Promise<void> => {
    const mine = ++job.current;
    setError('');
    setNote('');
    const audible = spokenSources(latest.current);
    const sources = audible.filter(canListen);
    if (audible.length && !sources.length) return setError('Protected or unavailable recordings are skipped.');
    if (!sources.length) return setError('There is nothing to listen to: every shot is muted and the cut has no voiceover.');
    pending.current = sources;
    const heard: Heard = {};
    try {
      for (const [i, src] of sources.entries()) {
        setWorking(sources.length > 1 ? `Listening, ${i + 1} of ${sources.length}…` : 'Listening…');
        heard[src] = await api.speech(project, src);
        if (mine !== job.current) return;
      }
      let made = 0;
      update((current) => {
        const next = withAutoCaptions(current, heard, way, () => newId('t'));
        made = next.texts.filter((text) => text.auto).length;
        if (!made) return current.texts.some(text => text.auto) ? next : current;
        return styleAutoCaptions(current, next);
      });
      const note = made ? `${plural(made, 'caption')} added.` : 'No words were heard in this cut.';
      setNote(sources.length === audible.length ? note : note + ' Protected or unavailable recordings were skipped.');
    } catch (failure) {
      if (mine === job.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mine === job.current) {
        pending.current = [];
        setWorking('');
      }
    }
  };
  const remove = () => {
    pending.current = [];
    job.current++;
    setWorking('');
    setError('');
    setNote('');
    update(withoutAutoCaptions);
  };
  return {working, note, error, run, remove};
}

export const AutoCaptions: React.FC<{edit: EditDoc; job: AutoCaptionsJob}> = ({edit, job}) => {
  const now = captionWay(edit);
  const empty = !hasContent(edit);
  const look = lookFor(edit.style);
  const colour = (look.highlight.color as string) ?? '#FFE14D';
  const face = (way: CaptionWay): React.ReactNode =>
    way === 'single' ? <span style={mini(look.caption, 21)}>best</span>
    : <span style={mini(look.caption, 14)}>the <span style={way === 'highlight' ? {color: colour} : undefined}>best</span> <span style={way === 'build' ? {opacity: 0.25} : undefined}>part</span></span>;
  return (
    <>
      <h3>Auto captions</h3>
      <div className="preset-grid auto-ways" role="group" aria-label="Auto captions">
        <button type="button" className={`preset ${now ? '' : 'on'}`} aria-pressed={!now} onClick={job.remove} disabled={!now && !job.working}>
          <span className="preset-face none"><IconNone size={20} /></span>
          <span className="preset-name">None</span>
        </button>
        {WAYS.map(([way, name, hint]) => (
          <button key={way} type="button" className={`preset ${now === way ? 'on' : ''}`} aria-pressed={now === way} title={empty ? 'Add a clip or graphic first' : hint}
            disabled={empty || !!job.working} onClick={() => void job.run(way)}>
            <span className="preset-face">{face(way)}</span>
            <span className="preset-name">{name}</span>
          </button>
        ))}
      </div>
      <p className="muted small auto-note" role="status">{job.working || job.note || 'From what is said in the cut. Your Mac listens, so nothing is uploaded.'}</p>
      {job.error ? <p role="alert" className="bin-error">{job.error}</p> : null}
    </>
  );
};
