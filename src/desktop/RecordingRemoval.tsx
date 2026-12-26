import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {DesktopMedia, DesktopProject} from '../../shared/desktopLibrary.ts';
import {REMOVAL_BLOCKERS, type RecordingUsage, type RemovedRecording} from '../../shared/desktopRemoval.ts';
import {readableSize} from '../../shared/exports.ts';
import {desktopApi} from './api.ts';
import {useDesktopDialog} from './useDesktopDialog.ts';
import {filename} from './library.ts';
import {
  describeVideos, plural, removalRequest, reviewRecording, submitRemoval, submitRestore, type RemovalClient, type VideoRow,
} from './recordingRemoval.ts';
import './recovery.css';
import './recordingRemoval.css';

const client: RemovalClient = desktopApi;

type Callbacks = {
  onFlush: () => Promise<void>; // saves open edits, so that a check sees them
  localBlocker: () => string | null;
  onRefresh: () => Promise<void>;
  onClose: () => void;
};
type Props = Callbacks & {project: DesktopProject; recording?: DesktopMedia};

// With a recording, reviews and removes it. Without one, lists the project's recovery folder.
export function RecordingRemoval({project, recording, ...callbacks}: Props): React.ReactElement {
  return recording ? <RemoveRecording key={JSON.stringify([project.id, recording.id])} project={project} recording={recording} {...callbacks}/>
    : <RecoveryFolder key={project.id} project={project} {...callbacks}/>;
}

const progress = {
  saving: ['Saving your changes…', ''],
  checking: ['Checking…', 'This changes nothing.'],
  removing: ['Removing…', 'Keep Cue open until this finishes.'],
  restoring: ['Restoring…', 'Keep Cue open until this finishes.'],
  refreshing: ['Updating the library…', ''],
} as const;
type Step = keyof typeof progress;
type Task = {
  signal: AbortSignal;
  localBlocker: () => string | null;
  show: (step: Step) => void;
  save: () => Promise<void>;
  commit: <T>(step: Step, change: () => Promise<T>) => Promise<T>;
};
type Work = {
  step: Step | null; // null when nothing is running
  problem: string;
  stale: boolean;
  run: (task: (task: Task) => Promise<{changed: boolean}>) => Promise<void>;
  reveal: (projectId: string, mediaId: string) => Promise<void>;
  updateLibrary: () => Promise<void>;
  report: (problem?: string) => void;
  close: () => void;
};

// One task at a time. Closing or starting another cancels it, except while files are moving.
function useWork(callbacks: Callbacks): Work {
  const latest = useRef(callbacks);
  const request = useRef(new AbortController());
  const committing = useRef(false);
  const [step, setStep] = useState<Step | null>('checking');
  const [problem, setProblem] = useState('');
  const [stale, setStale] = useState(false);
  useLayoutEffect(() => { latest.current = callbacks; });
  useEffect(() => () => request.current.abort(), []);

  function begin(): AbortSignal {
    request.current.abort();
    request.current = new AbortController();
    setProblem('');
    return request.current.signal;
  }

  async function run(work: (task: Task) => Promise<{changed: boolean}>): Promise<void> {
    if (committing.current) return;
    const signal = begin();
    const show = (next: Step): void => { if (!signal.aborted) setStep(next); };
    const task: Task = {
      signal, show,
      localBlocker: () => latest.current.localBlocker(),
      save: async () => {
        show('saving');
        try {
          await latest.current.onFlush();
        } catch {
          throw new Error('Cue couldn’t save your latest changes, so it stopped here. No recording was moved. Try again once they are saved.');
        }
        signal.throwIfAborted();
      },
      commit: async (next, change) => {
        signal.throwIfAborted();
        committing.current = true;
        show(next);
        try {
          return await change();
        } finally {
          committing.current = false;
        }
      },
    };
    try {
      const {changed} = await work(task);
      if (changed) await refresh(signal);
    } catch (error) {
      if (!signal.aborted) setProblem(error instanceof Error ? error.message : 'Try again.');
    }
    if (!signal.aborted) setStep(null);
  }

  // Also runs after a change whose dialog is gone, so the library never shows the old state.
  async function refresh(signal: AbortSignal): Promise<void> {
    if (!signal.aborted) setStep('refreshing');
    const failed = await latest.current.onRefresh().then(() => false, () => true);
    if (!signal.aborted) setStale(failed);
  }

  async function reveal(projectId: string, mediaId: string): Promise<void> {
    const {signal} = request.current;
    setProblem('');
    try {
      await client.revealRemoved(projectId, mediaId);
    } catch (error) {
      if (!signal.aborted) setProblem(error instanceof Error ? error.message : 'Couldn’t show this file in Finder.');
    }
  }

  return {
    step, problem, stale, run, reveal,
    updateLibrary: () => run(async () => ({changed: true})),
    report: (next = '') => setProblem(next),
    close: () => { if (!committing.current) latest.current.onClose(); },
  };
}

function Modal({work, heading, subtitle, status, children, actions}: {
  work: Work;
  heading: string;
  subtitle: string;
  status: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}): React.ReactElement {
  const {step, problem, stale, close, updateLibrary} = work;
  const title = useRef<HTMLHeadingElement>(null);
  const [headingText, statusText] = step ? progress[step] : [heading, status];
  const dialog = useDesktopDialog({busy: step === 'removing' || step === 'restoring', onClose: close});
  useLayoutEffect(() => { title.current?.focus(); }, [headingText]);

  return <dialog {...dialog} className="cue-modal cue-recovery cue-removal" aria-labelledby="cue-removal-heading">
    <h2 ref={title} id="cue-removal-heading" tabIndex={-1}>{headingText}</h2>
    <p className="cue-recovery-title">{subtitle}</p>
    <p role="status">{statusText}</p>
    {step ? <progress aria-label={headingText}/> : <>
      {problem && <p role="alert">{problem}</p>}
      {stale && <p role="alert">Cue couldn’t update the library, so it may show an old state.</p>}
      {children}
    </>}
    {step !== 'removing' && step !== 'restoring' && <footer>
      <button type="button" className="cue-pill" onClick={close}>Close</button>
      {!step && stale && <button type="button" className="cue-pill" onClick={() => void updateLibrary()}>Update library</button>}
      {!step && actions}
    </footer>}
  </dialog>;
}

function RemoveRecording({project, recording, ...callbacks}: Props & {recording: DesktopMedia}): React.ReactElement {
  const work = useWork(callbacks);
  const [usage, setUsage] = useState<RecordingUsage>();
  const [localUse, setLocalUse] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const name = filename(recording);
  const request = !localUse && usage && removalRequest(usage, accepted);
  const removable = !localUse && usage && removalRequest(usage, true);
  useEffect(() => { void check(); }, []);

  function check(): Promise<void> {
    return work.run(async ({signal, show, save, localBlocker}) => {
      setUsage(undefined);
      setAccepted(false);
      await save();
      show('checking');
      const review = await reviewRecording(client, project.id, recording.id, signal);
      if (signal.aborted) return {changed: false};
      setRemoved(review.removed);
      setLocalUse(localBlocker());
      if (!review.removed) setUsage(review.usage);
      return {changed: review.removed};
    });
  }

  function remove(): Promise<void> | undefined {
    if (!request) return;
    return work.run(async ({signal, save, commit, localBlocker}) => {
      setAccepted(false);
      await save();
      const blocker = localBlocker();
      if (blocker) {
        setLocalUse(blocker);
        return {changed: false};
      }
      const result = await commit('removing', () => submitRemoval(client, project.id, recording.id, request, signal));
      if (!signal.aborted) {
        setUsage(result.usage);
        setRemoved(result.removed);
        work.report(result.problem);
      }
      // Without a new review the recording may be gone.
      return {changed: !result.usage};
    });
  }

  const heading = removed ? 'Recording removed' : !usage ? 'Couldn’t check this recording'
    : removable ? 'Remove this recording?' : 'This recording can’t be removed yet';
  return <Modal work={work} heading={heading} subtitle={name}
    status={removed ? 'It’s in the recovery folder for “' + project.title + '”. You can restore it from there.' : ''}
    actions={!removed && (removable ? <button type="button" className="cue-pill cue-primary" disabled={!request}
      onClick={() => void remove()}>Remove recording</button> :
      <button type="button" className="cue-pill" onClick={() => void check()}>Check again</button>)}>
    {usage && !removed && (removable ? <Confirm usage={usage} accepted={accepted} onAccept={setAccepted}/> : <Blocked usage={usage} localUse={localUse}/>)}
  </Modal>;
}

function Confirm({usage, accepted, onAccept}: {
  usage: RecordingUsage;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}): React.ReactElement {
  const videos = describeVideos(usage.videos.filter(video => usage.detachVideoIds.includes(video.id)));
  const these = videos.length === 1 ? 'this video' : 'these ' + videos.length.toLocaleString() + ' videos';
  return <>
    <p>{videos.length ? 'No saved cut uses it, but it’s in the footage chosen for ' + these + ':' : 'No video in this project uses it.'}</p>
    <Videos rows={videos}/>
    <section>
      <strong>Moves to the project’s recovery folder</strong>
      <p>Its {readableSize(usage.size)} stay on this Mac, so this doesn’t free disk space. You can restore it while its file stays in that folder.</p>
    </section>
    {videos.length > 0 && <label>
      <input type="checkbox" checked={accepted} onChange={event => onAccept(event.target.checked)}/>
      Take it out of {these}. Restoring it puts it back.
    </label>}
  </>;
}

function Blocked({usage, localUse}: {usage: RecordingUsage; localUse: string | null}): React.ReactElement {
  return <>
    <section className="cue-recovery-warning">
      <strong>Why it stays in the project</strong>
      {localUse && <p>{localUse}</p>}
      {usage.blockers.map(blocker => <p key={blocker}>{REMOVAL_BLOCKERS[blocker]}</p>)}
    </section>
    <Videos rows={describeVideos(usage.videos)} detailed/>
  </>;
}

function Videos({rows, detailed}: {rows: VideoRow[]; detailed?: boolean}): React.ReactElement | null {
  if (!rows.length) return null;
  return <ul aria-label="Affected videos">
    {rows.map(({id, title, distinction, uses}) => <li key={id}><div>
      <strong>{title}</strong>
      {distinction && <small>{distinction}</small>}
      {detailed && uses.map((use, index) => <p key={index}>{use}</p>)}
    </div></li>)}
  </ul>;
}

const when = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});

function RecoveryFolder({project, ...callbacks}: Omit<Props, 'recording'>): React.ReactElement {
  const work = useWork(callbacks);
  const [rows, setRows] = useState<RemovedRecording[]>();
  const [restored, setRestored] = useState('');
  useEffect(() => { void check(); }, []);

  function check(): Promise<void> {
    return work.run(async ({signal, show}) => {
      setRestored('');
      setRows(undefined);
      show('checking');
      const next = await client.removed(project.id, signal);
      if (!signal.aborted) setRows(next);
      return {changed: false};
    });
  }

  function restore({mediaId, filename: name}: RemovedRecording): Promise<void> {
    return work.run(async ({signal, save, commit}) => {
      setRestored('');
      await save();
      const result = await commit('restoring', () => submitRestore(client, project.id, mediaId, signal));
      if (!signal.aborted) {
        setRows(result.rows);
        setRestored(result.restored ? name : '');
        work.report(result.problem);
      }
      return {changed: result.restored || !result.rows};
    });
  }

  const kept = rows?.filter(row => row.available) ?? [];
  const size = kept.reduce((total, row) => total + row.size, 0);
  return <Modal work={work} heading="Recovery folder" subtitle={project.title}
    status={restored ? '“' + restored + '” is back in the project.' : ''}
    actions={<button type="button" className="cue-pill" onClick={() => void check()}>Check again</button>}>
    {!rows ? <p>Cue couldn’t list the recovery folder.</p> : !rows.length ? <p>No removed recordings.</p> : <>
      <p>Restoring a recording also puts it back in the videos it was taken out of.
        {kept.length > 0 && ' ' + plural(kept.length, 'recording') + ' here ' + (kept.length === 1 ? 'takes' : 'take') + ' up ' + readableSize(size) + '.'}</p>
      <ul aria-label="Removed recordings">
        {rows.map(row => <li key={row.mediaId}>
          <div>
            <strong>{row.filename}</strong>
            <small>{readableSize(row.size)} · Removed {when.format(row.removedAt)}</small>
            {!row.available && <p>The original is not in the recovery folder. Put it back there, then check again.</p>}
          </div>
          {row.available && <span className="cue-removal-actions">
            <button type="button" className="cue-pill" aria-label={'Show ' + row.filename + ' in Finder'}
              onClick={() => void work.reveal(project.id, row.mediaId)}>Show in Finder</button>
            <button type="button" className="cue-pill" aria-label={'Restore ' + row.filename}
              onClick={() => void restore(row)}>Restore</button>
          </span>}
        </li>)}
      </ul>
    </>}
  </Modal>;
}
