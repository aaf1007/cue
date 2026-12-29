import React, {useState} from 'react';
import {hasLocks} from '../../shared/motionTimeline.ts';
import type {EditDoc} from '../../shared/types.ts';
import type {MotionChoice} from './motionChoices.ts';

type Props = {
  choices:MotionChoice[];
  edit:EditDoc;
  busy:boolean;
  onTry:(step:MotionChoice,answer:'A'|'B'|'decide'|'rest')=>void;
  onLock:(id:string)=>void;
};

// One decision at a time, with a way back. Applying the current version
// is always available, even when the creator skips every question.
export function MotionOptions({choices,edit,busy,onTry,onLock}:Props):React.ReactElement|null {
  const [step,select] = useState(0);
  const choice = choices[step] ?? choices[0];
  if (!choice) return null;
  const scene = choice.kind==='opening' && edit.scenes?.find(s=>s.id===choice.scene);
  const locked = !!scene && hasLocks(scene);
  const next = (step+1)%choices.length;
  return <div className="motion-options">
    <strong>{choice.question}</strong>
    <small>{locked?'Unlock the opening in the inspector to try another version.':choice.pitch}</small>
    <div className="studio-actions">
      {(['A','B'] as const).map(key=><button className="cue-pill" key={key} disabled={busy || locked}
        aria-pressed={(choice.answer ?? 'A')===key} onClick={()=>onTry(choice,key)}
        title={choice.kind==='sound'?'Compare these cut sounds in playback':'Preview this opening at the same time and duration'}>
        {choice[key]}</button>)}
      {scene && !locked && <button className="cue-pill" disabled={busy}
        title="Keep this opening fixed through later changes" onClick={()=>{onLock(scene.id);select(next);}}>Lock opening</button>}
    </div>
    <div className="studio-actions">
      {!locked && <button className="cue-pill" disabled={busy} title="Try Cue’s recommended version for this choice"
        onClick={()=>onTry(choice,'decide')}>You decide</button>}
      <button className="cue-pill" disabled={busy} title="Keep your choices and let Cue resolve the remaining ones in Quick draft"
        onClick={()=>onTry(choice,'rest')}>Handle the rest</button>
      {choices.length>1 && <button className="cue-pill" disabled={busy} onClick={()=>select(next)}>
        {choices[next].kind==='sound'?'Review sound':'Review opening'}</button>}
    </div>
  </div>;
}
