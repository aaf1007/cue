import React, {useLayoutEffect, useRef, useState} from 'react';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {ModelId} from '../../shared/assistant.ts';
import {maxBots, maxBrief} from '../../shared/team.ts';
import {IconGear, IconPause, IconPlay, IconPlus, IconStop} from '../components/icons.tsx';
import {TeamForm, ScheduleForm, InvitationForm, BotIcon, botModel, type Proposal} from './TeamControls.tsx';
import {TeamComposer} from './TeamComposer.tsx';
import type {TeamsState} from './useTeams.ts';
import type {Assignment} from './teamPlan.ts';
import type {Team} from './teamStore.ts';
import './teams.css';

type Props={state:TeamsState; videos:DesktopVideo[]; model:ModelId; onOpen:(id:string)=>void};
type Panel='new'|'edit'|'schedule'|Proposal;
const blank:Assignment={brief:'',output:'chat'};
const when=(ms:number)=>new Date(ms).toLocaleString(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});

export function Teams(props:Props) {
  const {book,teams,paused,runner,activity,selected,select}=props.state;
  const [panel,setPanel]=useState<Panel>();
  const [error,report]=useState('');
  const room=teams.find(team=>team.id===selected)??teams[0];
  const working=teams.find(team=>team.id===activity?.id);
  const controls={book,onClose:()=>setPanel(undefined),model:props.model};
  function pause() {
    if (!paused) runner.stop();
    try {book.pause(!paused);report('');} catch(error) {report((error as Error).message);}
  }
  return <>
    <header className="cue-bar team-bar">
      <h1>Teams</h1>
      {room && <>
        <select aria-label="Current team" value={room.id} onChange={event=>{select(event.target.value);report('');}}>
          {teams.map(item=><option key={item.id} value={item.id}>{item.settings.name}</option>)}
        </select>
        <button className="cue-icon" aria-label="New team" title="New team" onClick={()=>setPanel('new')}><IconPlus/></button>
        <button className="cue-pill" onClick={pause}>{paused?<IconPlay/>:<IconPause/>}{paused?'Resume all':'Pause all'}</button>
      </>}
    </header>
    <main className="cue-page cue-panel cue-teams">
      {(book.warning || error) && <p role="alert">{book.warning || error}</p>}
      {book.full && <p role="alert">Team history is full. Rounds are on hold. Save any storyboards you want, then choose Edit team → Clear chat.</p>}
      {paused && <div className="team-status">Teams are paused. Missed rounds will be skipped when you resume.</div>}
      {activity && working && <div className="team-status" role="status">
        {working.settings.name} · {activity.checking?'Checking accounts…':activity.speaker?activity.speaker+' is working…':'Saving video…'}
        {(activity.speaker || activity.checking) && <button className="cue-pill" onClick={()=>runner.stop()}><IconStop/>Stop</button>}
      </div>}
      {room ? <Room key={room.id} {...props} room={room} show={setPanel}/> :
        !book.warning && <section className="team-start">
          <div className="team-portraits">{[2,0,1].map(index=><BotIcon key={index} index={index}/>)}</div>
          <h2>Who’s on your team?</h2>
          <p>Give a director and an editor one brief. Watch them trade ideas, then open their storyboard as an editable video.</p>
          <button className="cue-pill cue-primary" onClick={()=>setPanel('new')}><IconPlus/>Create a team</button>
        </section>}
      {(panel==='new' || panel==='edit') && <TeamForm {...controls} onSelect={select} room={panel==='edit'?room:undefined}/>}
      {room && panel==='schedule' && <ScheduleForm {...controls} room={room}/>}
      {room && typeof panel==='object' && <InvitationForm {...controls} room={room} proposal={panel}/>}
    </main>
  </>;
}

function Room({state,room,videos,onOpen,show}:Props & {room:Team; show:(panel:Panel)=>void}) {
  const {book,runner,drafts,activity,paused}=state;
  const {settings,rounds,id,routine}=room;
  const [task,setTask]=useState(()=>drafts.get(id)??blank);
  const [error,report]=useState('');
  const input=useRef<HTMLTextAreaElement>(null);
  const log=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  const bottom=useRef(0);
  const last=rounds.at(-1);
  const [showCount,showMore]=useState(24);
  const busy=activity?.id===id;
  const locked=!!activity || paused;
  useLayoutEffect(()=>{
    const node=log.current!;
    const toLatest=()=>{
      bottom.current=node.scrollHeight-node.clientHeight;
      if (follow.current) node.scrollTop=bottom.current;
    };
    toLatest();
    const observer=new ResizeObserver(toLatest);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[last,busy]);
  function change(next:Assignment) {
    drafts.set(id,next);
    setTask(next);
    report('');
  }
  function start(brief:string,output:Assignment['output']='chat') {
    change({brief,output});
    requestAnimationFrame(()=>{
      input.current?.focus();
      input.current?.setSelectionRange(brief.length,brief.length);
    });
  }
  function quote(text:string) {
    const brief=[task.brief,'“'+text.replaceAll('@','＠')+'”'].filter(Boolean).join('\n')+'\n';
    if (brief.length>maxBrief) return report('This reply won’t fit. Copy the part you want to include.');
    change({...task,brief});
    input.current?.focus();
  }
  async function send() {
    const before=book.room(id).rounds.length;
    follow.current=true;
    const sent=runner.send(id,{...task,brief:task.brief.trim()});
    if (book.room(id).rounds.length>before) change(blank);
    try {await sent;} catch(error) {report((error as Error).message);}
  }
  return <div className="team-room">
    <div className="team-chat">
      <div className="team-history" role="log" aria-label="Team conversation" ref={log}
        onScroll={({currentTarget:node})=>{
          // A scroll from the last layout can land before the resize callback.
          // Only treat movement inside the measured layout as user scrolling.
          if (node.scrollHeight-node.clientHeight===bottom.current) follow.current=bottom.current-node.scrollTop<32;
        }}>
        {!last && <section className="team-start">
          <div className="team-portraits">{settings.bots.map((bot,i)=><BotIcon key={bot.name} index={i}/>)}</div>
          <h2>What should we make?</h2>
          <p>Give {settings.name} a brief. Each bot gets one turn and can build on the replies above it.</p>
          <button className="cue-pill" disabled={!!task.brief} onClick={()=>start('Pitch three hooks for a video about ')}>Pitch three hooks</button>
          <button className="cue-pill" disabled={!!task.brief} onClick={()=>start('Storyboard a 15-second Reel about ','review')}>Storyboard a Reel</button>
        </section>}
        {rounds.length>showCount && <button className="cue-pill team-earlier" onClick={()=>showMore(showCount+24)}>Show earlier rounds</button>}
        {rounds.slice(-showCount).map(round=>{
          const active=activity?.round===round.id;
          const video=videos.find(item=>item.id==='v-'+round.id);
          return <article key={round.id}>
            <div className="team-stamp">{round.scheduled?'Scheduled · ':''}{when(round.started)}</div>
            <p className="team-own">{round.assignment.brief}</p>
            {round.lines.map((line,i)=>{
              const {invite,draft}=line;
              return <div className="team-reply" key={line.name}>
                <BotIcon index={Math.max(0,settings.bots.findIndex(bot=>bot.name===line.name))}/>
                <div>
                  <header><strong>{line.name}</strong> <small>{botModel(line.model)}{line.tokens!==undefined && ' · '+line.tokens.toLocaleString()+' tokens'}</small>
                    <button className="team-quote" onClick={()=>quote(line.text)}>Quote</button></header>
                  <p>{line.text}</p>
                  {invite && !line.decision && <section className="team-offer">
                    <strong>Invite @{invite.name}?</strong><p>{invite.instructions}</p>
                    <button className="cue-pill" disabled={busy} onClick={()=>{
                      try {book.decide(id,round.id,i);} catch(error){report((error as Error).message);}
                    }}>Decline</button>
                    <button className="cue-pill" disabled={busy || settings.bots.length>=maxBots}
                      onClick={()=>show({invite,author:line.name,round:round.id,index:i,model:line.model})}>Review bot</button>
                    {settings.bots.length>=maxBots && <small>Remove a member to make room for a new bot.</small>}
                  </section>}
                  {line.decision && <small>{line.decision==='joined'?'Invitation approved':'Invitation declined'}</small>}
                  {draft && <section className="team-offer">
                    <strong>{draft.title}</strong>
                    <small>{draft.shots.length} shots · {draft.shots.reduce((sum,s)=>sum+s.seconds,0)}s · 9:16</small>
                    <ol>{draft.shots.map((shot,j)=><li key={j}>{shot.text} <small>{shot.seconds}s</small></li>)}</ol>
                    {video ? <button className="cue-pill cue-primary" onClick={()=>onOpen(video.id)}><IconPlay/>Open video</button> :
                      <button className="cue-pill cue-primary" disabled={locked} onClick={()=>void runner.save(id,round.id)
                        .catch(error=>report(error.message))}>Create project</button>}
                  </section>}
                </div>
              </div>;
            })}
            {round.issue && <p className="team-problem">{round.issue}</p>}
            {!round.done && !round.issue && !active && <p className="team-problem">Round interrupted. No automatic retry.</p>}
          </article>;
        })}
      </div>
      {error && <p role="alert">{error}</p>}
      <TeamComposer settings={settings} input={input} value={task} onChange={change} onSend={()=>void send()} disabled={locked || book.full}/>
    </div>
    <aside className="team-side">
      <header><strong>Members</strong><button className="cue-icon" aria-label="Edit team" title="Edit team" disabled={busy}
        onClick={()=>show('edit')}><IconGear/></button></header>
      {settings.bots.map((bot,i)=><div key={bot.name} className="team-member">
        <BotIcon index={i}/><div><strong>{bot.name}</strong><small>{botModel(bot.model)}</small></div>
      </div>)}
      {settings.bots.length<maxBots && <button className="cue-pill" disabled={!!task.brief}
        title={task.brief?'Finish or clear your brief first':'Draft a request for @'+settings.bots[0].name}
        onClick={()=>start('@'+settings.bots[0].name+' Suggest a new bot to ')}><IconPlus/>Ask for a bot</button>}
      <section>
        <strong>On this Mac</strong>
        <p>{routine ? 'Next round · '+when(routine.next) : 'Runs only when you send a brief.'}</p>
        <button className="cue-pill" disabled={busy} onClick={()=>show('schedule')}>{routine?'Edit schedule':'Schedule'}</button>
      </section>
    </aside>
  </div>;
}
