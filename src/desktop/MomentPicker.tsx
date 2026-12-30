import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {AgentTarget} from '../../shared/assistant.ts';
import type {SpokenWord} from '../../shared/captions.ts';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {EditDoc} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {IconClose, IconMedia, IconPlay, IconSearch} from '../components/icons.tsx';
import {parseSeconds} from '../sourceRange.ts';
import {desktopApi} from './api.ts';
import {displayTime, filename, MediaChanged, type Moment} from './library.ts';
import {addMoment, assertCurrentSources, candidates, momentSources, usableWords, type MomentScope, type Range} from './moments.ts';
import './moments.css';

type Props = {
  video: DesktopVideo;
  edit: EditDoc;
  media: DesktopMedia[];
  initialQuery?: string;
  onApply: (edit: EditDoc, focus: AgentTarget) => Promise<void>;
  onClose: () => void;
};

type Choice = {source: DesktopMedia; hit?: Moment; range: Range};
type Transcript = {words: SpokenWord[]; problem?: string};
const precise = (seconds: number): string => displayTime(seconds, 'precise');
const changed = 'The cut or footage changed, or access couldn’t be verified. Close and reopen to check again.';

function snapshot(props: Props): MomentScope | null {
  try {
    return {video:props.video, sources:momentSources(props)};
  } catch (error) {
    if (!(error instanceof MediaChanged)) throw error;
    return null;
  }
}

async function verify(scope: MomentScope, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const [library, media] = await Promise.all([desktopApi.library(), desktopApi.media(scope.video.projectId,signal)]);
  signal.throwIfAborted();
  // Pin the first verified proxy so a later replacement is rejected.
  scope.sources = assertCurrentSources(scope, library.videos, media);
}

// The project transcript route knows no video selection. Check both sides of each read before showing words.
async function readWords(source: DesktopMedia, action: 'cached' | 'transcribe', signal: AbortSignal): Promise<Transcript> {
  try {
    const result = await desktopApi.transcript(source.projectId, source.id, {action, signal});
    const words = usableWords(result, source.duration);
    if (words.length) return {words};
    if (result.length) return {words, problem:'Unreliable word times. Mark the range manually.'};
    return {words, problem:action === 'transcribe' ? 'No speech found. Mark the range by ear.' : undefined};
  } catch {
    signal.throwIfAborted();
    return {words:[], problem:'Speech unavailable. Check the language download or mark the range manually.'};
  }
}

export function MomentPicker(props: Props): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const {video, media, edit, onClose} = props;
  const fingerprint = JSON.stringify([video.id,video.projectId,video.mediaIds,media,edit]);
  const [opened] = useState(() => ({fingerprint, scope:snapshot(props)}));
  const [failure, setFailure] = useState('');
  const [saving, setSaving] = useState(false);
  const stale = opened.fingerprint !== fingerprint;
  useLayoutEffect(() => {
    if (stale) setFailure(changed);
  }, [stale]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')?.focus();
    // The editor releases mouse focus after a click. Keep stray keys out of its timeline.
    const guard = (event: KeyboardEvent): void => {
      if (!el.contains(event.target as Node)) event.stopPropagation();
    };
    window.addEventListener('keydown', guard, true);
    return () => {
      window.removeEventListener('keydown', guard, true);
      el.close();
    };
  }, []);

  async function approve(next: EditDoc, focus: AgentTarget): Promise<void> {
    setSaving(true);
    try {
      await props.onApply(next,focus);
      if (dialog.current) onClose();
    } catch (error) {
      // A failed save may have already updated the editor. Never let the same proposal be added twice.
      setFailure(error instanceof Error && error.message ? error.message : 'Check the current cut before trying again.');
    } finally {
      setSaving(false);
    }
  }

  return <dialog className="cue-moments" ref={dialog} aria-label="Find a moment" onKeyDown={event => {
      event.stopPropagation();
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (!saving) onClose();
    }}
    onCancel={event => {event.preventDefault(); if (!saving) onClose();}}>
    <header>
      <strong>Find a moment</strong>
      <span>On this Mac</span>
      <button className="cue-icon" aria-label="Close" disabled={saving} onClick={onClose}><IconClose/></button>
    </header>
    {failure || stale || !opened.scope ? <p role="alert">{failure || changed}</p> : !opened.scope.sources.length ?
      <p role="status">No footage available here. Select footage for this video or relink missing files in Library. Protected footage stays hidden.</p> :
      <Search {...props} scope={opened.scope} saving={saving} onApply={approve} expire={() => setFailure(changed)}/>}
  </dialog>;
}

type SearchProps = Props & {scope: MomentScope; saving: boolean; expire: () => void};

function Search({scope, initialQuery, edit, onApply, saving, expire}: SearchProps): React.ReactElement {
  const {video,sources} = scope;
  const verified = useRef({...scope});
  const [query, setQuery] = useState(initialQuery ?? '');
  const [limit, setLimit] = useState(40);
  const [transcripts, setTranscripts] = useState<Map<string, Transcript>>();
  const [working, setWorking] = useState('');
  const [choice, setChoice] = useState<Choice>();
  const request = useRef<AbortController | null>(null);
  const selecting = useRef<AbortController | null>(null);
  const hits = useMemo(() => candidates(sources, new Map(Array.from(transcripts ?? [], ([id,t]) => [id,t.words])), query),
    [sources,transcripts,query]);

  useLayoutEffect(() => {
    const {signal} = request.current = new AbortController();
    async function readCache(): Promise<void> {
      await verify(verified.current,signal);
      const results = new Map<string, Transcript>();
      for (const source of sources) {
        signal.throwIfAborted();
        results.set(source.id, await readWords(source,'cached',signal));
      }
      await verify(verified.current,signal);
      setTranscripts(results);
    }
    void readCache().catch(() => {if (!signal.aborted) expire();});
    return () => {
      request.current?.abort();
      selecting.current?.abort();
    };
  }, [scope]);

  async function transcribe(source: DesktopMedia): Promise<void> {
    if (!transcripts || working) return;
    const {signal} = request.current = new AbortController();
    setWorking(source.id);
    try {
      await verify(verified.current,signal);
      const transcript = await readWords(source,'transcribe',signal);
      await verify(verified.current,signal);
      setTranscripts(new Map(transcripts).set(source.id,transcript));
      setWorking('');
    } catch {
      if (!signal.aborted) expire();
    }
  }

  function clearChoice(): void {
    selecting.current?.abort();
    setChoice(undefined);
  }

  async function choose(next: Choice): Promise<void> {
    clearChoice();
    const {signal} = selecting.current = new AbortController();
    try {
      await verify(verified.current,signal);
      const source = verified.current.sources.find(row => row.id === next.source.id);
      if (!source) throw new MediaChanged();
      if (!signal.aborted) setChoice({...next,source});
    } catch {
      if (!signal.aborted) expire();
    }
  }

  const result = choice && transcripts?.get(choice.source.id);
  return <div className="cm-body">
    <section aria-label="Search selected footage" inert={saving}>
      <label className="cm-query"><IconSearch/>
        <input type="search" aria-label="Search spoken words" placeholder="Search spoken words" value={query}
          onChange={event => {clearChoice(); setQuery(event.target.value); setLimit(40);}}/>
      </label>
      <p role="status">{!transcripts ? 'Checking saved transcripts…' : !query.trim() ? 'Type a phrase to search saved transcripts.' :
        hits.length ? hits.length + (hits.length === 1 ? ' match' : ' matches') :
        'No matches in saved transcripts. Try another phrase or set a range manually.'}</p>
      {hits.slice(0,limit).map(({source,hit,range},i) =>
        <button key={i} className="cm-hit" aria-pressed={choice?.source.id === source.id && choice.hit?.from === hit.from}
          onClick={() => void choose({source,hit,range})}>
          <span>{filename(source)}</span>
          <time>{precise(range.start)} – {precise(range.end)}</time>
          <span>{hit.before} <mark>{hit.text}</mark> {hit.after}</span>
        </button>)}
      {limit < hits.length && <button className="cue-pill" onClick={() => setLimit(limit + 40)}>Show more</button>}
      <h3>Set a range manually</h3>
      {sources.map(source => <button key={source.id} className="cm-source" aria-label={'Set range for ' + filename(source)}
        aria-pressed={choice?.source.id === source.id && !choice.hit}
        onClick={() => void choose({source,range:{start:0,end:source.duration}})}>
        <IconMedia/><span>{filename(source)}{transcripts && !transcripts.get(source.id)?.words.length &&
          <small>{working === source.id ? 'Transcribing…' : 'No timed words'}</small>}</span><time>{displayTime(source.duration)}</time>
      </button>)}
      {sources.length < video.mediaIds.length && <p>Protected or unavailable footage is hidden.</p>}
    </section>
    {choice ? <Audition key={JSON.stringify([choice.source.id,choice.hit?.from])} {...{choice,edit,onApply,saving,expire}}
      scope={verified.current} words={result?.words ?? []}>
      {result && !result.words.length && <div className="cm-speech">
        {result.problem && <p role="status">{result.problem}</p>}
        <p>English transcription needs Apple silicon and macOS 26 or later. Apple may download a language model. The recording stays on this Mac.</p>
        <button className="cue-pill" disabled={!!working || saving} onClick={() => void transcribe(choice.source)}>
          {working === choice.source.id ? 'Transcribing…' : 'Transcribe on this Mac'}
        </button>
      </div>}
    </Audition> : <section className="cm-empty"><IconPlay size={24}/><strong>Listen before you add</strong>
      <p>Choose a match or recording. Play past the last words and mark the end by ear.</p></section>}
  </div>;
}

type AuditionProps = Pick<SearchProps,'edit' | 'onApply' | 'saving' | 'expire'> &
  {scope: MomentScope; choice: Choice; words: SpokenWord[]; children: React.ReactNode};

function Audition({choice,scope,edit,words,onApply,saving,expire,children}: AuditionProps): React.ReactElement {
  const {source,range,hit} = choice;
  const player = useRef<HTMLVideoElement>(null);
  const [startText,setStart] = useState(String(range.start));
  const [endText,setEnd] = useState(String(range.end));
  const [captions,setCaptions] = useState(false);
  const [problem,setProblem] = useState('');
  const [ready,setReady] = useState(false);
  const submitted = useRef(false);
  const access = useRef<AbortController | null>(null);
  const authorized = useRef(false);
  const stopAt = useRef<number | null>(null);
  const start = parseSeconds(startText);
  const end = parseSeconds(endText);
  const valid = start !== null && end !== null && start >= 0 && end > start && end <= source.duration;
  const canCaption = valid && words.some(w => (w.from+w.to)/2 >= start && (w.from+w.to)/2 < end);

  function mark(edge: 'in' | 'out'): void {
    const el = player.current;
    if (!el || !ready || submitted.current) return;
    el.pause();
    const value = String(Math.min(source.duration,Number(el.currentTime.toFixed(3))));
    if (edge === 'in') setStart(value);
    else setEnd(value);
    setProblem('');
  }

  useLayoutEffect(() => {
    const shortcut = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLInputElement) return;
      const key = event.key.toLowerCase();
      if (key !== 'i' && key !== 'o') return;
      event.preventDefault();
      mark(key === 'i' ? 'in' : 'out');
    };
    window.addEventListener('keydown',shortcut,true);
    return () => window.removeEventListener('keydown',shortcut,true);
  }, [ready]);

  useLayoutEffect(() => {
    const el = player.current!;
    el.src = mediaUrl(scope.video.id,source);
    el.closest('section')?.scrollIntoView({block:'nearest'});
    let frame = 0;
    const check = (): void => {
      if (stopAt.current !== null && !el.seeking && el.currentTime >= stopAt.current) {
        el.pause();
        el.currentTime = stopAt.current;
        stopAt.current = null;
      }
      frame = el.requestVideoFrameCallback(check);
    };
    frame = el.requestVideoFrameCallback(check);
    return () => {
      access.current?.abort();
      el.cancelVideoFrameCallback(frame);
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
  }, []);

  async function checkAccess(): Promise<boolean> {
    access.current?.abort();
    const {signal} = access.current = new AbortController();
    try {
      await verify(scope,signal);
      return !signal.aborted;
    } catch {
      if (!signal.aborted) expire();
      return false;
    }
  }

  async function play(rangeOnly: boolean): Promise<void> {
    const el = player.current;
    if (!el || submitted.current || (rangeOnly && !valid)) return;
    if (!await checkAccess()) return;
    setProblem('');
    if (rangeOnly && valid) {
      stopAt.current = end;
      el.currentTime = start;
    }
    authorized.current = el.paused;
    void el.play().catch(error => {
      authorized.current = false;
      if (error.name !== 'AbortError') setProblem('Couldn’t play this recording. Check the file in Library.');
    });
  }

  async function apply(): Promise<void> {
    if (!valid || !ready || submitted.current) return;
    submitted.current = true;
    player.current?.pause();
    try {
      if (!await checkAccess()) return;
      const proposal = addMoment({edit,source,range:{start,end},captionWords:captions && canCaption ? words : undefined});
      await onApply(proposal.edit,proposal.focus);
    } catch (error) {
      if (!player.current) return;
      submitted.current = false;
      if (error instanceof MediaChanged) expire();
      else setProblem(error instanceof Error ? error.message : 'Couldn’t add the clip. Try again.');
    }
  }

  return <section className="cm-audition" aria-label="Review source range">
    <strong>{filename(source)}</strong>
    <video ref={player} playsInline controls preload="metadata" inert={saving} aria-label="Source preview"
      onLoadedMetadata={event => {event.currentTarget.currentTime = range.start; setReady(true);}}
      onPlay={event => {
        if (authorized.current) {
          authorized.current = false;
          return;
        }
        event.currentTarget.pause();
        void play(false);
      }}
      onPause={() => {stopAt.current = null;}} onError={expire}/>
    <div className="cm-play">
      <button className="cue-pill" disabled={!ready || !valid || saving} onClick={() => void play(true)}><IconPlay/>Play range</button>
      {valid && <time>{precise(start)} – {precise(end)}</time>}
    </div>
    {hit && valid && <p>{start <= hit.sentenceEnd && end > hit.sentenceEnd ?
      `Includes ${(end - hit.sentenceEnd).toFixed(2)} s after the words at ${precise(hit.sentenceEnd)}.` :
      `The matched words end at ${precise(hit.to)}.`} Mark the end by ear.</p>}
    <div className="cm-edges" inert={saving}>
      <label>In <input type="number" aria-label="In seconds" step="0.01" min="0" max={source.duration}
        value={startText} onChange={event => {setStart(event.target.value); player.current?.pause();}}/> s</label>
      <label>Out <input type="number" aria-label="Out seconds" step="0.01" min="0" max={source.duration}
        value={endText} onChange={event => {setEnd(event.target.value); player.current?.pause();}}/> s</label>
      <button className="cue-pill" disabled={!ready} onClick={() => mark('in')}>Mark start <kbd>I</kbd></button>
      <button className="cue-pill" disabled={!ready} onClick={() => mark('out')}>Mark end <kbd>O</kbd></button>
    </div>
    {!valid && <p role="alert">Set In before Out, within {source.duration} seconds.</p>}
    {problem && <p role="alert">{problem}</p>}
    <footer>
      <label><input type="checkbox" checked={captions && canCaption} disabled={!canCaption || saving}
        onChange={event => setCaptions(event.target.checked)}/>Timed captions</label>
      <button className="cue-pill cue-primary" disabled={!ready || !valid || saving} onClick={() => void apply()}>
        {saving ? 'Adding…' : 'Add clip'}
      </button>
    </footer>
    {children}
  </section>;
}
