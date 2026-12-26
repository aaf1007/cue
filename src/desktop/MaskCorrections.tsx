import React, {useLayoutEffect, useRef, useState} from 'react';
import type {MaskCorrection, MaskCorrectionResult, MaskCorrectionReview, MaskShape} from '../../shared/maskCorrections.ts';
import {HttpError} from '../api.ts';
import {desktopApi} from './api.ts';
import {describeMask, sourceRange} from './maskComparison.ts';
import './maskCorrections.css';

type Props = {
  videoId: string;
  onFlush: () => Promise<string>;
  onChanged: () => Promise<void>;
  onClose: () => void;
};

type Step =
  | {kind: 'loading' | 'applying'}
  | {kind: 'review'; review: MaskCorrectionReview}
  | {kind: 'error'; message: string}
  | {kind: 'done'; shot: number; result: MaskCorrectionResult; stale: boolean};

const saveProblem = 'Cue couldn’t save or verify this cut. Check the editor’s save status before reviewing again.';
const changed = 'The cut, recording or protections changed, or this review expired. Review the saved cut again.';
const uncertain = 'The correction may have been applied. Review the saved cut again to check which earlier masks remain.';

export function MaskCorrections(props: Props): React.ReactElement {
  return <CorrectionDialog key={props.videoId} {...props}/>;
}

function CorrectionDialog({videoId, onFlush, onChanged, onClose}: Props): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const applying = useRef(false);
  const [step, setStep] = useState<Step>({kind: 'loading'});

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    void check();
    return () => {
      request.current?.abort();
      modal.close();
    };
  }, []);

  useLayoutEffect(() => {
    dialog.current!.scrollTop = 0;
    heading.current?.focus();
  }, [step]);

  function close(): void {
    if (applying.current) return;
    request.current?.abort();
    onClose();
  }

  async function check(): Promise<void> {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const {signal} = controller;
    setStep({kind: 'loading'});
    let message = saveProblem;
    try {
      const base = await onFlush();
      if (signal.aborted) return;
      message = 'Cue couldn’t verify the masks. Check the saved cut and its recordings, then review again.';
      const review = await desktopApi.reviewMasks(videoId, base, signal);
      if (signal.aborted) return;
      if (review.base !== base) return setStep({kind: 'error', message: changed});
      if (!review.warning || !Array.isArray(review.choices) || review.choices.some(choice =>
        !choice.token || !choice.previous.length || !Array.isArray(choice.current) || typeof choice.stillProtected !== 'boolean')) {
        return setStep({kind: 'error', message});
      }
      setStep({kind: 'review', review});
    } catch {
      if (!signal.aborted) setStep({kind: 'error', message});
    }
  }

  async function refresh(shot: number, result: MaskCorrectionResult): Promise<void> {
    setStep({kind: 'applying'});
    let stale = false;
    try {
      await onChanged();
    } catch {
      stale = true;
    }
    setStep({kind: 'done', shot, result, stale});
  }

  async function release(choice: MaskCorrection): Promise<void> {
    if (step.kind !== 'review' || applying.current) return;
    const {base} = step.review;
    const signal = request.current!.signal;
    applying.current = true;
    setStep({kind: 'applying'});
    let sent = false;
    try {
      const live = await onFlush();
      if (signal.aborted) return;
      if (live !== base) return setStep({kind: 'error', message: changed});
      sent = true;
      const result = await desktopApi.correctMask(videoId, base, choice.token);
      if (result.base !== base || typeof result.stillProtected !== 'boolean' ||
        (result.remainingProblem !== null && typeof result.remainingProblem !== 'string')) {
        return setStep({kind: 'error', message: uncertain});
      }
      // The protection event can rerender or unmount the dialog before the write answers.
      await refresh(choice.shot, result);
    } catch (error) {
      const refused = error instanceof HttpError && error.status === 409;
      setStep({kind: 'error', message: !sent ? saveProblem : refused ? changed : uncertain});
    } finally {
      applying.current = false;
    }
  }

  const title = step.kind === 'done' ? 'Shot ' + step.shot + ' updated'
    : step.kind === 'applying' ? 'Updating protection…' : 'Review earlier masks';
  return <dialog ref={dialog} className="cue-modal cue-mask-review" aria-labelledby="cue-mask-heading"
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    }}
    onCancel={event => {event.preventDefault(); close();}}>
    <h2 ref={heading} id="cue-mask-heading" tabIndex={-1}>{title}</h2>
    {step.kind === 'loading' && <p role="status">Checking the saved cut…</p>}
    {step.kind === 'applying' && <p role="status">Keep Cue open until the update finishes.</p>}
    {step.kind === 'error' && <p role="alert">{step.message}</p>}
    {step.kind === 'review' && <Review review={step.review} onClose={close} onRelease={release}/>}
    {step.kind === 'done' && <>
      <p role="status">{step.result.stillProtected
        ? 'The recording is still protected by other masks. Earlier areas may now be visible.'
        : 'The last protection on this recording was removed. Previews and future sharing of frames and speech are now possible.'}</p>
      {step.result.remainingProblem && <p role="alert">{step.result.remainingProblem}</p>}
      {step.stale && <p role="alert">The correction was saved, but the editor may still show the old masks.</p>}
    </>}
    {step.kind !== 'review' && step.kind !== 'applying' && <footer>
      <button type="button" className="cue-pill" onClick={close}>Close</button>
      {step.kind === 'done' && step.stale
        ? <button type="button" className="cue-pill" onClick={() => void refresh(step.shot, step.result)}>Refresh editor</button>
        : step.kind !== 'loading' && <button type="button" className="cue-pill" onClick={() => void check()}>Review again</button>}
    </footer>}
  </dialog>;
}

function Review({review, onClose, onRelease}: {
  review: MaskCorrectionReview;
  onClose: () => void;
  onRelease: (choice: MaskCorrection) => Promise<void>;
}): React.ReactElement {
  const [index, setIndex] = useState(0);
  const [accepted, setAccepted] = useState(false);
  const choice = review.choices[index];
  return <>
    {review.limitation && <p>{review.limitation}</p>}
    {choice ? <>
      <div className="cue-mask-shot">
        {review.choices.length === 1 ? <strong>Shot {choice.shot}</strong> :
          <select aria-label="Shot to review" value={index} onChange={event => {
            setAccepted(false);
            setIndex(Number(event.target.value));
          }}>
            {review.choices.map(({shot}, i) => <option key={shot} value={i}>Shot {shot}</option>)}
          </select>}
        <span>Times are from the original recording.</span>
      </div>
      <div className="cue-mask-pair">
        <Masks title="Earlier masks to release" shapes={choice.previous}/>
        <Masks title="Masks in the saved shot" shapes={choice.current}/>
      </div>
      <section className="cue-mask-warning">
        <strong>{choice.stillProtected ? 'The recording will stay protected' : 'This removes the last protection on this recording'}</strong>
        <p>{review.warning}</p>
        {choice.remainingProblem && <p><b>After this change</b> · {choice.remainingProblem}</p>}
      </section>
      <label className="cue-mask-consent">
        <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/>
        I want to release the earlier masks shown for shot {choice.shot}. Previously hidden areas may become visible across cuts.
      </label>
    </> : <p role="status">No earlier masks can be released from this cut. Other protections may still apply.</p>}
    <footer>
      <button type="button" className="cue-pill" onClick={onClose}>{choice ? 'Cancel' : 'Close'}</button>
      {choice && <button type="button" className="cue-pill cue-primary" disabled={!accepted}
        onClick={() => {if (accepted) void onRelease(choice);}}>Release earlier masks</button>}
    </footer>
  </>;
}

function Masks({title, shapes}: {title: string; shapes: MaskShape[]}): React.ReactElement {
  return <section>
    <h3>{title} · {shapes.length}</h3>
    {!shapes.length && <p>No saved masks on this shot.</p>}
    {shapes.map((shape, index) => {
      const {box, width, height} = shape;
      const {position, size, framing} = describeMask(shape);
      return <figure key={index}>
        <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} style={{width: `min(100%, ${106 * width / height}px)`}}>
          <rect x={box.x * width} y={box.y * height} width={box.w * width} height={box.h * height}
            fill="currentColor" fillOpacity=".23" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
        </svg>
        <figcaption>
          <strong>{sourceRange(box)}</strong>
          <span>{position}</span>
          <span>Size {size}</span>
          <span>{framing}</span>
        </figcaption>
      </figure>;
    })}
  </section>;
}
