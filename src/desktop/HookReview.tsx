import React,{useMemo,useState} from 'react';
import type {DesktopReply,DesktopRequest} from '../../shared/desktopAgent.ts';
import type {ModelId} from '../../shared/assistant.ts';
import {clipsTotal} from '../../shared/types.ts';
import {ChatDialog} from './AgentDialogs.tsx';
import {noSharing} from './agentChat.ts';
import {PixelCamera} from './PixelArt.tsx';
import {timingCut} from './timingRange.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import './hookReview.css';

type Props={
  snapshot:EditorSnapshot & {base:string}; conversation:string; model:ModelId;
  onNote:(request:DesktopRequest,reply:DesktopReply,origin:'local'|'provider')=>void;
  onClose:()=>void;
};

function timingNote(first:number,end:number,fps:number):DesktopReply {
  const duration=(Math.min(first,end)/fps).toFixed(2)+'s';
  const cut=first<end;
  const text=cut ? 'The first cut lands at '+duration+'.' : 'One shot fills the first '+duration+'.';
  const alternative=!cut ? 'Try starting closer to the action, then pull back to reveal the scene.' :
    first*3<fps ? 'Play it muted. If the first image is hard to recognize, let it run a beat longer.' :
    'Try showing a glimpse of the second shot before the first, keeping the sound in place.';
  return {type:'studio_reply',role:'Director',text,hook:{frame:cut ? first : 0,alternative,tokens:0}};
}

export function HookReview({snapshot,conversation,model,onNote,onClose}:Props) {
  const {project,base,edit}=snapshot;
  const {fps}=edit;
  const max=Math.min(10*fps,clipsTotal(edit));
  const [end,setEnd]=useState(Math.min(3*fps,max));
  const cut=useMemo(()=>timingCut(snapshot),[snapshot]);
  const shots=cut.shots.filter(shot=>shot.from<end);
  const problem=cut.problem || (shots.some(shot=>shot.protected) ? 'Protected footage in this opening. Shorten the range to exclude it.' : '');
  const note=shots.length && !problem ? timingNote(shots[0].len,end,fps) : undefined;
  const seconds=(end/fps).toFixed(2)+'s';
  function request(message:string):DesktopRequest {
    return {project,conversation,model,base,message,selection:null,turn:crypto.randomUUID(),policy:'Ask',history:[],
      range:{from:0,to:end},reviewOpening:true,sharing:{...noSharing,details:true}};
  }
  return <ChatDialog title="Hook reviewer" className="cue-hook" onClose={onClose}>
    <div className="cue-request-content">
      <label className="hook-length">Opening length <strong>{seconds}</strong>
        <input type="range" min={1} max={max} value={end} aria-valuetext={seconds} aria-label="Opening length"
          onChange={event=>setEnd(event.currentTarget.valueAsNumber)}/>
      </label>
      {problem && <p role="alert">{problem}</p>}
      {note && <>
        <div className="hook-strip" aria-hidden="true">{shots.map((shot,i)=>{
          const len=Math.min(shot.len,end-shot.from);
          return <i key={shot.from} style={{flexGrow:len}}>{len/end>.12 && 'Shot '+(i+1)}</i>;
        })}</div>
        <div className="hook-read" role="status">
          <PixelCamera/><div><b>{note.text}</b><p>{note.hook!.alternative}</p></div>
        </div>
        <p className="cue-chat-caption">Timing only · On this Mac · No AI usage</p>
      </>}
    </div>
    <div className="cue-dialog-actions">
      <button className="cue-pill" onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-primary" disabled={!note} onClick={()=>{
        if (note) onNote(request('Check the first '+seconds+' of my cut.'),note,'local');
      }}>Add note to chat</button>
    </div>
  </ChatDialog>;
}
