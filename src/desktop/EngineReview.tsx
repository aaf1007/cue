import React from 'react';
import type {EngineReview} from '../../shared/engineReview.ts';
import type {ShotRendering} from '../../shared/scene.ts';
import type {DrawingSkill} from '../../shared/skillRouting.ts';
import {engineAccess, shortVersion} from './skillLibrary.ts';
import './engineReview.css';

type Mode=ShotRendering['mode'];

export function EngineMode({skill,mode,disabled,change}:{
  skill:DrawingSkill; mode:Mode; disabled:boolean; change:(mode:Mode)=>void;
}):React.ReactElement {
  return <div className="engine-option" role="group" aria-label="Rendering preference">
    <strong>{skill.engine.id}</strong>
    <div className="engine-options">
      <button type="button" aria-pressed={mode==='auto'} disabled={disabled} onClick={()=>change('auto')}>Auto</button>
      <button type="button" aria-pressed={mode==='prefer'} disabled={disabled} onClick={()=>change('prefer')}>Prefer skill’s engine</button>
    </div>
    <small>{mode==='auto' ? 'Cue picks the best fit for each shot.' : 'Use the skill where it fits. Cue fills the gaps.'}</small>
  </div>;
}

export function EngineApproval({review,disabled,cancel,approve,usePlan}:{
  review:EngineReview; disabled:boolean; cancel:()=>void; approve:()=>void; usePlan?:()=>void;
}):React.ReactElement {
  const {engine,inputs,cue,skill,override}=review;
  const first=inputs[0];
  return <section className="motion-outgoing engine-access" aria-label="Review engine access">
    <h3>{first ? 'Review local engine' : 'Cue can draw every shot'}</h3>
    <p>{skill.id} · {shortVersion(skill.version)} · {engine.id} {engine.version}</p>
    {first && <>
      <b>{inputs.length===1 ? 'Shot '+first.shot : inputs.length+' shots'} · {first.width} × {first.height} · {first.fps} fps</b>
      <p>{override ? 'Keep this engine for this shot until you switch it or choose Auto.' :
        'Cue will keep the timing and fill any unsupported shots.'}</p>
      <p>This run stays on your Mac. The engine can read</p>
      <ul>{engineAccess(engine).map(line=><li key={line}>{line}</li>)}</ul>
      <details><summary>Exact inputs</summary>
        <pre tabIndex={0}>{JSON.stringify(inputs,null,2)}</pre>
        <small>Engine digest · {engine.digest}</small>
      </details>
    </>}
    {cue.length>0 && <details open={cue.length<=3 || !first}>
      <summary>Cue keeps {cue.length===1?'one shot':cue.length+' shots'}</summary>
      <ul>{cue.map(({shot,reason})=><li key={shot}>Shot {shot} · {reason}</li>)}</ul>
    </details>}
    <div className="studio-actions">
      <button className="cue-pill" disabled={disabled} onClick={cancel}>Cancel</button>
      {usePlan && first && <button className="cue-pill" disabled={disabled} onClick={usePlan}>Use Cue draft</button>}
      <button className="cue-pill cue-primary" disabled={disabled} onClick={approve}>{first?'Render preview':'Preview with Cue'}</button>
    </div>
  </section>;
}
