import React, {memo, useEffect, useMemo, useRef, useState} from 'react';
import {Thumbnail} from '@remotion/player';
import {Vlog} from '../../remotion/Vlog.tsx';
import {clipSpans, type ClipSpan} from '../../shared/timing.ts';
import {totalFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {cutUrls} from '../api.ts';
import {editorPrivacy} from './editorPrivacy.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import {previewClock} from './session.ts';
import './shotStrip.css';

export type Storyboard = {
  edit:EditDoc; media:MediaInfo[]; frame:number; selected?:string;
  onSelect:(shot:ClipSpan)=>void;
};
type Props = Storyboard & {
  project:string; locks:string[]; fixed?:string[]; disabled?:boolean; changed?:Set<string>;
  onLock?:(id:string)=>void;
};
type Input = {edit:EditDoc;urls:Record<string,string>;paused:true};

// Use the same frame graph as playback. Showing a raw poster here could
// expose a masked source or hide an insert actually playing at the opening.
const Still = memo(function Still({input,at}:{input:Input;at:number}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible,setVisible] = useState(false);
  useEffect(()=>{
    const observer = new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting));
    observer.observe(ref.current!);
    return ()=>observer.disconnect();
  },[]);
  const {edit} = input;
  return <span className="shot-picture" ref={ref} aria-hidden="true" style={{aspectRatio:edit.width/edit.height}}>
    {visible && <Thumbnail component={Vlog} inputProps={input} frameToDisplay={at} compositionWidth={edit.width}
      compositionHeight={edit.height} durationInFrames={totalFrames(edit)} fps={edit.fps}
      style={{width:'100%',height:'100%'}} errorFallback={()=><span>—</span>}/>}
  </span>;
});

function stillFrame({clip, from, len}: ClipSpan): number {
  const insert = clip.visuals?.[0];
  return from + Math.floor(insert?.from === 0 ? Math.min(len, insert.frames) / 2 : len / 3);
}

// The composer can outlive the visible storyboard, so gate its frame independently.
export const SelectedShot = memo(function SelectedShot({project, edit, media, savedRules, clipId}: EditorSnapshot & {clipId: string}) {
  const coverage = editorPrivacy(edit, media, savedRules);
  if (coverage.problem) return null;
  const shot = clipSpans(edit).find(entry => entry.clip.id === clipId);
  if (!shot) return null;
  const input: Input = {edit, urls:cutUrls(project, edit, coverage.media), paused:true};
  return <span className="cue-target-still" aria-hidden="true">
    <Still input={input} at={stillFrame(shot)} />
  </span>;
});

function navigate(event:React.KeyboardEvent<HTMLElement>):void {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.shot-jump'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index<0) return;
  const next = {ArrowRight:index+1,ArrowDown:index+1,ArrowUp:index-1,ArrowLeft:index-1,Home:0,End:buttons.length-1}[event.key];
  if (next===undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.focus();
  buttons[next]?.click();
}

export function ShotStrip({project,edit,media,frame,locks,fixed,changed,selected,disabled,onSelect,onLock}:Props):React.ReactElement {
  const strip = useRef<HTMLDivElement>(null);
  const shots = useMemo(()=>clipSpans(edit),[edit]);
  const input = useMemo<Input>(()=>({edit,urls:cutUrls(project,edit,media),paused:true}),[project,edit,media]);
  const active = shots.findIndex(s=>frame>=s.from && frame<s.from+s.len);
  const locked = useMemo(()=>new Set(locks),[locks]);
  useEffect(()=>{
    strip.current?.children[active]?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[active]);
  return <div className="shot-strip" data-portrait={edit.width<edit.height} ref={strip} role="group" aria-label="Storyboard" onKeyDown={navigate}>
    {shots.map(shot=>{
      const {clip,index,from,len} = shot;
      const isLocked = locked.has(clip.id);
      const saved = fixed?.includes(clip.id);
      const duration = (len/edit.fps).toFixed(1)+'s';
      const name = 'Shot '+(index+1);
      return <div key={clip.id} className="shot-card" data-locked={isLocked} data-changed={changed?.has(clip.id)}>
        <button className="shot-jump" type="button" aria-label={name+' · '+duration} disabled={disabled}
          title={'Jump to '+previewClock(from,edit.fps)+' and select '+name.toLowerCase()+' in chat'}
          aria-pressed={selected===clip.id} aria-current={active===index ? 'time' : undefined} onClick={()=>onSelect(shot)}>
          <Still input={input} at={stillFrame(shot)}/>
          <span className="shot-meta"><b><span>Shot </span>{index+1}</b><span>{duration}</span></span>
        </button>
        {(onLock || isLocked) && <button className="shot-lock" type="button" disabled={disabled || saved || !onLock}
          aria-label={(isLocked?'Unlock ':'Lock ')+name.toLowerCase()} aria-pressed={isLocked}
          title={saved?'Open Decisions and locks to unlock this saved shot':isLocked?'Unlock to let Cue change this shot':'Keep this shot, its timing and its layers fixed in future edits'}
          onClick={()=>onLock?.(clip.id)}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="3" y="7" width="10" height="7" rx="2"/><path d={isLocked?'M5 7V5a3 3 0 0 1 6 0v2':'M5 7V5a3 3 0 0 1 6 0'}/>
          </svg>
        </button>}
      </div>;
    })}
  </div>;
}
