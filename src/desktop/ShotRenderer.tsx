import React from 'react';
import {hasLocks} from '../../shared/motionTimeline.ts';
import {shotRendering, type EnginePin, type MotionScene} from '../../shared/scene.ts';
import {canDraw, type DrawingSkill} from '../../shared/skillRouting.ts';
import {useEditing} from './EditingContext.tsx';
import {matchesRenderer} from '../../shared/engineReview.ts';
import type {RendererCommand} from './rendererChat.ts';

type Props={
  scene:MotionScene; disabled:boolean; label:string;
  change:(command:RendererCommand,message:string,skill?:DrawingSkill)=>void;
};

export function ShotRenderer({scene,disabled,label,change}:Props):React.ReactElement|null {
  const {library}=useEditing();
  const engines=library.filter(canDraw);
  const rendering=shotRendering(scene);
  if (!engines.length && !rendering) return null;
  const {preference,by}=rendering ?? {};
  const saved=typeof preference==='object' && preference;
  const available=saved && engines.find(engine=>matchesRenderer(engine,saved));
  const value=saved ? available ? 'skill:'+available.id : 'missing' : preference ?? 'auto';
  const locked=hasLocks(scene);
  return <div className="engine-option" role="group" aria-label="Render this shot">
    <strong>{label}</strong>
    <select aria-label="Shot renderer" value={value} disabled={disabled || locked} onChange={event=>{
      const next=event.target.value;
      const skill=engines.find(engine=>'skill:'+engine.id===next);
      if (skill) change({action:'skill'},'Use '+skill.name+' for '+label,skill);
      else if (next==='auto' || next==='cue') change({action:next},'Use '+(next==='cue'?'Cue':'Auto')+' for '+label);
    }}>
      <option value="auto">Auto</option>
      <option value="cue">Cue</option>
      {saved && !available && <option disabled value="missing">{saved.id} · unavailable</option>}
      {engines.map(skill=><option key={skill.id} value={'skill:'+skill.id}>{skill.name} · {skill.engine.version}</option>)}
    </select>
    <button className="cue-pill" disabled={disabled || locked} type="button"
      onClick={()=>change({action:'regenerate'},'Regenerate '+label)}>Regenerate shot</button>
    <small>Rendered by {typeof by==='object'?by.id:'Cue'} · {locked ? 'Locked' :
      saved && !available ? 'Saved engine unavailable' : preference ? 'Pinned for this shot' : 'Automatic'}</small>
  </div>;
}

export function MissingEngine({pin,label,disabled,keep,preview,review}:{
  pin:EnginePin; label?:string; disabled:boolean; keep:()=>void; preview:()=>void; review:(skill:DrawingSkill)=>void;
}):React.ReactElement {
  const {library,manage}=useEditing();
  const installed=library.find(skill=>skill.id===pin.skill);
  const restored=library.filter(canDraw).find(item=>matchesRenderer(item,pin));
  const turnedOff=installed && !installed.enabled && installed.version===pin.pin && installed.engine?.digest===pin.digest;
  return <section className="motion-outgoing engine-access" aria-label="Missing shot engine">
    <h3>{restored ? 'Your engine is back' : 'How should I redraw this shot?'}</h3>
    <strong>{label}</strong>
    <p>This shot uses {pin.id} {pin.version} from {pin.skill} · {pin.pin.slice(0,7)}.
      {' '}{restored ? 'Review its inputs before continuing.' : turnedOff ? 'The skill is off.' :
        installed ? 'This copy doesn’t match the saved version.' : 'This skill isn’t installed.'}</p>
    <p>You can keep editing layers and export as usual. Previewing with Cue keeps the saved engine choice for next time.</p>
    <div className="studio-actions">
      <button className="cue-pill" disabled={disabled} onClick={keep}>Keep current shot</button>
      {restored ? <button className="cue-pill cue-primary" disabled={disabled} onClick={()=>review(restored)}>Review engine</button> :
        <button className="cue-pill" disabled={disabled} onClick={manage}>{turnedOff ? 'Manage skills' : 'Reinstall skill'}</button>}
      <button className="cue-pill" disabled={disabled} onClick={preview}>Preview with Cue</button>
    </div>
  </section>;
}
