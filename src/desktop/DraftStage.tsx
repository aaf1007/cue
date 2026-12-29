import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {Vlog} from '../../remotion/Vlog.tsx';
import {commentFrame} from '../../shared/comments.ts';
import {reviewMoments} from '../../shared/comparison.ts';
import {alternateOpening} from '../../shared/opening.ts';
import {clipAtFrame, clipSpans} from '../../shared/timing.ts';
import {hasContent, totalFrames, type Comment, type EditDoc} from '../../shared/types.ts';
import {cutUrls} from '../api.ts';
import {draftComment, draftRequest, type Spot} from '../commentDraft.ts';
import {CommentBox, usePictureClick} from '../components/CommentBox.tsx';
import {CommentPins, useCommenting} from '../components/CommentsPanel.tsx';
import {IconMute, IconPause, IconPlay, IconSettings, IconVolume} from '../components/icons.tsx';
import type {Comparison} from './AgentDialogs.tsx';
import {previewEdit, type Turn} from './agentChat.ts';
import {previewClock} from './session.ts';
import {ShotStrip} from './ShotStrip.tsx';
import './draftStage.css';

type Props = {
  comparison:Comparison; previous?:EditDoc; locks:string[]; busy:boolean; muted?:boolean; selected?:string;
  onSelect:(id?:string)=>void; onUpdate:(change:Pick<Turn,'opening'|'pins'|'holds'>)=>void;
  onKeep:(lockOpening:boolean)=>void; onDiscard:()=>void; onRefine:()=>void;
  onAsk:(message:string,clip?:string)=>void;
};

export function DraftStage({comparison,previous,locks,busy,muted,selected,onSelect,onUpdate,onKeep,onDiscard,onRefine,onAsk}:Props) {
  const {item,before,after,media} = comparison;
  const prior = previous ?? before;
  const player = useRef<PlayerRef>(null);
  const [original,showOriginal] = useState(false);
  const [playing,setPlaying] = useState(false);
  const [quiet,setQuiet] = useState(!!muted);
  const proposal = useMemo(()=>previewEdit(after,item),[after,item]);
  const opening = useMemo(()=>!hasContent(before) && !item.revise ?
    alternateOpening(after,item.notes?.teaserShot) : undefined,[after,before,item]);
  const edit = original ? prior : proposal;
  const duration = totalFrames(edit);
  const urls = useMemo(()=>cutUrls(item.project,edit,media),[item.project,edit,media]);
  const inputProps = useMemo(()=>({edit,urls,paused:!playing}),[edit,urls,playing]);
  const moments = useMemo(()=>reviewMoments(prior,proposal),[prior,proposal]);
  const changed = useMemo(()=>new Set(moments.flatMap(m=>clipAtFrame(proposal,m.frame)?.clip.id ?? [])),[moments,proposal]);
  const highlights = useMemo(()=>hasContent(prior) ? clipSpans(proposal).filter(s=>changed.has(s.clip.id)) : [],[prior,proposal,changed]);
  const [frame,setFrame] = useState(()=>Math.min(duration-1,hasContent(prior) ? moments[0]?.frame ?? 0 : 0));
  const [entry,setEntry] = useState(frame);
  const notes = useCommenting();
  const draft = notes.draft;
  const pause = () => player.current?.pause();
  const jump = (at:number) => {pause(); player.current?.seekTo(at);};
  const locked = busy || !!draft;
  const holds = item.holds ?? [];
  const lockOpening = holds.includes(after.clips[0]?.id) || locks.includes(after.clips[0]?.id);
  const toggle = (id:string) => {
    if (locks.includes(id)) return;
    onUpdate({holds:holds.includes(id) ? holds.filter(clip=>clip!==id) : [...holds,id]});
  };
  const place = (spot:Spot) => {
    pause();
    notes.open(draftComment(edit,crypto.randomUUID(),spot,player.current?.getCurrentFrame() ?? frame));
  };
  const click = usePictureClick(!original && !busy,pause,place);
  const pin = edit.comments?.find(comment=>comment.id===notes.chosen);
  function submit(note:Comment,text:string,ask:boolean) {
    const message = draftRequest(edit,note,text);
    if (!message) return;
    notes.close();
    if (ask) onAsk(message,note.clip);
    else {
      onUpdate({pins:[...item.pins ?? [],{...note,text}]});
      notes.choose(note.id);
    }
  }
  const key = original ? 'original' : item.opening ?? 'A';
  useEffect(()=>{
    const p = player.current!;
    const update = () => {setFrame(p.getCurrentFrame());setPlaying(p.isPlaying());};
    const keyboard = (event:KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]') ||
        (event.target as HTMLElement)?.closest?.('input,textarea,select,button,[contenteditable]')) return;
      if (event.key===' ') {event.preventDefault();p.toggle();}
    };
    update();
    window.addEventListener('keydown',keyboard);
    const events = ['frameupdate','play','pause','ended'] as const;
    for (const event of events) p.addEventListener(event,update);
    return ()=>{
      window.removeEventListener('keydown',keyboard);
      for (const event of events) p.removeEventListener(event,update);
    };
  },[key]);
  useEffect(()=>{if (busy) pause();},[busy]);
  const select = (alternate:boolean) => {
    jump(0);
    setEntry(0);
    notes.choose(null);
    onUpdate({opening:alternate ? 'B' : undefined});
    onSelect(undefined);
  };
  return <section className="draft-stage" data-portrait={edit.width<edit.height} aria-label="Playable preview">
    <header>
      <strong>Preview</strong>
      {opening ? <>
        <button aria-pressed={!item.opening} disabled={locked || lockOpening}
          title={lockOpening?'Unlock shot 1 to switch openings':'Start on the first take'} onClick={()=>select(false)}>Opening A</button>
        <button aria-pressed={!!item.opening} disabled={locked || lockOpening} onClick={()=>select(true)}
          title={lockOpening?'Unlock shot 1 to switch openings':opening.sourceShot?'Tease shot '+opening.sourceShot+' over the original audio':'Start closer with the same sound'}>Opening B</button>
      </> : hasContent(prior) && <button aria-pressed={original} disabled={locked} onClick={()=>{
        pause();
        setEntry(Math.min(frame,totalFrames(original ? proposal : prior)-1));
        notes.choose(null);
        showOriginal(!original);
      }}>{original?'Back to preview':previous?'Compare previous':'Compare saved'}</button>}
      <button disabled={locked} title="Describe a change to this preview" onClick={onRefine}><IconSettings size={14}/>Refine</button>
    </header>
    <div className="draft-screen">
      <div className="canvas" style={{'--fw':edit.width,'--fh':edit.height,'--zoom':1} as React.CSSProperties} {...click}>
        <Player key={key} ref={player} component={Vlog} inputProps={inputProps} fps={edit.fps}
          compositionWidth={edit.width} compositionHeight={edit.height} durationInFrames={duration} initialFrame={entry}
          initiallyMuted={quiet} numberOfSharedAudioTags={0} acknowledgeRemotionLicense clickToPlay={false}
          doubleClickToFullscreen={false} spaceKeyToPlayOrPause={false} style={{width:'100%',height:'100%'}}
          errorFallback={()=> <span role="alert">Couldn’t play this preview.</span>}/>
        <CommentPins edit={edit} frame={frame} commenting={notes} onPlace={place} onOpen={id=>{pause();notes.choose(id);}}>
          {draft && <CommentBox draft={draft} when={previewClock(commentFrame(edit,draft) ?? frame,edit.fps)} asks="Ask Cue" busy={busy}
            onSave={text=>submit(draft,text,false)} onAsk={text=>submit(draft,text,true)} onCancel={notes.close}/>}
        </CommentPins>
      </div>
    </div>
    <ShotStrip project={item.project} edit={edit} media={media} frame={frame} selected={original?undefined:selected}
      locks={original ? locks : [...locks,...holds]} fixed={locks} disabled={locked} onLock={original?undefined:toggle}
      changed={original?undefined:changed} onSelect={({clip,from})=>{jump(from);if (!original && !locked) onSelect(clip.id);}}/>
    <div className="draft-transport">
      <button className="cue-icon" aria-label={playing?'Pause preview':'Play preview'} onClick={()=>player.current?.toggle()}>
        {playing?<IconPause/>:<IconPlay/>}
      </button>
      <time>{previewClock(frame,edit.fps)}</time>
      <div className="draft-ruler">
        <input type="range" aria-label="Preview playhead" title="Seek in this preview. Blue marks show the shots Cue changed."
          min={0} max={duration-1} value={frame} onChange={event=>jump(event.target.valueAsNumber)}/>
        {!original && highlights.map(({from,len,index})=><i key={index} aria-hidden="true"
          style={{left:100*from/duration+'%',width:100*len/duration+'%'}}/>)}
      </div>
      <time>{previewClock(duration,edit.fps)}</time>
      <button className="cue-icon" aria-label={quiet?'Unmute preview':'Mute preview'} onClick={()=>{
        if (quiet) player.current?.unmute(); else player.current?.mute();
        setQuiet(!quiet);
      }}>{quiet?<IconMute/>:<IconVolume/>}</button>
    </div>
    <footer>
      <span title={pin?.text}>{pin?.text || (original ? previous?'Previous preview':'Saved cut' :
        item.opening ? (opening?.sourceShot?'Shot '+opening.sourceShot+' first':'Closer framing')+' · same audio' :
        highlights.length===1 ? 'Shot '+(highlights[0].index+1)+' · '+(highlights[0].len/edit.fps).toFixed(1)+'s' :
        edit.clips.length+' '+(edit.clips.length===1?'shot':'shots'))}</span>
      <button className="cue-pill" disabled={locked} onClick={onDiscard} title="Dismiss this preview and return to your saved cut">Discard</button>
      {!hasContent(before) && !!edit.clips.length && !lockOpening && <button className="cue-pill" disabled={locked || original}
        title="Keep this draft and prevent changes to its first shot" onClick={()=>onKeep(true)}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2">
            <rect x="2.5" y="6.5" width="11" height="8" rx="2"/><path d="M5 6.5V4.8a3 3 0 0 1 6 0v1.7"/>
          </svg>Keep &amp; lock opening
        </button>}
      <button className="cue-pill cue-primary" disabled={locked || original} title="Save the complete preview as one undoable edit" onClick={()=>onKeep(false)}>Keep</button>
    </footer>
  </section>;
}
