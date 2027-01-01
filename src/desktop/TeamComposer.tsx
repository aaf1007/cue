import React, {useId, useState, type RefObject} from 'react';
import {maxBrief} from '../../shared/team.ts';
import {IconChevron, IconSend} from '../components/icons.tsx';
import {BotIcon, OutputChoice, Recipients, botModel, recipients} from './TeamControls.tsx';
import type {Assignment, TeamSettings} from './teamPlan.ts';
import './teamComposer.css';

type Props={
  settings:TeamSettings; value:Assignment; onChange:(value:Assignment)=>void;
  input:RefObject<HTMLTextAreaElement|null>; onSend:()=>void; disabled:boolean;
};
export function TeamComposer({settings,value,onChange,input,onSend,disabled}:Props) {
  const {brief,output}=value;
  const [show,setShow]=useState(false);
  const [cursor,setCursor]=useState(0);
  const [pick,choose]=useState(0);
  const list=useId();
  const query=brief.slice(0,cursor).match(/(?<![\p{L}\p{N}\p{M}_])@([\w-]*)$/u)?.[1]?.toLowerCase();
  const matches=query===undefined ? [] : settings.bots.filter(bot=>bot.name.toLowerCase().startsWith(query));
  const index=Math.min(pick,matches.length-1);
  const bots=recipients(settings,brief);
  const count=typeof bots==='string' ? 0 : bots.length;
  const blocked=disabled || !brief.trim() || !count;
  function mention(name:string) {
    const before=brief.slice(0,cursor-(query?.length??0))+name+' ';
    const next=before+brief.slice(cursor);
    if (next.length>maxBrief) return;
    onChange({...value,brief:next});
    setCursor(0);
    requestAnimationFrame(()=>{
      input.current?.focus();
      input.current?.setSelectionRange(before.length,before.length);
    });
  }
  return <section className="team-compose" aria-label="Group message">
    {show && typeof bots!=='string' && <Recipients bots={bots} budget={settings.budget}/>}
    <div className="team-input">
      {!!matches.length && <div id={list} className="team-mentions" role="listbox" aria-label="Mention a bot">
        {matches.map((bot,i)=><button key={bot.name} id={list+i} role="option" aria-selected={index===i}
          onMouseDown={event=>event.preventDefault()} onClick={()=>mention(bot.name)}>
          <BotIcon index={settings.bots.indexOf(bot)}/>@{bot.name}<small>{botModel(bot.model)}</small>
        </button>)}
      </div>}
      <textarea aria-label="Message team" ref={input} rows={2} maxLength={maxBrief} placeholder="Message everyone or type @ to pick a bot"
        value={brief} aria-controls={matches.length?list:undefined} aria-activedescendant={matches.length?list+index:undefined}
        onChange={event=>{onChange({...value,brief:event.target.value});setCursor(event.target.selectionStart);choose(0);}}
        onClick={event=>setCursor(event.currentTarget.selectionStart)}
        onKeyDown={event=>{
          if (event.nativeEvent.isComposing) return;
          const {key}=event;
          if (matches.length && (key==='ArrowUp' || key==='ArrowDown')) {
            event.preventDefault();
            choose((index+(key==='ArrowDown'?1:-1)+matches.length)%matches.length);
          } else if (key==='Enter' && !event.shiftKey) {
            event.preventDefault();
            if (matches.length) mention(matches[index].name);
            else if (!blocked) onSend();
          } else if (key==='Escape' || key.startsWith('Arrow') || key==='Tab') setCursor(0);
        }}/>
      <div className="team-send">
        <OutputChoice value={output} onChange={next=>onChange({...value,output:next})}/>
        <button className="cue-pill" disabled={!count} aria-expanded={show && !!count} title="What the team receives" onClick={()=>setShow(!show)}>
          {count} {count===1?'call':'calls'}<IconChevron size={12}/>
        </button>
        <button className="cue-pill cue-primary" disabled={blocked} onClick={onSend}>Send<IconSend size={15}/></button>
      </div>
    </div>
    {typeof bots==='string' ? <small role="alert">{bots}</small> :
      <small>{output==='create'?'Saves a new editable video. ':output==='review'?'You choose whether to save the storyboard. ':''}Text only · Uses the selected accounts</small>}
  </section>;
}
