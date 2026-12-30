import React, {useLayoutEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {EditProgress} from './EditProgress.tsx';
import {IconClose,IconPlus,IconSettings,IconStop} from '../components/icons.tsx';
import type {ModelId} from '../../shared/assistant.ts';
import type {ShotRendering} from '../../shared/scene.ts';
import type {MotionBrief} from '../../shared/motionBrief.ts';
import type {Chat,ChatBook} from './agentChat.ts';
import './motionChat.css';

export type PausedBrief = {
  video:string; conversation:string; base:string; reference?:string;
  brief:MotionBrief; reply:string; draft:string; started:boolean;
  kits?:Record<string,ShotRendering['kit']>;
};

export type MotionThread = {
  statusHost?:HTMLElement|null; resume?:PausedBrief; pause:(brief?:PausedBrief)=>void;
  book:ChatBook; chat:Chat; history:React.ReactNode; stage:HTMLElement;
  onModel:(model:ModelId)=>void; enableFrames:()=>void;
  navigation?:React.RefObject<((go:()=>void)=>void)|null>;
};

type Props = {
  thread:MotionThread; brief:MotionBrief;
  message:string; onMessage:(value:string)=>void; first?:string;
  question:React.ReactNode; files:React.ReactNode; reference:React.ReactNode;
  options:React.ReactNode; stage:React.ReactNode; review?:React.ReactNode;
  progress:string; problem:string; disabled:boolean; applying:boolean;
  scope?:string; quoting?:boolean; status:string; primary:string; local?:string;
  onSubmit:()=>void; onLocal:()=>void; onOpen:()=>void; onClose:()=>void; onStop:()=>void;
  onLogo:()=>void; onImages:()=>void; draft?:React.ReactNode;
};

export function MotionChat(props:Props):React.ReactElement {
  const {thread,brief,first,progress,applying,review,problem,message,primary,disabled} = props;
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = !!progress || applying;
  useLayoutEffect(()=>{
    const list = scroll.current;
    if (list) list.scrollTop=list.scrollHeight;
  },[thread.chat.turns,problem,progress,brief.message]);
  useLayoutEffect(()=>{
    if (!review && !busy) input.current?.focus({preventScroll:true});
  },[!!review,busy,props.quoting]);
  return <>
    {thread.statusHost && <EditProgress host={thread.statusHost} step={progress} preview={!!props.draft}/>}
    {createPortal(<div className="draft-stage motion-player motion-studio">
      <div className="mc-stage">{props.stage}</div>
      {props.draft}
    </div>,thread.stage)}
    <div className="cue-chat-top">
      <strong>{props.status}</strong>
      <button type="button" className="cue-pill" aria-label="Advanced controls" disabled={!!review || busy}
        title="Open Studio to adjust duration, canvas, layers and keyframes" onClick={props.onOpen}>
        <IconSettings size={15}/>Controls
      </button>
      <button type="button" className="cue-icon" aria-label="Close draft" title="Return to the saved cut" onClick={props.onClose}
        disabled={busy}><IconClose/></button>
    </div>
    <div ref={scroll} className="cue-chat-scroll" hidden={!!review}>
      <div className="cue-chat-thread" role="log" aria-label="Conversation">
        {thread.history}
        {first && <div className="cue-chat-user">{first}</div>}
        {props.question}
        <div className="mc-files">
          {props.files && <>
            <div className="mc-assets">
              <button type="button" className="cue-pill" disabled={busy} onClick={props.onLogo}
                title="Choose the mark to place in the video. The image stays on this Mac.">
                <IconPlus size={14}/>{brief.logo?'Replace logo':'Logo'}</button>
              <button type="button" className="cue-pill" disabled={busy || brief.pictures.length>=6} onClick={props.onImages}
                title="Choose screenshots or product photos for this draft">
                <IconPlus size={14}/>Images{brief.pictures.length ? ' · '+brief.pictures.length : ''}</button>
            </div>
            {props.files}
          </>}
          {props.reference}
        </div>
      </div>
    </div>
    {review}
    {problem && <p className="cue-chat-error" role="alert">{problem}</p>}
    {busy && <div className="mc-progress" role="status">
      <div className="cue-chat-pending"><span/>{progress || 'Saving the cut…'}</div>
      {!applying && <button className="cue-pill" type="button" onClick={props.onStop}><IconStop size={14}/>Stop</button>}
    </div>}
    {!review && <form className="cue-composer" onSubmit={event=>{
      event.preventDefault();
      if (!disabled) props.onSubmit();
    }}>
      {(props.scope || props.quoting) && <div className="cue-chat-caption mc-scope" title={props.scope}>
        {[props.quoting && 'Quoting last reply',props.scope].filter(Boolean).join(' · ')}</div>}
      <textarea ref={input} value={message} rows={2} maxLength={8000} aria-label="Message Cue"
        disabled={busy} onChange={e=>props.onMessage(e.target.value)}
        placeholder={props.quoting?'Ask about that answer…':props.scope?'Ask why, or describe a change to this shot…':'Reply, describe a change, or ask a question…'}
        onKeyDown={e=>{
          if (e.key!=='Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!disabled) props.onSubmit();
        }}/>
      <div className="cue-direction-bar">{props.options}</div>
      <div className="mc-actions">
        {props.local && <button className="cue-pill" type="button" disabled={disabled} onClick={props.onLocal}
          title={props.local==='Review engine'?'Check the local inputs before running a skill. No model is used.':
            'Try a built-in sketch or simple color change on this Mac. No model or skill is used.'}>{props.local}</button>}
        <button className="cue-pill cue-primary" type="submit" disabled={disabled}
          title={primary.startsWith('Review')?'See exactly what will be shared before sending':primary+' (Enter)'}>{primary}</button>
      </div>
    </form>}
  </>;
}
