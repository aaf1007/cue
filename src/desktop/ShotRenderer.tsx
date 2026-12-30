import React from 'react';
import {hasLocks} from '../../shared/motionTimeline.ts';
import {shotRendering, type MotionScene} from '../../shared/scene.ts';
import {canDraw, type DrawingSkill} from '../../shared/skillRouting.ts';
import {useEditing} from './EditingContext.tsx';
import {matchesRenderer, type RendererCommand} from './rendererChat.ts';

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
