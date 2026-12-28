import {useEditing} from './EditingContext.tsx';
import {activeDirection, type RequestChoice} from './directionBook.ts';
import {ModePicker, SkillPicker} from './DirectionControls.tsx';
import {selectSkills} from '../../shared/skillRouting.ts';
import {checkPreview} from './agentChat.ts';
import {ModelPicker, modelEffort} from './ModelPicker.tsx';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {effortName, MODELS, type ModelId} from '../../shared/assistant.ts';
import {pictureName} from '../../shared/cards.ts';
import type {DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {validFormat, videoSize, type VideoFormat} from '../../shared/videoFormat.ts';
import {FormatSelect, PixelFields} from '../components/VideoFormat.tsx';
import {brandPlaceholder, defaultMotion, isLaunchFilm, motionPreferences, suggestedBrand, suggestedMotionParts, namedShot, resolveTarget, type MotionBrief, type MotionProposal, type MotionRequest, type MotionTarget} from '../../shared/motionBrief.ts';
import {hasLocks, scenePictures, sceneSpans, validateTimeline} from '../../shared/motionTimeline.ts';
import type {MotionReview} from '../../shared/motionReview.ts';
import type {MotionScene} from '../../shared/scene.ts';
import type {Storyboard} from '../../shared/storyboard.ts';
import {hasContent, timelineFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {recordingSources} from '../../shared/visuals.ts';
import {cutUrls, mediaUrl} from '../api.ts';
import {importPicture, usePictures} from '../pictures.ts';
import {ChatDialog, messageOf, revoke} from './AgentDialogs.tsx';
import {desktopApi} from './api.ts';
import {inspectMotion} from './inspectMotion.tsx';
import {motionChoices, motionDecisions, tryMotionChoice, type MotionChoice} from './motionChoices.ts';
import {MotionOptions} from './MotionOptions.tsx';
import {MotionInspector} from './MotionInspector.tsx';
import {MotionReference} from './MotionReference.tsx';
import {MotionStage} from './MotionStage.tsx';
import './motionStudio.css';

type Props = {
  video:DesktopVideo; edit:EditDoc; base:string; media:MediaInfo[]; model:ModelId; allowFrames:boolean;
  start:number; reference?:string; initial?:{scene?:string;message?:string};
  applying:boolean; issue:string; onClose:()=>void; onApply:(after:EditDoc,onApplied:()=>void)=>Promise<void>;
};
type Proposal = MotionProposal & {request?: MotionRequest; inspection?:MotionReview; choices?:MotionChoice[]};
type Outgoing = {input:MotionRequest; preview:RequestPreview; pending?:RequestChoice};
type Mood = MotionBrief['mode'];
const examples = [
  ['Launch','Make a seven-second launch video for Cue in the style of this reference, using my brand kit.'],
  ['Waveform','Turn the bars in my logo into a waveform, then a skyline.'],
  ['Route','Draw a route across the map.'],
];

function startingBrief({initial,video,edit,start}:Props,approved?:string):MotionBrief {
  const message = initial?.message || (!hasContent(edit) && video.brief) || '';
  const brief = defaultMotion(message,approved);
  const mode = edit.scenes?.length ? 'revise' : edit.clips.length ? 'overlay' : 'compose';
  const word = message.match(/\b(?:say|says|saying)\s+["“]?([^".,!?“”\n]{1,80})/i)?.[1]?.trim();
  return {...brief,at:Math.min(start,Math.max(0,timelineFrames(edit)-1)),mode,
    ...(mode==='overlay' && word && {word}),format:initial?.message ? brief.format : 'project'};
}

function initialTarget(props:Props):MotionTarget|undefined {
  if (props.initial?.scene) return {scene:props.initial.scene};
  const named = namedShot(props.edit,props.initial?.message??'');
  if (named) return {scene:named};
  const item = sceneSpans(props.edit).findLast(({from,len})=>from<=props.start && from+len>props.start);
  return item && {scene:item.scene.id};
}

function AgentPreview({outgoing,send,back,disabled}:{
  outgoing:Outgoing; send:()=>void; back:()=>void; disabled:boolean;
}):React.ReactElement {
  const {prompt,frames,model} = outgoing.preview;
  const count = outgoing.input.brief.stills.length;
  const sheets = count>frames.length;
  const name = MODELS.find(option=>option.id===model)!;
  return <section className="motion-outgoing" aria-label="Review motion request">
    <h3>Review before sending</h3>
    <p>{name.provider} · {name.label}{outgoing.preview.effort && ' · '+effortName(outgoing.preview.effort)+' effort'} · {count || 'No'} reference {count===1?'still':'stills'}
      {sheets && ' in '+frames.length+' sheets'}</p>
    {outgoing.preview.skills?.map(skill=><p key={skill.id}>{skill.name} · {skill.role} · {skill.version.slice(0,7)} · {skill.reason}
      {skill.omitted.length>0 && <span title={skill.omitted.join('\n')}> · Guides only · {skill.omitted.length} files omitted</span>}</p>)}
    <p>Only the text and images shown here will be sent. Your recordings and brand image files stay on this Mac.</p>
    {!!frames.length && <div className="motion-stills" data-sheets={sheets} tabIndex={0} aria-label="Selected reference images">{frames.map(frame=>
      <figure key={frame.description}><img src={frame.url} alt={frame.description}/><figcaption>{frame.description}</figcaption></figure>)}</div>}
    <pre tabIndex={0}>{prompt}</pre>
    <div className="studio-actions">
      <button className="cue-pill" disabled={disabled} onClick={back}>Back to brief</button>
      <button className="cue-pill cue-primary" disabled={disabled} onClick={send}>Send to {name.provider}</button>
    </div>
  </section>;
}

export function MotionStudio(props:Props):React.ReactElement {
  const {edit,video,base,media,start,allowFrames,onClose,applying} = props;
  const {book,library,loading} = useEditing();
  const {mode} = book.read(video.id);
  const pending = book.next(video.id);
  const pinned = book.projectLead(video.projectId);
  const choice = pending?.choice ?? {lead:pinned};
  const [brief,setBrief] = useState(()=>startingBrief(props,book.approvedBrand(video.id,edit)));
  const [reference,setReference] = useState(props.reference);
  const [board,setBoard] = useState<Storyboard>();
  const [measuring,setMeasuring] = useState(false);
  const [selection,select] = useState<MotionTarget|undefined>(()=>initialTarget(props));
  const [model,setModel] = useState(props.model);
  const [outgoing,setOutgoing] = useState<Outgoing>();
  const [proposal,setProposal] = useState<Proposal>();
  const [issue,setIssue] = useState('');
  const [progress,setProgress] = useState('');
  const [leaving,setLeaving] = useState(false);
  const active = useRef<AbortController | null>(null);
  const ticket = useRef<string | null>(null);
  const player = useRef<PlayerRef>(null);
  const [boardHost,showBoard] = useState<HTMLDivElement|null>(null);
  const logo = useRef<HTMLInputElement>(null);
  const screens = useRef<HTMLInputElement>(null);
  const pics = usePictures(video.id,true,scenePictures(edit));
  const current = proposal?.after ?? edit;
  const target = current.scenes?.find(item=>item.id===selection?.scene);
  const usedSources = useMemo(()=>recordingSources(edit),[edit]);
  const busy = !!progress || applying;
  const blocked = busy || measuring || !!proposal || !!outgoing;
  const ready = !loading && !book.unreadable(video.id) && !blocked && !!brief.message.trim() && (!reference || !!board) &&
    !!brief.brand.trim() && (brief.format==='project' || validFormat(brief.format)) &&
    (brief.mode!=='revise' || !!target) && (!brief.stills.length || allowFrames);
  const patch = (changes:Partial<MotionBrief>)=>setBrief(previous=>({...previous,...changes}));
  const overrides = useRef({seconds:false,format:false,brand:false,palette:false});
  const setFormat = (format:VideoFormat|'project') => { overrides.current.format=true; patch({format}); };
  const describe = (message:string) => {
    const defaults = motionPreferences(message);
    if (overrides.current.seconds || brief.mode==='revise') delete defaults.seconds;
    if (overrides.current.format || brief.mode!=='compose') delete defaults.format;
    const updateBrand = !overrides.current.brand && brief.mode==='compose';
    const parts = overrides.current.palette || brief.mode==='revise' ? brief.parts : suggestedMotionParts(message,brief.parts);
    patch({message,parts,...defaults,...(updateBrand && {brand:suggestedBrand(message,book.approvedBrand(video.id,edit))})});
  };
  const setMode = (mode:Mood) => patch({mode,...(mode==='revise' && {message:''})});

  function cancel():void {
    active.current?.abort();
    active.current=null;
    if (ticket.current) revoke(ticket.current);
    ticket.current=null;
  }
  function back():void {
    cancel();
    setProgress('');setOutgoing(undefined);setIssue('');
  }
  function discard():void {
    back();
    setProposal(undefined);
    select(initialTarget(props));
  }
  function close():void {
    if (leaving) return setLeaving(false);
    if (proposal) return setLeaving(true);
    cancel();
    onClose();
  }
  useEffect(()=>cancel,[]);
  useEffect(()=>{
    if (!allowFrames && outgoing?.preview.frames.length) back();
  },[allowFrames,outgoing]);

  async function run(label:string, task:(signal:AbortSignal)=>Promise<void>):Promise<void> {
    if (active.current || applying) return;
    const controller = new AbortController();
    active.current=controller;
    setIssue('');setProgress(label);
    player.current?.pause();
    try {await task(controller.signal);}
    catch (error) {
      if (!controller.signal.aborted) {
        setIssue(messageOf(error));
        if (ticket.current) revoke(ticket.current);
        ticket.current=null;
        setOutgoing(undefined);
      }
    } finally {
      if (active.current===controller) {active.current=null;setProgress('');}
    }
  }

  async function inspect(result:Proposal,signal:AbortSignal,keepSelection=false):Promise<void> {
    signal.throwIfAborted();
    setProgress('Checking cuts, key poses and image bounds…');
    const review = await inspectMotion({edit:result.after,urls:cutUrls(video.id,result.after,media),targets:result.targets,signal});
    signal.throwIfAborted();
    validateTimeline(review.after);
    const choices = keepSelection ? result.choices : motionChoices(edit,{...result,after:review.after},brief);
    setProposal({...result,after:review.after,inspection:review,choices});
    if (!keepSelection && brief.mode!=='revise') {
      const first = review.after.scenes?.find(item=>!edit.scenes?.some(existing=>existing.id===item.id));
      if (first) select({scene:first.id});
    }
  }

  function generate(useModel:boolean):void {
    if (!ready) return;
    void run(useModel?'Preparing a private preview…':'Drawing a local sketch…',async signal=>{
      const target = brief.mode==='revise' ? resolveTarget(edit,brief.message,selection) : undefined;
      const input:MotionRequest = {project:video.id,base,reference,brief:{...brief,target}};
      if (!useModel) {
        const result = await desktopApi.motionDraft(input,signal);
        return inspect({...result,request:input},signal);
      }
      const request:DesktopRequest = {project:video.id,base,selection:null,turn:crypto.randomUUID(),conversation:crypto.randomUUID(),
        policy:'Review',history:[],model,effort:modelEffort(model),message:brief.message,motion:input.brief,
        skills:library.length ? selectSkills(library,brief.message,choice) : undefined,
        direction:activeDirection(book.read(video.id),edit.clips.map(clip=>clip.id)),
        sharing:{details:true,history:false,transcript:false,frames:false,notes:false},
        ...(reference && {reference:{kind:'file',id:reference,frames:!!brief.stills.length}})};
      const preview = await desktopApi.prepare(request,signal);
      if (signal.aborted) return revoke(preview.id);
      ticket.current=preview.id;
      checkPreview(request,preview);
      setOutgoing({input,preview,pending});
    });
  }

  function send():void {
    if (!outgoing || ticket.current!==outgoing.preview.id) return;
    void run('Designing your animation…',async signal=>{
      book.consume(video.id,outgoing.pending);
      const reply=await desktopApi.send(outgoing.preview.id,signal);
      signal.throwIfAborted();
      ticket.current=null;setOutgoing(undefined);
      if (!reply.motion) throw new Error(reply.regenerate || reply.text || 'No motion proposal arrived.');
      await inspect({...reply.motion,request:outgoing.input},signal);
    });
  }

  function changeScene(value:MotionScene):void {
    if (!target || target.id!==value.id) return;
    const after = {...current,scenes:current.scenes!.map(item=>item.id===value.id?value:item)};
    try {validateTimeline(after);} catch (error) {setIssue(messageOf(error));return;}
    const summary = target.name+' · '+(selection?.layer ?? 'Shot settings');
    const changes = [...new Set([...proposal?.changes ?? [],summary])];
    setIssue('');
    setProposal({...proposal,after,changes,warnings:proposal?.warnings??[],targets:{},inspection:undefined});
  }

  function tryChoice(step:MotionChoice,answer:'A'|'B'|'decide'|'rest'):void {
    if (!proposal?.choices) return;
    const {choices} = proposal;
    void run('Updating the preview…',async signal=>{
      let after = proposal.after;
      const next = choices.map(choice=>{
        const delegated = answer==='decide' || answer==='rest';
        if (answer==='rest') {
          if (choice.answer || choice.kind==='opening' && after.scenes?.some(s=>s.id===choice.scene && hasLocks(s))) return choice;
        } else if (choice!==step) return choice;
        const pick = delegated ? choice.recommend : answer;
        after = tryMotionChoice(after,choice,pick);
        return {...choice,answer:pick,delegated};
      });
      book.check(video.id,edit,after);
      await inspect({...proposal,after,choices:next},signal,true);
      if (answer==='rest') book.update(video.id,{mode:'quick'});
      const opening = next.find(c=>c.kind==='opening');
      if (opening?.kind==='opening') {
        select({scene:opening.scene});
        const first = sceneSpans(after).find(s=>s.scene.id===opening.scene);
        if (first) player.current?.seekTo(first.from);
      }
    });
  }
  function lockOpening(id:string):void {
    if (!proposal) return;
    const scenes = current.scenes?.map(s=>s.id===id ? {...s,locked:true} : s);
    const choices = proposal.choices?.map(c=>c.kind==='opening' && !c.answer ? {...c,answer:'A' as const} : c);
    setProposal({...proposal,after:{...current,scenes},choices});
  }

  function apply():void {
    if (!proposal) return;
    void run('Checking the saved cut…',async signal=>{
      if (proposal.request && proposal.scope) await desktopApi.checkMotion(proposal.request,proposal.scope,signal);
      signal.throwIfAborted();
      if (!proposal.inspection) {
        await inspect(proposal,signal,true);
        return;
      }
      await props.onApply(proposal.after,()=>{
        const approved = proposal.request?.brief;
        const brand = approved && isLaunchFilm(approved) ? approved.brand : undefined;
        if (!brand && !proposal.choices?.length) return;
        const saved = book.read(video.id);
        const decisions = motionDecisions(proposal.choices ?? [],crypto.randomUUID());
        book.update(video.id,{...(brand && {brand}),decisions:[...saved.decisions,...decisions].slice(-100)});
      });
    });
  }

  function addImages(files:File[],mark:boolean):void {
    if (!files.length) return;
    void run('Importing brand images…',async signal=>{
      const pictures=[...brief.pictures];
      if (!mark && pictures.length+files.length>6) throw new Error('Choose up to six product images.');
      for (const file of files) {
        const image=await importPicture(video.id,file,signal);
        signal.throwIfAborted();
        pics.add(image);
        if (mark) patch({logo:image.src});
        else {pictures.push(image.src);patch({pictures:[...pictures]});}
      }
    });
  }

  const rebuild = (params:Record<string,number>) => {
    if (!target || !edit.scenes?.includes(target)) return setIssue('Apply the current changes before rebuilding this scene.');
    void run('Rebuilding this shot…', async signal=>{
      const value = await desktopApi.motionParameters({project:video.id,base,scene:target.id,params},signal);
      signal.throwIfAborted();
      changeScene(value);
    });
  };

  const brandKit = <details open={!target} className="motion-kit">
      <summary>Brand kit</summary>
      <fieldset disabled={blocked}>
        <div className="motion-fields"><label>Brand<input value={brief.brand} maxLength={64} onChange={e=>{overrides.current.brand=true;patch({brand:e.target.value});}}/></label>
          <label>Accent<input type="color" value={brief.accent} onChange={e=>patch({accent:e.target.value})}/></label></div>
        {brief.brand===brandPlaceholder && <small>“Your brand” is a placeholder for the end title. Enter the name you want viewers to see.</small>}
        <label>Approved copy<input value={brief.copy} maxLength={120} placeholder="Optional closing line" onChange={e=>patch({copy:e.target.value})}/></label>
        <label>Brand notes<textarea value={brief.brandNotes??''} maxLength={2000} rows={2}
          placeholder="Product, palette and how to use your images" onChange={e=>patch({brandNotes:e.target.value})}/></label>
        <label>Mark<select value={brief.logo??''} onChange={e=>patch({logo:e.target.value || undefined})}>
          <option value="">{brief.brand.toLowerCase()==='cue'?'Cue mark':'Initial'}</option>
          {pics.all?.map(file=><option key={file.src} value={file.src}>{pictureName(file.src)}</option>)}
        </select></label>
        <input type="file" hidden ref={logo} accept="image/png,image/jpeg,image/webp,image/heic,image/tiff"
          onChange={e=>{addImages(Array.from(e.target.files??[]),true);e.target.value='';}}/>
        <input type="file" hidden multiple ref={screens} accept="image/png,image/jpeg,image/webp,image/heic,image/tiff"
          onChange={e=>{addImages(Array.from(e.target.files??[]),false);e.target.value='';}}/>
        <div className="studio-actions">
          <button className="cue-pill" onClick={()=>logo.current?.click()}>Import logo</button>
          <button className="cue-pill" disabled={brief.pictures.length>=6} onClick={()=>screens.current?.click()}>Add images</button>
        </div>
        {!!brief.pictures.length && <div className="motion-pictures">{brief.pictures.map(src=>
          <button key={src} aria-label={'Remove '+pictureName(src)} onClick={()=>patch({pictures:brief.pictures.filter(file=>file!==src)})}>
            <img alt={pictureName(src)} src={mediaUrl(video.id,src)}/><span>×</span>
          </button>)}</div>}
      </fieldset>
    </details>;
  const expandReference = !outgoing && !hasContent(current) && !!reference;
  const focusShot = proposal?.origins?.find(o=>o.scene===selection?.scene)?.reference;
  const seekReference = (seconds:number) => {
    const frame = board && Math.round(seconds * board.fps);
    const index = frame!==undefined && board ? board.shots.findLastIndex(s=>s.fromFrame<=frame) : -1;
    const linked = proposal?.origins?.find(o=>o.reference===index+1);
    const scene = linked && sceneSpans(current).find(s=>s.scene.id===linked.scene);
    const shot = board?.shots[index];
    const playerRef = player.current;
    if (!playerRef) return;
    playerRef.pause();
    if (scene && shot && frame!==undefined) {
      select({scene:scene.scene.id});
      const offset = Math.floor(scene.len * (frame-shot.fromFrame) / shot.frames);
      playerRef.seekTo(scene.from+Math.min(scene.len-1,offset));
    } else playerRef.seekTo(Math.min(timelineFrames(current)-1,Math.round(seconds*current.fps)));
  };
  const checks = proposal?.origins?.filter(o=>o.kind==='fallback' || o.uncertain) ?? [];
  const fallback = checks.filter(o=>o.kind==='fallback').length;
  const localChanges = proposal?.inspection;
  const discrepancy = [...proposal?.warnings??[],...localChanges?.unresolved??[]];
  const work = busy || leaving;
  return <div className="cue-studio-host">
    <ChatDialog className="motion-studio" title="Animate your video" busy={applying} onClose={close}>
      {leaving && <div className="motion-status studio-actions" role="alert">Discard your unapplied changes?
        <button className="cue-pill" autoFocus onClick={()=>setLeaving(false)}>Keep editing</button>
        <button className="cue-pill" onClick={()=>{cancel();onClose();}}>Discard changes</button>
      </div>}
      {(issue || props.issue || progress) && <div className="motion-status studio-actions" role={issue || props.issue?'alert':'status'}>
        {issue || props.issue || progress}
        {progress && !applying && <button className="cue-pill" onClick={back}>Stop</button>}
      </div>}
      <div className="motion-layout" data-reviewing={!!proposal} inert={leaving}>
        <section className="motion-side motion-brief" aria-label="Motion brief">
          <ModePicker mode={mode} disabled={busy || !!outgoing || book.unreadable(video.id)}
            onChange={mode=>book.update(video.id,{mode})}/>
          <fieldset disabled={blocked}>
            <div className="motion-mode">
              {(['compose','overlay','revise'] as const).map(mode=><button key={mode} aria-pressed={brief.mode===mode}
                disabled={mode==='revise'?!edit.scenes?.length:mode==='overlay'?!hasContent(edit):false}
                onClick={()=>setMode(mode)}>{mode==='compose' ? hasContent(edit)?'Append':'Create' : mode==='overlay'?'Overlay':'Revise'}</button>)}
            </div>
            <textarea aria-label="Describe the motion" rows={4} maxLength={8000} value={brief.message}
              placeholder={brief.mode==='revise'?'Select a shot and describe the change…':'What should move, and how should it feel?'}
              onChange={event=>{
                const message = event.target.value;
                const scene = brief.mode==='revise' && namedShot(edit,message);
                if (scene && scene!==selection?.scene) select({scene});
                describe(message);
              }}/>
            {!brief.message && brief.mode!=='revise' && <div className="studio-actions motion-examples">
              {examples.map(([name,message])=><button key={name} className="cue-pill" onClick={()=>describe(message)}>{name}</button>)}
            </div>}
            {brief.mode!=='revise' && <div className="motion-fields">
              <label>Seconds<input aria-label="Duration in seconds" type="number" min=".1" max="60" step=".1" value={brief.seconds || ''}
                onChange={e=>{overrides.current.seconds=true; patch({seconds:Number(e.target.value)});}}/></label>
              {!hasContent(edit) && <label>Format<FormatSelect label="Motion format" onChange={setFormat}
                value={brief.format==='project' ? videoSize(edit) : brief.format}
                project={{size:edit, selected:brief.format==='project', onSelect:()=>setFormat('project')}}/></label>}
              {brief.mode==='overlay' && <label>Start frame<input type="number" min={0} max={timelineFrames(edit)-1} value={brief.at}
                onChange={e=>patch({at:Number(e.target.value)})}/></label>}
            </div>}
            {!hasContent(edit) && typeof brief.format==='object' && <PixelFields size={brief.format} onChange={setFormat}/>}
            {brief.mode==='overlay' && <><label>Anchor to spoken words<input value={brief.word??''} maxLength={100}
              placeholder="Optional · from Script" onChange={e=>patch({word:e.target.value})}/></label>
              <small>Keep my cuts is on. Clip order, timing, masks and camera audio stay intact.</small></>}
          </fieldset>
          {target && !proposal && brandKit}
          <MotionReference focusShot={focusShot} display={expandReference ? boardHost : null} compare={!!proposal} project={video.projectId} video={video.id} base={base} usedSources={usedSources}
            reference={reference} brief={brief} allowFrames={allowFrames} disabled={busy || !!proposal || !!outgoing}
            onChange={(id,value,storyboard)=>{
              if (brief.parts.includes('palette')!==value.parts.includes('palette')) overrides.current.palette=true;
              setReference(id);setBrief(value);setBoard(storyboard);
            }}
            onBusy={setMeasuring} onSeek={seekReference}/>
          <section className="motion-generate">
            <SkillPicker message={brief.message} choice={choice} pinned={pinned} disabled={blocked}
              onPin={lead=>book.pin(video.projectId,lead)} onChange={choice=>book.choose(video.id,{choice})}/>
            <ModelPicker label="Motion model" value={model} disabled={blocked} onChange={setModel}/>
            <button className="cue-pill cue-primary" disabled={!ready} onClick={()=>generate(true)}>Review agent request</button>
            <button className="cue-pill" disabled={!ready} onClick={()=>generate(false)}>Preview locally</button>
            <small>Choose a model to use editing skills. Local sketches use built-in shapes and movement.</small>
          </section>
        </section>
        <div className="motion-canvas">
          <div className="motion-board" ref={showBoard} hidden={!expandReference}/>
          {outgoing?<AgentPreview outgoing={outgoing} send={send} back={back} disabled={busy}/>:expandReference && board ? null :
            <MotionStage project={video.id} edit={current} origins={proposal?.origins} brief={brief} before={edit} {...{media,player,start}} selected={selection}
              onSelect={select} disabled={busy}/>}
        </div>
        <section className="motion-side motion-controls" aria-label="Graphic properties">
          {proposal && <div className="motion-summary">
            {mode==='direct' && proposal.choices && <MotionOptions choices={proposal.choices} edit={current} busy={work}
              onTry={tryChoice} onLock={lockOpening}/>}
            <strong>Review changes</strong>
            <ul>{[...proposal.changes,...localChanges?.corrections??[]].map((line,i)=><li key={i}>{line}</li>)}</ul>
            {localChanges && <small>{localChanges.frames.length} frames checked · {localChanges.corrections.length} corrections</small>}
            {!!checks.length && <div className="motion-checks">
              <small>{fallback>0 && fallback+' of '+proposal.origins!.length+' shots use local fallback artwork. '}
                Orange dots mark fallback artwork or uncertain matches.</small>
              <button className="cue-pill" disabled={work} onClick={()=>{
                const index = checks.findIndex(o=>o.scene===selection?.scene);
                select({scene:checks[(index+1)%checks.length].scene});
              }}>Inspect next shot</button>
            </div>}
            {!!discrepancy.length && <details open><summary>{discrepancy.length} differences to review</summary>
              <ul>{discrepancy.map((line,i)=><li key={i}>{line}</li>)}</ul></details>}
            <div className="studio-actions">
              <button className="cue-pill" disabled={work} onClick={discard}>Discard</button>
              <button className="cue-pill cue-primary" disabled={work} onClick={apply}>
                {!localChanges?'Check changes':discrepancy.length?'Apply with differences':'Apply changes'}
              </button>
            </div>
          </div>}
          {target ?
            <MotionInspector key={target.id} scene={target} selected={selection?.layer}
              onSelect={layer=>select({scene:target.id,layer})} onChange={changeScene} onCompile={rebuild} disabled={work || !!outgoing}/>
          : <>{brandKit}
              <div className="motion-empty-controls"><strong>Layers</strong>
                <p>Select a shot in the preview to edit its artwork, lock a layer or adjust keyframes.</p></div>
            </>}
        </section>
      </div>
    </ChatDialog>
  </div>;
}
