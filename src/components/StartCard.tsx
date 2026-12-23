// Home's card: drop recordings, say what the video should be, and "Edit my video" makes the project, copies them in and
// asks Chat for a first cut.
import React, {useEffect, useRef, useState} from 'react';
import {ACCEPT, firstCutRequest, importClip, makeProject, NoAnswer, peek, reason, type Draft, type Recording} from '../newProject.ts';
import {read, write} from '../workspace.ts';
import {IconArrow, IconFilm, IconFolder} from './homeIcons.tsx';
import {IconCheck, IconClose, IconPlus} from './icons.tsx';
import {clock} from './projectList.ts';

type Props = {
  draft: Draft;
  setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  over: boolean; // files are held over the page
  onAdd: (files: File[]) => void;
  onStart: (name: string, request: string, options: {frames: boolean}) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
};
type Step = {says: string; id?: string; share?: number};

const clips = (n: number) => `${n} clip${n === 1 ? '' : 's'}`;

export const StartCard: React.FC<Props> = ({draft, setDraft, over, onAdd, onStart, busy, setBusy}) => {
  const {recordings, words, name, project, leftOut} = draft;
  const [frames, setFrames] = useState(() => read('studio.home.frames') !== '0');
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const stop = useRef<AbortController | null>(null);
  const change = (id: string, more: Partial<Recording>) =>
    setDraft((d) => ({...d, recordings: d.recordings.map((r) => (r.id === id ? {...r, ...more} : r))}));

  // One at a time: each holds a video decoder while it is read.
  const unseen = recordings.find((r) => r.still === undefined);
  useEffect(() => {
    if (!unseen) return;
    let here = true;
    void peek(unseen.file).then((seen) => {
      if (here) change(unseen.id, seen);
    });
    return () => {here = false;};
  }, [unseen?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Gone from Home: nothing more is copied, and the creator isn't pulled out of what they opened.
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  const failed = recordings.filter((r) => r.error);
  const good = recordings.length - failed.length;
  const seconds = recordings.every((r) => r.seconds) ? recordings.reduce((sum, r) => sum + r.seconds!, 0) : 0; // 0: not all known

  // Again after a stop or a failure: the same project, and what is in it already isn't sent twice.
  const start = async (retry = false): Promise<void> => {
    if (busy || !recordings.length) return;
    const {signal} = (stop.current = new AbortController());
    const todo = recordings.filter((r) => !r.stored && (retry || !r.error));
    let missed = false;
    setBusy(true);
    setError('');
    setStep({says: 'Making the project…'});
    try {
      const folder = project || (await makeProject(name));
      setDraft((d) => ({...d, project: folder, name: folder, leftOut: []}));
      for (const [i, {id, file}] of todo.entries()) {
        signal.throwIfAborted();
        const says = todo.length > 1 ? `Copying ${i + 1} of ${todo.length}` : 'Copying your clip';
        change(id, {error: undefined});
        setStep({says, id, share: 0});
        try {
          await importClip(folder, file, signal, (share) => setStep({says, id, share}));
          change(id, {stored: true});
        } catch (e) {
          if (signal.aborted || e instanceof NoAnswer) throw e;
          change(id, {error: reason(e)});
          missed = true;
        }
      }
      if (missed) return; // the creator decides: try them again, or go on without
      setStep({says: 'Opening the editor…'});
      await onStart(folder, firstCutRequest(words), {frames});
    } catch (e) {
      if (!signal.aborted) setError(reason(e));
    } finally {
      setStep(null);
      setBusy(false);
    }
  };

  return (
    <form className={`start ${over && !busy ? 'over' : ''}`} aria-label="New video" onSubmit={(e) => {e.preventDefault(); void start();}}>
      <input hidden type="file" multiple accept={ACCEPT} ref={picker} onChange={(e) => {onAdd(Array.from(e.target.files ?? [])); e.target.value = '';}}/>
      {!recordings.length ? (
        <button type="button" className="start-drop" onClick={() => picker.current?.click()}>
          <span className="start-art" aria-hidden="true"><i/><i><IconPlus size={22}/></i></span>
          <b>{over ? 'Let go to add them' : 'Drop your clips here'}</b>
          <span>or choose them from your Mac</span>
        </button>
      ) : (
        <div className="start-well">
          <ul className="start-clips">
            {recordings.map((r) => (
              <li key={r.id} className={r.error ? 'failed' : r.stored ? 'stored' : ''} title={r.error ? `${r.file.name}: ${r.error}` : r.file.name}>
                {r.still ? <img src={r.still} alt={r.file.name}/> : r.still === '' ? <IconFilm size={18}/> : null}
                {r.seconds ? <span className="pp-len">{clock(r.seconds)}</span> : null}
                {step?.id === r.id ? <progress aria-label={`Copying ${r.file.name}`} value={step.share}/> : null}
                {r.stored ? <span className="start-mark"><IconCheck size={12}/></span> : busy ? null : (
                  <button type="button" className="start-mark" aria-label={`Remove ${r.file.name}`} title="Remove"
                    onClick={() => setDraft((d) => ({...d, recordings: d.recordings.filter((x) => x.id !== r.id)}))}><IconClose size={12}/></button>
                )}
              </li>
            ))}
          </ul>
          <textarea aria-label="What the video should be" autoFocus maxLength={6000} readOnly={busy} value={words}
            placeholder="What should it be? The length, the mood, how it opens, what has to stay in."
            onChange={(e) => setDraft((d) => ({...d, words: e.target.value}))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void start();
            }}/>
        </div>
      )}
      {leftOut.length ? <p className="start-note" role="status">Left out {leftOut[0]}{leftOut.length > 1 ? ` and ${leftOut.length - 1} more` : ''}. Clips can be MOV, MP4, M4V, MKV or WebM.</p> : null}
      {failed.map((r) => <p key={r.id} className="start-note error" role="alert">{r.file.name}: {r.error}</p>)}
      {error ? <p className="start-note error" role="alert">{error}</p> : null}
      <div className="start-foot">
        {busy ? (
          <>
            <span className="start-says" role="status">{step?.says}</span>
            <button type="button" className="start-go" onClick={() => stop.current?.abort()}>Stop</button>
          </>
        ) : (
          <>
            <button type="button" className="start-more" title="Add clips" aria-label="Add clips" onClick={() => picker.current?.click()}><IconPlus size={18}/></button>
            {recordings.length ? (
              <>
                <label className="start-name" title={project ? 'The project’s folder' : 'The project’s folder. It keeps this name.'}>
                  <IconFolder/>
                  <input aria-label="Project name" maxLength={60} spellCheck={false} autoComplete="off" readOnly={!!project} value={name}
                    onChange={(e) => setDraft((d) => ({...d, name: e.target.value}))}/>
                </label>
                <label className="start-frames" title="Up to 18 small stills go with your request, so the cut is made from what they show. Without them, only names and lengths are known.">
                  <input type="checkbox" checked={frames} onChange={(e) => {setFrames(e.target.checked); write('studio.home.frames', e.target.checked ? null : '0');}}/>
                  Send frames
                </label>
              </>
            ) : null}
            <span className="start-count">{recordings.length ? `${clips(recordings.length)}${seconds ? ` · ${clock(seconds)}` : ''}` : ''}</span>
            {failed.length ? <button type={good ? 'button' : 'submit'} className={`start-go ${good ? '' : 'primary'}`} onClick={(e) => {e.preventDefault(); void start(true);}}>Try again</button> : null}
            {good || !recordings.length ? (
              <button type="submit" className="start-go primary" disabled={!recordings.length}>
                {failed.length ? `Edit with ${clips(good)}` : 'Edit my video'}<IconArrow size={14}/>
              </button>
            ) : null}
          </>
        )}
      </div>
    </form>
  );
};
