import React from 'react';
import {createPortal} from 'react-dom';
import type {Turn} from './agentChat.ts';
import './editProgress.css';

type Props = {
  host:HTMLElement; stage?:HTMLElement|null; step?:string; problem?:string; preview:boolean;
  stop?:()=>void;
} & ({current:boolean; last?:Turn; review:()=>void; undo:()=>void} |
  {current?:never; last?:never; review?:never; undo?:never});

// The title bar refers to the picture being watched. Keep a disk failure visible
// even when the current picture is an unsaved suggestion.
export function EditProgress({host,stage,step,problem,preview,last,current,stop,review,undo}:Props) {
  const applied = current && last?.status==='applied';
  const waiting = current && last?.status==='proposed';
  const noChange = problem || last?.regenerate || (last?.status==='dismissed' ? 'You discarded the preview.' :
    last && !last.plan && !last.motion ? last.answer : '');
  const label = step || (preview ? 'Preview · Keep to save' : noChange ? 'No changes' :
    applied ? 'Applied' : waiting ? 'Ready to review' : last?.status==='undone' ? 'Undone' : '');
  if (!label) return null;
  return <>
    {createPortal(<div className="cue-work-state" role="status" title={step || (preview ?
      'Keep this preview to save or export it. Show tracks opens your saved cut.' : noChange || last?.plan?.summary)}>
      {step && <i aria-hidden="true"/>}<span>{label}</span>
      {!step && !preview && !noChange && (applied || waiting) &&
        <button type="button" onClick={applied ? undo : review}>{applied?'Undo':'Review'}</button>}
    </div>,host)}
    {stage?.parentElement && step && createPortal(<div className="cue-work-overlay">
      <i aria-hidden="true"/><span>{step}</span>
      {stop && <button type="button" className="cue-pill" title="Stop the request and keep your message" onClick={stop}>Stop</button>}
    </div>,stage.parentElement)}
  </>;
}
