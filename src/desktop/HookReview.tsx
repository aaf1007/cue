import React,{useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {DesktopReply,DesktopRequest,RequestPreview} from '../../shared/desktopAgent.ts';
import type {StudioModel} from '../../shared/assistant.ts';
import {clipsTotal} from '../../shared/types.ts';
import type {EditorHandle} from '../components/EditView.tsx';
import {ChatDialog,messageOf,providerName,revoke} from './AgentDialogs.tsx';
import {checkPreview,noSharing} from './agentChat.ts';
import {desktopApi} from './api.ts';
import {modelEffort} from './ModelPicker.tsx';
import {PixelCamera} from './PixelArt.tsx';
import {RequestImages} from './RequestImages.tsx';
import {timingCut} from './timingRange.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import './hookReview.css';

type Props={
  snapshot:EditorSnapshot & {base:string}; conversation:string; model:StudioModel; ready:boolean;
  getEditor:()=>EditorHandle|null; allowFrames:boolean; allowTranscript:boolean;
  onEnableSharing:(choice:'frames'|'transcript')=>void;
  onNote:(request:DesktopRequest,reply:DesktopReply,origin:'local'|'provider')=>void;
  onClose:()=>void;
};

function timingNote(first:number,end:number,fps:number) {
  const duration=(Math.min(first,end)/fps).toFixed(2)+'s';
  const cut=first<end;
  const text=cut ? 'The first cut lands at '+duration+'.' : 'One shot fills the first '+duration+'.';
  const alternative=!cut ? 'Try starting closer to the action, then pull back to reveal the scene.' :
    first*3<fps ? 'Play it muted. If the first image is hard to recognize, let it run a beat longer.' :
    'Try showing a glimpse of the second shot before the first, keeping the sound in place.';
  return {type:'studio_reply',role:'Director',text,hook:{frame:cut ? first : 0,alternative,tokens:0}} satisfies DesktopReply;
}

function Evidence({preview,seconds,model,transcript}:{
  preview:RequestPreview; seconds:string; model:StudioModel; transcript:boolean;
}) {
  const words=transcript && !preview.omitted?.some(item=>item.kind==='Words');
  const images=preview.frames.length>0;
  return <section className="cue-outgoing">
    <b>First {seconds} · {model.label} · One request</b>
    <p>Send {images ? 'the prompt and images below' : 'only this prompt'} to {providerName(model)}. Your account’s usage limits apply.</p>
    {!images && !words && <p>Timing only. The reviewer can’t see or hear the cut.</p>}
    {preview.omitted?.map(item=><p key={item.kind} className="cue-omissions">{item.reason}</p>)}
    <details className="cue-request-more" open={words || !images}><summary>Exact prompt</summary>
      <pre tabIndex={0}>{preview.prompt}</pre>
    </details>
    <RequestImages frames={preview.frames} className="cue-request-frames"/>
  </section>;
}

type Job={controller:AbortController; request:DesktopRequest; preview?:RequestPreview; sent?:boolean};
export function HookReview(props:Props) {
  const {snapshot,conversation,model,onNote,onClose,ready,allowFrames,allowTranscript}=props;
  const {project,base,edit}=snapshot;
  const {fps}=edit;
  const max=Math.min(10*fps,clipsTotal(edit));
  const [end,setEnd]=useState(Math.min(3*fps,max));
  const [ask,setAsk]=useState(false);
  const [question,setQuestion]=useState('');
  const [frames,setFrames]=useState(false);
  const [transcript,setTranscript]=useState(false);
  const [preview,setPreview]=useState<RequestPreview>();
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const job=useRef<Job|null>(null);
  const cut=useMemo(()=>timingCut(snapshot),[snapshot]);
  const shots=cut.shots.filter(shot=>shot.from<end);
  const problem=cut.problem || (shots.some(shot=>shot.protected) ? 'Protected footage in this opening. Shorten the range to exclude it.' : '');
  const note=shots.length && !problem ? timingNote(shots[0].len,end,fps) : undefined;
  const seconds=(end/fps).toFixed(2)+'s';
  function request(message:string):DesktopRequest {
    return {project,conversation,model:model.id,base,message,selection:null,turn:crypto.randomUUID(),policy:'Ask',history:[],
      range:{from:0,to:end},reviewOpening:true,sharing:{...noSharing,details:true}};
  }
  function cancel() {
    const active=job.current;
    job.current=null;
    active?.controller.abort();
    if (active?.preview) revoke(active.preview.id);
  }
  useLayoutEffect(()=>cancel,[]);
  function back(message='') {
    cancel();
    setBusy('');
    setPreview(undefined);
    setError(message);
  }
  useLayoutEffect(()=>{
    if (frames && !allowFrames || transcript && !allowTranscript) {
      back('Sharing changed. Review these choices before sending.');
      if (!allowFrames) setFrames(false);
      if (!allowTranscript) setTranscript(false);
    }
  },[allowFrames,allowTranscript,frames,transcript]);
  function checkCut() {
    const editor=props.getEditor(), live=editor?.snapshot?.();
    if (!editor?.canLeave() || live?.project!==project || live.edit!==edit || live.savedRules!==snapshot.savedRules ||
        live.media!==snapshot.media || editor.current()?.base!==base) throw new Error('Your cut changed. Reopen the review.');
  }
  function check(active:Job) {
    active.controller.signal.throwIfAborted();
    checkCut();
    if (!ready || frames && !allowFrames || transcript && !allowTranscript ||
        modelEffort(model.id)!==active.request.effort) throw new Error('Your settings changed. Review the request again.');
  }
  async function prepare() {
    if (!note || job.current) return;
    const input=request(question.trim() || 'What could make this opening clearer?');
    input.effort=modelEffort(model.id);
    input.sharing={...input.sharing,frames,transcript};
    const active:Job={controller:new AbortController(),request:input};
    job.current=active;
    setBusy('Preparing on this Mac…');
    setError('');
    try {
      check(active);
      const result=await desktopApi.prepare(input,active.controller.signal);
      if (job.current!==active) return revoke(result.id);
      active.preview=result;
      check(active);
      checkPreview(input,result);
      setPreview(result);
      setBusy('');
    } catch (error) {if (active===job.current) back(messageOf(error));}
  }
  async function send() {
    const active=job.current;
    if (!active || !preview || active.preview!==preview || active.sent) return;
    active.sent=true;
    setBusy('Reviewing with '+model.label+'…');
    try {
      check(active);
      checkPreview(active.request,preview);
      const reply=await desktopApi.send(preview.id,active.controller.signal);
      check(active);
      onNote(active.request,reply,'provider');
      job.current=null;
    } catch (error) {if (active===job.current) back(messageOf(error));}
  }
  function keep() {
    if (!note) return;
    try {
      checkCut();
      onNote(request('Check the first '+seconds+' of my cut.'),note,'local');
    } catch (error) {setError(messageOf(error));}
  }
  return <ChatDialog title="Hook reviewer" className="cue-hook" onClose={onClose}>
    <div className="cue-request-content">
      {preview ? <Evidence preview={preview} seconds={seconds} model={model} transcript={transcript}/> : <>
        {ready && <div className="cue-reference-detail" role="group" aria-label="Review method">
          <button aria-pressed={!ask} disabled={!!busy} onClick={()=>{setAsk(false);setError('');}}>On this Mac</button>
          <button aria-pressed={ask} disabled={!!busy} onClick={()=>{setAsk(true);setError('');}}>Ask {model.label}</button>
        </div>}
        <label className="hook-length">Opening length <strong>{seconds}</strong>
          <input type="range" disabled={!!busy} min={1} max={max} value={end} aria-valuetext={seconds} aria-label="Opening length"
            onChange={event=>setEnd(event.currentTarget.valueAsNumber)}/>
        </label>
        {problem && <p role="alert">{problem}</p>}
        {note && <>
          <div className="hook-strip" aria-hidden="true">{shots.map((shot,i)=>{
            const len=Math.min(shot.len,end-shot.from);
            return <i key={shot.from} style={{flexGrow:len}}>{len/end>.12 && 'Shot '+(i+1)}</i>;
          })}</div>
          {ask ? <fieldset disabled={!!busy}>
            <label>What should I look for?
              <textarea maxLength={500} rows={2} value={question} placeholder="What could make this opening clearer?"
                onChange={event=>setQuestion(event.currentTarget.value)}/>
            </label>
            <p>Shot timing is included. Your chat and other shots stay here.</p>
            <div className="cue-choices">
              <label><input type="checkbox" aria-label="Source stills" checked={frames} onChange={event=>{
                if (event.target.checked && !allowFrames) props.onEnableSharing('frames');
                setFrames(event.target.checked);
              }}/>Source stills</label>
              <label><input type="checkbox" aria-label="Transcript and captions" checked={transcript} onChange={event=>{
                if (event.target.checked && !allowTranscript) props.onEnableSharing('transcript');
                setTranscript(event.target.checked);
              }}/>Transcript and captions</label>
            </div>
            <p className="cue-chat-caption">Up to four source stills may show more than the final crop.
              {(!allowFrames || !allowTranscript) && ' Selecting an option also enables that permission in Settings.'}
              {' '}Both start off for each review.</p>
          </fieldset> : <>
            <div className="hook-read" role="status">
              <PixelCamera/><div><b>{note.text}</b><p>{note.hook.alternative}</p></div>
            </div>
            <p className="cue-chat-caption">Timing only · On this Mac · No AI usage</p>
          </>}
        </>}
      </>}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="cue-dialog-actions">
      {busy ? <button className="cue-pill" onClick={onClose}>Stop</button> : <>
        <button className="cue-pill" onClick={preview ? ()=>back() : onClose}>{preview ? 'Back' : 'Cancel'}</button>
        <button className="cue-pill cue-primary" disabled={!note || ask && !ready} onClick={preview ? send : ask ? prepare : keep}>
          {preview ? 'Send to '+providerName(model) : ask ? 'What Cue sees' : 'Add note to chat'}
        </button>
      </>}
    </div>
  </ChatDialog>;
}
