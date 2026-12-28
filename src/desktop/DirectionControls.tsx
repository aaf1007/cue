import React, {useId, useRef, useState} from 'react';
import type {DirectionMode} from '../../shared/direction.ts';
import {changeSpecialist, rankSkills, type SkillChoice} from '../../shared/skillRouting.ts';
import {IconChat, IconCheck, IconChevron, IconPlay, IconSpark} from '../components/icons.tsx';
import {useEditing} from './EditingContext.tsx';
import './directionControls.css';

type Control = {disabled?:boolean; compact?:boolean};
type ModeProps = Control & {mode:DirectionMode; onChange:(mode:DirectionMode)=>void};
const modes = [
  {id:'quick',name:'Quick draft',icon:IconPlay,detail:'Make a cut and explain the choices. Skip the questions.'},
  {id:'direct',name:'Direct with me',icon:IconChat,detail:'Inspect the footage, pitch a playable cut and refine it together.'},
] as const;

export function ModePicker({mode,onChange,disabled,compact}:ModeProps):React.ReactElement {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const selected = modes.find(m=>m.id===mode)!;
  return <>
    <button className="direction-trigger" type="button" popoverTarget={id} aria-label={'Editing mode · '+selected.name}
      title={selected.detail} disabled={disabled} data-compact={compact}>
      <selected.icon size={15}/><span>{selected.name}</span><IconChevron size={13}/>
    </button>
    <div id={id} ref={menu} popover="auto" className="card direction-menu" aria-label="Editing mode" role="group"
      onKeyDown={e=>e.stopPropagation()}>
      {modes.map(m=><button type="button" key={m.id} aria-pressed={mode===m.id} onClick={()=>{
        menu.current?.hidePopover();
        onChange(m.id);
      }}>
        <m.icon size={17}/><span><b>{m.name}</b><small>{m.detail}</small></span>{mode===m.id && <IconCheck/>}
      </button>)}
      <p>Switch any time. Your cut and locked shots stay in place.</p>
    </div>
  </>;
}

type SkillProps = Control & {
  message:string; choice:SkillChoice; onChange:(value:SkillChoice)=>void;
  pinned?:string; onPin?:(lead?:string)=>void;
  onPreview?:(scope:'shot'|'unlocked')=>void; shot?:boolean;
};

export function SkillPicker({message,choice,onChange,pinned,onPin,onPreview,shot,disabled,compact}:SkillProps):React.ReactElement {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const {library,loading,manage} = useEditing();
  const available = library.filter(skill=>skill.enabled);
  const roles = rankSkills(library,message,choice);
  const lead = roles.find(role=>role.role==='lead');
  const specialists = roles.filter(role=>role.role==='specialist');
  const automatic = choice.lead === undefined;
  const unlinked = choice.lead && !available.some(s=>s.id===choice.lead);
  const title = unlinked ? 'Lead unavailable' : lead?.name ?? (automatic ? 'Auto' : 'Cue');
  const [query,setQuery] = useState('');
  const names = available.filter(s=>(s.name+' '+s.description).toLowerCase().includes(query.trim().toLowerCase()));
  const close = ():void => menu.current?.hidePopover();
  function choose(lead?:string | null):void {
    // Choosing Cue alone clears all automatic specialists. They can be added back individually.
    onChange(lead === null ? {lead,exclude:available.map(s=>s.id)} : lead ? {lead} : {});
  }
  return <>
    <button className="direction-trigger" type="button" popoverTarget={id} disabled={disabled || loading} data-compact={compact}
      aria-label={'Skills · '+title} title={roles.length ? roles.map(r=>r.name+' · '+r.role+' · '+r.reason).join('\n') :
        'Cue looks for skills that fit your message. Choose your own lead or add a specialist.'}>
      <IconSpark size={15}/><span>{(!compact || !lead) && 'Skills · '}{title}{specialists.length>0 && ' +'+specialists.length}</span><IconChevron size={13}/>
    </button>
    <div id={id} ref={menu} role="group" aria-label="Editing skills" className="card direction-menu" popover="auto"
      onKeyDown={e=>e.stopPropagation()} onToggle={e=>{if (e.newState==='closed') setQuery('');}}>
      <h3>Creative lead</h3>
      <p>One lead sets the direction. Specialists advise on their part of the edit.</p>
      <button type="button" aria-pressed={automatic} onClick={()=>choose()}>
        <IconSpark/><span><b>Auto</b><small>{automatic && lead ? lead.name+' · '+lead.reason : 'Match enabled skills to your message.'}</small></span>
        {automatic && <IconCheck/>}
      </button>
      <button type="button" aria-pressed={choice.lead===null} onClick={()=>choose(null)}>
        <span><b>Cue</b><small>Use the built-in workflow.</small></span>{choice.lead===null && <IconCheck/>}
      </button>
      {unlinked && <p role="status">That lead is unavailable. Cue will lead this request.</p>}
      {available.length>5 && <input type="search" aria-label="Search skills" placeholder="Search skills" value={query}
        onChange={event=>setQuery(event.target.value)}/>}
      {names.map(skill=>{
        const role = roles.find(item=>item.id===skill.id);
        return <button type="button" key={skill.id} data-lead={skill.id} aria-pressed={choice.lead===skill.id}
          title={skill.description} onClick={()=>choose(skill.id)}>
          <span><b>{skill.name}</b><small>{role ? role.reason : skill.description} · {skill.version.slice(0,7)}</small></span>
          {choice.lead===skill.id && <IconCheck/>}
        </button>;
      })}
      {onPin && (lead || pinned) && <button type="button" className="direction-link" onClick={()=>{
        if (pinned && (!lead || pinned===lead.id)) {onPin();choose();}
        else if (lead) {onPin(lead.id);choose(lead.id);}
      }}>{pinned && (!lead || pinned===lead.id) ? 'Unpin project lead' : 'Use '+lead?.name+' for this project'}</button>}
      {available.some(skill=>skill.id!==lead?.id) && <>
        <h3>Specialists · this request</h3>
        {names.filter(s=>s.id!==lead?.id).map(skill=>{
          const role = specialists.find(s=>s.id===skill.id);
          return <button type="button" key={skill.id} role="checkbox" aria-checked={!!role} title={skill.description}
            onClick={()=>onChange(changeSpecialist(choice,skill.id,!role))}>
            <span>{skill.name}{role && <small>{role.reason} · {skill.version.slice(0,7)}</small>}</span>{role && <IconCheck/>}
          </button>;
        })}
      </>}
      <p>{available.length ? 'Applies to your next request. Switching skills leaves your cut intact.' :
        'Import written editing guidance from a folder or GitHub.'}</p>
      {onPreview && !!lead && <div className="direction-preview">
        {shot && <button type="button" onClick={()=>{close();onPreview('shot');}}>Preview on shot</button>}
        <button type="button" onClick={()=>{close();onPreview('unlocked');}}>Preview unlocked shots</button>
      </div>}
      <button type="button" className="direction-link" onClick={()=>{close();manage();}}>{library.length?'Manage skills…':'Add a skill…'}</button>
    </div>
  </>;
}
