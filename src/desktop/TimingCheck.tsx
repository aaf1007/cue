import React, {useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {timingLimit,type TimingNote} from '../../shared/timingAnalysis.ts';
import type {EditorHandle} from '../components/EditView.tsx';
import {ChatDialog,messageOf} from './AgentDialogs.tsx';
import {runTimingCheck,timingCut,timingRange} from './timingRange.ts';
import {TimingNotes} from './TimingNotes.tsx';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import './timingCheck.css';

type Props={
  tools:InstalledSkill[]; snapshot:EditorSnapshot; getEditor:()=>EditorHandle|null; onClose:()=>void;
};
export function TimingCheck({tools,snapshot,getEditor,onClose}:Props) {
  const cut=useMemo(()=>timingCut(snapshot),[snapshot]);
  const [id,select]=useState(tools[0].id);
  const [start,setStart]=useState('1');
  const [end,setEnd]=useState(String(Math.min(cut.shots.length,timingLimit)));
  const [running,setRunning]=useState(false);
  const [notes,setNotes]=useState<TimingNote[]>();
  const [message,setMessage]=useState('');
  const job=useRef<AbortController|null>(null);
  const skill=tools.find(item=>item.id===id);
  const first=Number(start);
  const {input,problem}=timingRange(cut,first,Number(end));
  const flags=new Set(notes?.map(note=>note.shot));

  useLayoutEffect(()=>()=>{job.current?.abort();job.current=null;},[]);
  function current() {
    const live=getEditor()?.snapshot?.();
    return live?.project===snapshot.project && live.edit===snapshot.edit &&
      live.savedRules===snapshot.savedRules && live.media===snapshot.media;
  }
  function reset() {
    setNotes(undefined);
    setMessage('');
  }
  async function check() {
    if (!skill || !input || job.current) return;
    const controller=job.current=new AbortController();
    reset();
    setRunning(true);
    try {
      const result=await runTimingCheck(skill,input,controller.signal,current);
      if (job.current===controller) setNotes(result);
    } catch (error) {
      if (job.current===controller) setMessage(controller.signal.aborted ? 'Check stopped.' : messageOf(error));
    } finally {
      if (job.current===controller) {
        job.current=null;
        setRunning(false);
      }
    }
  }
  function jump(index:number) {
    if (!current()) return setMessage('The cut changed. Reopen the pacing check.');
    const editor=getEditor();
    editor?.assistant?.pause();
    editor?.seek?.(cut.shots[index].from);
    onClose();
  }
  return <ChatDialog title="Check pacing" onClose={onClose} className="cue-timing-dialog">
    <div className="cue-request-content">
      <fieldset disabled={running}>
        <label>Timing analyzer
          <select value={id} onChange={event=>{reset();select(event.target.value);}}>
            {tools.map(tool=><option key={tool.id} value={tool.id}>{tool.name} · {tool.engine?.version}</option>)}
          </select>
        </label>
        {cut.shots.length>0 && <div className="timing-range">
          <label>From shot<input type="number" value={start} min={1} max={cut.shots.length}
            onChange={event=>{reset();setStart(event.target.value);}}/></label>
          <label>Through shot<input type="number" value={end} min={first || 1} max={cut.shots.length}
            onChange={event=>{reset();setEnd(event.target.value);}}/></label>
        </div>}
      </fieldset>
      {input ? <>
        <div className="timing-strip" aria-hidden="true">
          {input.frames.map((len,i)=><i key={i} style={{flexGrow:len}} data-flag={flags.has(i+1)}
            title={'Shot '+(i+first)+' · '+len+' frames'}/>)}
        </div>
        <details>
          <summary>{input.frames.length} {input.frames.length===1?'shot':'shots'} · {input.fps} fps · See exact inputs</summary>
          <p>Frames per shot, in order</p><code>{input.frames.join(', ')}</code>
          <p>Engine digest</p><code>{skill?.engine?.digest}</code>
        </details>
        {notes ? <TimingNotes {...{input,notes,first}} onJump={jump}/> :
          <p>This runs on your Mac. Only frame rate and shot lengths go to the analyzer. It can’t read your footage or change your edit.</p>}
      </> : <p role="alert">{problem}</p>}
      {message && <p role="alert">{message}</p>}
    </div>
    <div className="cue-dialog-actions">
      <button type="button" className="cue-pill" onClick={onClose}>{notes ? 'Done':'Cancel'}</button>
      <button type="button" className="cue-pill cue-primary" disabled={!input || !skill}
        onClick={()=>running ? job.current?.abort() : void check()}>{running ? 'Stop' : notes ? 'Run again' : 'Run check'}</button>
    </div>
  </ChatDialog>;
}
