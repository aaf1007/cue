import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {DamagedVideo, DesktopRecovery} from '../../shared/desktopLibrary.ts';
import {desktopApi} from './api.ts';
import {
  canOpen, canRepair, describeFile, describeReport, describeRevision, repairRequest, submitRepair,
} from './recovery.ts';
import './recovery.css';

type Props = {
  projectId: string;
  title: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpen: (videoId: string) => void;
};
type Step = 'checking' | 'repairing' | 'refreshing' | 'ready';

const progress = {
  checking: ['Checking files…', 'Cue is checking this project. This changes nothing.'],
  repairing: ['Repairing…', 'Keep Cue open until this finishes.'],
  refreshing: ['Updating the library…', ''],
} as const;

export function Recovery({projectId, title, onClose, onRefresh, onOpen}: Props): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const repairing = useRef(false);
  const refreshLibrary = useRef(onRefresh);
  const [step, setStep] = useState<Step>('checking');
  const [report, setReport] = useState<DesktopRecovery>();
  const [reviewed, setReviewed] = useState<DamagedVideo>();
  const [masksAccepted, setMasksAccepted] = useState(false);
  const [repaired, setRepaired] = useState<DamagedVideo>();
  const [problem, setProblem] = useState('');
  const [stale, setStale] = useState(false);

  const overview = report && describeReport(report);
  const headingText = step !== 'ready' ? progress[step][0]
    : reviewed ? reviewed.action === 'restore' ? 'Restore this version?' : 'Set damaged versions aside?'
    : overview?.heading ?? 'Couldn’t check this project';

  useLayoutEffect(() => { refreshLibrary.current = onRefresh; });
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => { heading.current?.focus(); }, [headingText]);
  useEffect(() => {
    setRepaired(undefined);
    void check();
    return () => request.current?.abort();
  }, [projectId]);

  // Whatever was reviewed or accepted belongs to the previous check.
  function begin(next: Step): AbortSignal {
    request.current?.abort();
    request.current = new AbortController();
    setStep(next);
    setReviewed(undefined);
    setMasksAccepted(false);
    setProblem('');
    return request.current.signal;
  }

  async function check(): Promise<void> {
    const signal = begin('checking');
    try {
      const next = await desktopApi.recovery(projectId, signal);
      if (signal.aborted) return;
      setReport(next);
    } catch (error) {
      if (signal.aborted) return;
      setReport(undefined);
      setProblem(error instanceof Error ? error.message : 'Try again.');
    }
    // A check that failed can still have closed or opened videos.
    await refresh(signal);
  }

  async function repair(): Promise<void> {
    const input = reviewed && repairRequest(reviewed, masksAccepted);
    if (!input || repairing.current) return;
    repairing.current = true;
    const signal = begin('repairing');
    const result = await submitRepair(desktopApi, projectId, input, signal);
    repairing.current = false;
    if (!signal.aborted) {
      setReport(result.report);
      setProblem(result.problem ?? '');
      setRepaired(result.repaired ? reviewed : undefined);
    }
    await refresh(signal);
  }

  // Also runs after a repair whose dialog is gone, so the library never shows the old state.
  async function refresh(signal: AbortSignal): Promise<void> {
    if (!signal.aborted) setStep('refreshing');
    const failed = await refreshLibrary.current().then(() => false, () => true);
    if (signal.aborted) return;
    setStale(failed);
    setStep('ready');
  }

  function review(video?: DamagedVideo): void {
    setReviewed(video);
    setMasksAccepted(false);
    setProblem('');
  }
  function close(): void {
    if (!repairing.current) onClose();
  }

  // A later check can find the same video damaged again.
  const done = report?.videos.some(video => video.id === repaired?.id) ? undefined : repaired;
  const openable = report && done && !stale && canOpen(report, done.id);
  const status = step !== 'ready' ? progress[step][1]
    : done && !reviewed ? '“' + done.title + '” was repaired.' +
      (done.masksUncertain ? ' Check the project’s footage for missing masks before you export or share it.' : '') +
      (report?.damage ? ' It opens once the rest of the project is repaired.' : '') : '';

  return <dialog ref={dialog} className="cue-modal cue-recovery" aria-labelledby="cue-recovery-heading"
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key !== 'Escape') return;
      // Chrome can close a dialog on a second Escape without asking, even during a repair.
      event.preventDefault();
      close();
    }}
    onCancel={event => {event.preventDefault(); close();}}>
    <h2 ref={heading} id="cue-recovery-heading" tabIndex={-1}>{headingText}</h2>
    <p className="cue-recovery-title">{reviewed?.title ?? title}</p>
    <p role="status">{status}</p>
    {step !== 'ready' ? <progress aria-label={headingText}/> : <>
      {problem && <p role="alert">{problem}</p>}
      {stale && <p role="alert">Cue couldn’t update the library, so it may show an old state.</p>}
      {reviewed ? <Review video={reviewed} accepted={masksAccepted} onAccept={setMasksAccepted}/> :
        report && overview && <Overview report={report} text={overview.text} onReview={review}/>}
      <footer>
        {reviewed ? <>
          <button type="button" className="cue-pill" onClick={() => review()}>Back</button>
          <button type="button" className="cue-pill cue-primary" disabled={!repairRequest(reviewed, masksAccepted)}
            onClick={() => void repair()}>{reviewed.action === 'restore' ? 'Restore version' : 'Set aside'}</button>
        </> : <>
          <button type="button" className="cue-pill" onClick={close}>Close</button>
          {stale && <button type="button" className="cue-pill" onClick={() => void refresh(request.current!.signal)}>Update library</button>}
          <button type="button" className="cue-pill" onClick={() => void check()}>Check again</button>
          {openable && <button type="button" className="cue-pill cue-primary" onClick={() => onOpen(done.id)}>Open video</button>}
        </>}
      </footer>
    </>}
    {(step === 'checking' || step === 'refreshing') && <footer>
      <button type="button" className="cue-pill" onClick={close}>Close</button>
    </footer>}
  </dialog>;
}

function Overview({report, text, onReview}: {
  report: DesktopRecovery;
  text: string;
  onReview: (video: DamagedVideo) => void;
}): React.ReactElement {
  return <>
    {report.damage && <p>{report.damage.message}</p>}
    <p>{text}</p>
    {report.videos.length > 0 && <ul>
      {report.videos.map(video => <li key={video.id}>
        <div>
          <strong>{video.title}</strong>
          {!canRepair(video) && <p>Cue found no complete version to restore. Its files were left as they are.</p>}
          <Files video={video}/>
        </div>
        {canRepair(video) && <button type="button" className="cue-pill" aria-label={'Review repair for ' + video.title}
          onClick={() => onReview(video)}>Review repair</button>}
      </li>)}
    </ul>}
  </>;
}

function Files({video: {files}}: {video: DamagedVideo}): React.ReactElement {
  return <details>
    <summary>{files.length === 1 ? '1 file affected' : files.length.toLocaleString() + ' files affected'}</summary>
    {files.map(({path, problem}) => <p key={path} title={path}>
      {describeFile(path)} · {problem === 'missing' ? 'Missing' : 'Damaged'}
    </p>)}
  </details>;
}

function Review({video, accepted, onAccept}: {
  video: DamagedVideo;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}): React.ReactElement {
  const version = video.action === 'restore' && video.revision ? describeRevision(video.revision) : undefined;
  return <>
    {version ? <>
      <section>
        <strong>{version.name}</strong>
        <p>{version.contents}</p>
      </section>
      <p>This becomes the current cut. Changes made after this version may not be in it.</p>
    </> : <p>The current cut stays as it is. The damaged versions leave its version history.</p>}
    {video.files.some(file => file.problem === 'damaged') && <p>Cue keeps the damaged files in the video’s folder.</p>}
    <Files video={video}/>
    {video.masksUncertain && <section className="cue-recovery-warning">
      <strong>Some privacy masks may be lost</strong>
      <p>Cue can’t read every mask in the missing or damaged files. Footage hidden only by those masks could become visible in this
        and other videos in the project. If you have a backup, restore it instead.</p>
      <label>
        <input type="checkbox" checked={accepted} onChange={event => onAccept(event.target.checked)}/>
        I understand masks may be missing. I’ll check the footage before I export or share it.
      </label>
    </section>}
  </>;
}
