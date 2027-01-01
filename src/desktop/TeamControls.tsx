import React, {useState} from 'react';
import {effortName, MODELS, type ModelId} from '../../shared/assistant.ts';
import {maxBots, maxBrief, maxInstructions, type Bot, type Invitation} from '../../shared/team.ts';
import {IconClose, IconPlus} from '../components/icons.tsx';
import {ModelPicker, modelEffort} from './ModelPicker.tsx';
import {PixelCamera} from './PixelArt.tsx';
import {speakers, validBudget, validTeam, type Assignment, type Routine, type TeamSettings} from './teamPlan.ts';
import type {Team, TeamStore} from './teamStore.ts';
import {useDesktopDialog} from './useDesktopDialog.ts';
import './teamControls.css';

const starters:Invitation[]=[
  {name:'Director',instructions:'Find a strong angle for the audience. Give the editor a short, specific shot plan.'},
  {name:'Editor',instructions:'Shape the idea into a tight sequence. Write concise copy that reads well on a phone.'},
];
export function botModel(id:ModelId):string {
  return MODELS.find(model=>model.id===id)!.label;
}
export function BotIcon({index}:{index:number}):React.ReactElement {
  return <span aria-hidden="true" className="team-avatar" data-color={index%maxBots}><PixelCamera/></span>;
}
function BotFields({bot,index,onChange,remove}:{
  bot:Bot; index:number; onChange:(next:Bot)=>void; remove?:()=>void;
}) {
  return <div className="team-bot-fields">
    <div><BotIcon index={index}/>
      <input aria-label={'Bot '+(index+1)+' name'} value={bot.name} maxLength={24} placeholder="Name" required
        onChange={event=>onChange({...bot,name:event.target.value})}/>
      <ModelPicker value={bot.model} label={'Model for '+(bot.name||'bot '+(index+1))}
        effortChoice={{value:bot.effort,change:effort=>onChange({...bot,effort})}}
        onChange={model=>onChange({...bot,model,effort:modelEffort(model)})}/>
      {remove && <button type="button" className="cue-icon" aria-label={'Remove '+bot.name} onClick={remove}><IconClose/></button>}
    </div>
    <textarea aria-label={'Bot '+(index+1)+' instructions'} value={bot.instructions} required rows={2} maxLength={maxInstructions}
      placeholder="What should this bot contribute?" onChange={event=>onChange({...bot,instructions:event.target.value})}/>
  </div>;
}

type Common={book:TeamStore; onClose:()=>void};
type TeamProps=Common & {room?:Team; model:ModelId; onSelect:(id:string)=>void};
export function TeamForm({book,room,model,onSelect,onClose}:TeamProps) {
  const dialog=useDesktopDialog({onClose});
  const [name,setName]=useState(room?.settings.name??'');
  const [notes,setNotes]=useState(room?.settings.notes??'');
  const [budget,setBudget]=useState(room?.settings.budget?.toString()??'');
  const [bots,setBots]=useState<Bot[]>(()=>room?.settings.bots??starters.map(bot=>({...bot,model,effort:modelEffort(model)})));
  const [action,confirmAction]=useState<'clear'|'delete'>();
  const [error,setError]=useState('');
  const title=action==='clear'?'Clear this chat?':action==='delete'?'Delete this team?':room?'Edit team':'New team';
  function save() {
    try {
      if (action==='delete' && room) book.remove(room.id);
      else if (action==='clear' && room) book.clear(room.id);
      else {
        const settings={name:name.trim(),notes:notes.trim(),bots,...(budget && {budget:Number(budget)})};
        if (!validBudget(settings.budget)) {
          throw new Error('Choose a whole token threshold from 1 to 1,000,000 or leave it blank.');
        }
        if (!validTeam(settings)) throw new Error('Use a team name and distinct bot names. Start each handle with a letter and skip spaces. Give each bot instructions.');
        if (room) book.edit(room.id,settings);
        else onSelect(book.create(settings));
      }
      onClose();
    } catch(error) {setError((error as Error).message);}
  }
  return <dialog {...dialog} aria-label={title} className="cue-modal team-form">
    <h2>{title}</h2>
    {action==='clear' ? <p>This removes every message, invitation and unsaved storyboard in {room?.settings.name}.
      Your members, shared instructions and saved videos stay.{room?.routine && ' This team’s schedule will turn off.'}</p>
      : action==='delete' ? <p>This removes the team, its chat and its schedule. Videos in your library stay in place.</p> : <>
      <label>Team name<input aria-label="Team name" autoFocus value={name} maxLength={48} placeholder="My Shorts team"
        onChange={event=>setName(event.target.value)}/></label>
      <label>Shared instructions <small>Optional</small>
        <textarea rows={2} maxLength={maxInstructions} placeholder="Our audience, voice and creative direction" value={notes}
          onChange={event=>setNotes(event.target.value)}/></label>
      <div className="team-form-row"><strong>Members</strong>
        <button className="cue-pill" disabled={bots.length>=maxBots}
          onClick={()=>setBots([...bots,{name:'',instructions:'',model:bots[0].model,effort:bots[0].effort}])}><IconPlus/>Add bot</button></div>
      {bots.map((bot,index)=><BotFields key={index} {...{bot,index}}
        remove={bots.length>1?()=>setBots(bots.filter((_,i)=>i!==index)):undefined}
        onChange={next=>setBots(bots.map((item,i)=>index===i?next:item))}/>)}
      <label>Token threshold per round <small>Optional</small>
        <input type="number" value={budget} min={1} max={1000000} placeholder="No threshold" onChange={event=>setBudget(event.target.value)}/></label>
      <p>Cue stops between calls if usage reaches your threshold or goes unreported. One call can exceed the threshold.</p>
    </>}
    <footer>
      {!action && room?.routine && <p className="team-consent">Saving changes turns off this team’s schedule.</p>}
      {error && <p role="alert">{error}</p>}
      {room && !action && <>
        <button className="cue-pill team-delete" onClick={()=>confirmAction('delete')}>Delete team…</button>
        {!!room.rounds.length && <button className="cue-pill" onClick={()=>confirmAction('clear')}>Clear chat…</button>}
      </>}
      <button className="cue-pill" onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-primary" onClick={save}>{action==='clear'?'Clear chat':action==='delete'?'Delete team':room?'Save team':'Create team'}</button>
    </footer>
  </dialog>;
}

export type Proposal={invite:Invitation; round:string; index:number; author:string; model:ModelId};
export function InvitationForm({room,book,onClose,proposal}:Common & {room:Team; proposal:Proposal}) {
  const dialog=useDesktopDialog({onClose});
  const [bot,setBot]=useState<Bot>({...proposal.invite,model:proposal.model,effort:modelEffort(proposal.model)});
  const [error,setError]=useState('');
  function approve() {
    try {
      book.decide(room.id,proposal.round,proposal.index,bot);
      onClose();
    } catch(error) {setError((error as Error).message);}
  }
  return <dialog {...dialog} className="cue-modal team-form" aria-label="Review new bot">
    <h2>Invite to {room.settings.name}?</h2>
    <p>{proposal.author} suggested this bot. Check its instructions and choose the account it will use.</p>
    <BotFields bot={bot} index={room.settings.bots.length} onChange={setBot}/>
    <p>Joining sends nothing. In future rounds this bot can receive the brief, shared instructions and earlier replies from that round. No access to your library.</p>
    <footer>
      {room.routine && <p className="team-consent">Adding a member turns off this team’s schedule.</p>}
      {error && <p role="alert">{error}</p>}
      <button className="cue-pill" onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-primary" onClick={approve}>Approve and add</button></footer>
  </dialog>;
}

const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export function OutputChoice({value,onChange}:{value:Assignment['output']; onChange:(next:Assignment['output'])=>void}) {
  return <select aria-label="Team output" value={value} onChange={event=>onChange(event.target.value as Assignment['output'])}>
    <option value="chat">Chat only</option>
    <option value="review">Review storyboard</option>
    <option value="create">Create video project</option>
  </select>;
}

export function recipients(settings:TeamSettings,brief:string):Bot[]|string {
  try {return speakers(settings,brief.trim()||'Team');}
  catch(error) {return (error as Error).message;}
}

export function Recipients({bots,budget}:{bots:Bot[]; budget?:number}) {
  return <div className="team-access">
    <strong>{bots.length} {bots.length===1?'call':'calls'} per round</strong>
    {bots.map(bot=><span key={bot.name}>{bot.name} · {botModel(bot.model)}{bot.effort && ' · '+effortName(bot.effort)}</span>)}
    <p>Each provider gets the brief, team notes, that bot’s instructions, participant names and earlier replies in this round. Your media and previous rounds stay here.</p>
    {budget && <p>Cue checks the {budget.toLocaleString()} token threshold between calls. One call can exceed it.</p>}
  </div>;
}

export function ScheduleForm({book,room,onClose}:Common & {room:Team}) {
  const dialog=useDesktopDialog({onClose});
  const [plan,set]=useState<Routine>(room.routine?.plan??{day:1,time:'09:00',brief:'',output:'chat'});
  const [error,setError]=useState('');
  const bots=recipients(room.settings,plan.brief);
  const problem=book.full ? 'Team history is full. Clear a chat before scheduling more rounds.' :
    typeof bots==='string'?bots:error;
  function apply(value?:Routine) {
    try {
      if (book.room(room.id).settings!==room.settings) throw new Error('The team changed. Review its schedule again.');
      book.schedule(room.id,value);
      onClose();
    } catch(error) {setError((error as Error).message);}
  }
  return <dialog {...dialog} className="cue-modal team-form team-schedule" aria-label="Team schedule">
    <h2>Schedule {room.settings.name}</h2>
    <div className="team-form-row">
      <select aria-label="Repeat" value={plan.day} onChange={event=>set({...plan,day:event.target.value==='daily'?'daily':Number(event.target.value)})}>
        <option value="daily">Every day</option>
        {days.map((day,i)=><option value={i} key={day}>Every {day}</option>)}
      </select>
      <input aria-label="Local time" type="time" value={plan.time} onChange={event=>set({...plan,time:event.target.value})}/>
    </div>
    <label>Recurring brief<textarea aria-label="Recurring brief" rows={3} value={plan.brief} maxLength={maxBrief}
      placeholder="Pitch three Reel ideas for this week." onChange={event=>set({...plan,brief:event.target.value})}/></label>
    <label>Output<OutputChoice value={plan.output} onChange={output=>set({...plan,output})}/></label>
    {typeof bots!=='string' && <Recipients bots={bots} budget={room.settings.budget}/>}
    <footer>
      <p className="team-consent">Runs automatically on this Mac using your connected accounts. Cue runs one missed round after waking or reopening.
        {plan.output==='create' && ' Each run saves a new video with editable title cards.'}</p>
      {problem && <p role="alert">{problem}</p>}
      {room.routine && <button className="cue-pill team-delete" onClick={()=>apply()}>Turn off</button>}
      <button className="cue-pill" onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-primary" disabled={book.full || !plan.time || !plan.brief.trim() || typeof bots==='string'}
        onClick={()=>apply({...plan,brief:plan.brief.trim()})}>{room.routine?'Save schedule':'Enable schedule'}</button>
    </footer>
  </dialog>;
}
