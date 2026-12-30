import {useEditing} from './EditingContext.tsx';
import {activeDirection, type RequestChoice} from './directionBook.ts';
import {ModePicker, SkillPicker} from './DirectionControls.tsx';
import {EngineApproval, EngineMode} from './EngineReview.tsx';
import type {EngineReview, RenderChoice} from '../../shared/engineReview.ts';
import {motionEngine, selectSkills, type DrawingSkill} from '../../shared/skillRouting.ts';
import {checkPreview} from './agentChat.ts';
import {ModelPicker, modelEffort} from './ModelPicker.tsx';
import {RequestImages} from './RequestImages.tsx';
import React, {useEffect, useImperativeHandle, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {effortName, MODELS, type ModelId} from '../../shared/assistant.ts';
import {pictureName} from '../../shared/cards.ts';
import type {DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {validFormat, videoSize, type VideoFormat} from '../../shared/videoFormat.ts';
import {FormatSelect, PixelFields} from '../components/VideoFormat.tsx';
import {brandPlaceholder, defaultMotion, isLaunchFilm, motionPreferences, suggestedBrand, suggestedMotionParts, namedShot, resolveTarget, type MotionBrief, type MotionProposal, type MotionRequest, type MotionTarget} from '../../shared/motionBrief.ts';
import {hasLocks, scenePictures, sceneSpans, validateTimeline} from '../../shared/motionTimeline.ts';
import {MotionChat, type MotionThread} from './MotionChat.tsx';
import {revisionBrief, reviseDraft, shotLabel, shotLock, type Draft as Proposal} from './motionRevision.ts';
import {acceptsSuggestion, choiceReply, motionPitch, motionQuestion, pitchReply, referenceColors, referenceQuestionShot, refineMotionBrief, suggestedRevision} from './motionConversation.ts';
import {shotRendering, type EnginePin, type MotionScene, type ShotRendering} from '../../shared/scene.ts';
import {MissingEngine, ShotRenderer} from './ShotRenderer.tsx';
import {rendererCommand, rendererDecision, rendererTarget, withShotKit, type RendererCommand} from './rendererChat.ts';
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
  thread?:MotionThread;
  video:DesktopVideo; edit:EditDoc; base:string; media:MediaInfo[]; model:ModelId; allowFrames:boolean;
  start:number; reference?:string; initial?:{scene?:string;message?:string};
  applying:boolean; issue:string; onClose:()=>void; onApply:(after:EditDoc,onApplied:()=>void)=>Promise<void>;
};
type Advice = {text:string; target?:MotionTarget; referenceShot?:number; model:ModelId; quote?:boolean};
type Outgoing = {engine?:DrawingSkill; input:MotionRequest; scope?:string; referenceShot?:number; suggestion?:string; message:string; advice:boolean; preview:RequestPreview; pending?:RequestChoice};
type Drawing={plan?:MotionProposal; selection?:MotionTarget; input:MotionRequest; message:string; review:EngineReview; pending?:RequestChoice};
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

function AgentPreview({outgoing,send,back,disabled,inline}:{
  inline?:boolean; outgoing:Outgoing; send:()=>void; back:()=>void; disabled:boolean;
}):React.ReactElement {
  const {prompt,frames,model} = outgoing.preview;
  const count = outgoing.input.brief.stills.length;
  const sheets = count>frames.length;
  const name = MODELS.find(option=>option.id===model)!;
  return <section className="motion-outgoing" aria-label="Review motion request">
    <h3>{outgoing.advice ? 'Review your question' : 'Review before sending'}</h3>
    {outgoing.scope && <strong>{outgoing.scope}</strong>}
    {inline && <p>{outgoing.message}</p>}
    {outgoing.suggestion && <details open><summary>{outgoing.advice?'Quoted reply':'Suggestion to use'}</summary><p>{outgoing.suggestion}</p></details>}
    <p>{name.provider} · {name.label}{outgoing.preview.effort && ' · '+effortName(outgoing.preview.effort)+' effort'} · {count || 'No'} reference {count===1?'still':'stills'}
      {sheets && ' in '+frames.length+' sheets'}</p>
    {outgoing.preview.skills?.map(skill=><p key={skill.id}>{skill.name} · {skill.role} · {skill.version.slice(0,7)} · {skill.reason}
      {skill.omitted.length>0 && <span title={skill.omitted.join('\n')}> · Guides only · {skill.omitted.length} files omitted</span>}</p>)}
    {outgoing.engine && <p>After the model plans the shots, review {outgoing.engine.engine.id} separately or use the Cue draft.</p>}
    <p>Only the text and images shown here will be sent. Your recordings and brand image files stay on this Mac.</p>
    <RequestImages key={outgoing.preview.id} frames={frames} className="motion-stills"/>
    {inline ? <details><summary>Full text to send</summary><pre tabIndex={0}>{prompt}</pre></details> : <pre tabIndex={0}>{prompt}</pre>}
    <div className="studio-actions">
      <button className="cue-pill" disabled={disabled} onClick={back}>{inline?'Back to chat':'Back to brief'}</button>
      <button className="cue-pill cue-primary" disabled={disabled} onClick={send}>Send to {name.provider}</button>
    </div>
  </section>;
}

export function MotionStudio(props:Props):React.ReactElement {
  const {thread,edit,video,base,media,start,allowFrames,onClose,applying} = props;
  const {book,library,loading} = useEditing();
  const {mode} = book.read(video.id);
  const pending = book.next(video.id);
  const pinned = book.projectLead(video.projectId);
  const choice = pending?.choice ?? {lead:pinned};
  const [resume] = useState(!props.reference && thread?.resume?.base===base ? thread.resume : undefined);
  const [form,setBrief] = useState(()=>resume?.brief ?? startingBrief(props,book.approvedBrand(video.id,edit)));
  const [initial] = useState(form.message);
  const [edits,setEdits]=useState<Record<string,ShotRendering['kit']>>(resume?.kits ?? {});
  const [advanced,setAdvanced] = useState(false);
  const [reply,setReply] = useState(resume?.reply ?? '');
  const [previous,setPrevious] = useState<{draft:Proposal; selection?:MotionTarget}>();
  const [advice,setAdvice] = useState<Advice>();
  const [reference,setReference] = useState(resume?.reference ?? props.reference);
  const [board,setBoard] = useState<Storyboard>();
  const [viewedShot,viewShot] = useState(1);
  const [measuring,setMeasuring] = useState(false);
  const [selection,select] = useState<MotionTarget|undefined>(()=>initialTarget(props));
  const [model,setModel] = useState(props.model);
  const [outgoing,setOutgoing] = useState<Outgoing>();
  const [conversation]=useState(()=>thread?.chat.id ?? crypto.randomUUID());
  const [preference,setPreference]=useState<'auto'|'prefer'>('auto');
  const [drawing,setDrawing]=useState<Drawing>();
  const engineTicket=useRef<string|null>(null);
  const [missing,setMissing]=useState<{pin:EnginePin; input:MotionRequest; message:string; seed?:number}>();
  const reviewing=!!outgoing || !!drawing || !!missing;
  const [proposal,setProposal] = useState<Proposal>();
  const [issue,setIssue] = useState('');
  const [progress,setProgress] = useState('');
  const [leaving,setLeaving] = useState(false);
  const [departure,depart] = useState<()=>void>();
  const active = useRef<AbortController | null>(null);
  const ticket = useRef<string | null>(null);
  const player = useRef<PlayerRef>(null);
  const [boardHost,showBoard] = useState<HTMLDivElement|null>(null);
  const logo = useRef<HTMLInputElement>(null);
  const screens = useRef<HTMLInputElement>(null);
  const pics = usePictures(video.id,true,scenePictures(edit));
  const current = proposal?.after ?? edit;
  const target = current.scenes?.find(item=>item.id===selection?.scene);
  const brief = target && form.mode==='revise' && !proposal
    ? withShotKit(form,{rendering:shotRendering(target),edits:edits[target.id]}) : form;
  const usedSources = useMemo(()=>recordingSources(edit),[edit]);
  const busy = !!progress || applying;
  const blocked = busy || measuring || !!proposal || reviewing;
  const [started,setStarted] = useState(resume?.started ?? false);
  const inline = thread && !advanced;
  const pitch = motionPitch(brief,board);
  const lastAnswer = inline && advice?.model===model ? advice : undefined;
  const quoting = lastAnswer?.quote;
  const question = mode==='direct' && !quoting ? proposal?.choices?.find(c=>!c.answer) : undefined;
  const text = reply.trim();
  const accepting = !!inline && !quoting && acceptsSuggestion(text);
  const suggestion = accepting || quoting ? lastAnswer : undefined;
  const ask = quoting || !accepting && motionQuestion(text || (!proposal ? brief.message : ''));
  const pick = question && !suggestion && choiceReply(question,text);
  const aboutShot = !!proposal || brief.mode==='revise';
  const referenceShot = inline && !aboutShot && board && ask
    ? referenceQuestionShot(text || brief.message,board,viewedShot) ?? suggestion?.referenceShot : undefined;
  const referenceScope = referenceShot ? 'Reference shot '+referenceShot : undefined;
  const skillMessage = aboutShot ? text || brief.message : [brief.message,text].filter(Boolean).join('\n');
  const engine=!aboutShot && !ask ? motionEngine(library,skillMessage,choice) : undefined;
  const localEngine=engine?.instructions ? engine : undefined;
  const engineOnly=engine && !engine.instructions;
  const ready = !loading && !book.unreadable(video.id) && !blocked && !!brief.message.trim() && (!reference || !!board) &&
    !!brief.brand.trim() && (brief.format==='project' || validFormat(brief.format)) &&
    (brief.mode!=='revise' || !!target) && (!brief.stills.length || allowFrames);
  const patch = (changes:Partial<MotionBrief>)=>setBrief(previous=>({...previous,...changes}));
  function updateKit(changes:NonNullable<ShotRendering['kit']>):void {
    if (!target || brief.mode!=='revise') return patch(changes);
    setEdits(prior=>({...prior,[target.id]:{...prior[target.id],...changes}}));
  }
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

  function record(message:string,answer:string,motion:'local'|'agent'|'kept'|'discarded'='local'):void {
    if (!thread) return;
    const add = (message:string,answer:string,kind:typeof motion) => thread.book.recordMotion({
      project:video.id,conversation:thread.chat.id,base,model,message,answer,motion:kind,
    },resume?.draft ?? initial);
    thread.pause();
    if (!started && initial && message!==initial) {
      add(initial,[pitch.idea,mode==='direct' && pitch.question].filter(Boolean).join('\n\n'),'local');
    }
    setStarted(true);
    add(message,answer,motion);
  }
  function preserveReply():void {
    if (!thread) return;
    const chat = thread.book.forVideo(video).chats.find(item=>item.id===thread.chat.id);
    if (!chat || chat.draft && chat.draft!==(resume?.draft ?? initial)) return;
    if (!proposal) {
      // The text stays editable in normal chat. Keep the attached files in
      // memory for this cut only. Reopening rechecks the source and consent.
      const draft = [brief.message,reply].filter(Boolean).join('\n');
      thread.pause({video:video.id,conversation:chat.id,base,reference,brief:{...form,stills:[]},kits:edits,reply,draft,started});
      thread.book.change(video.id,chat.id,{draft});
    } else if (text) thread.book.change(video.id,chat.id,{draft:reply});
  }

  useImperativeHandle(thread?.navigation,()=>go=>{
    if (applying) return;
    player.current?.pause();
    depart(()=>go);
  });

  function cancel():void {
    active.current?.abort();
    active.current=null;
    if (ticket.current) revoke(ticket.current);
    ticket.current=null;
    if (engineTicket.current) void desktopApi.declineEngine(engineTicket.current).catch(()=>{});
    engineTicket.current=null;
  }
  function back():void {
    cancel();
    setProgress('');setOutgoing(undefined);setDrawing(undefined);setMissing(undefined);setIssue('');
  }
  function discard():void {
    back();
    setProposal(undefined);setPrevious(undefined);setAdvice(undefined);setLeaving(false);
    select(initialTarget(props));
  }
  function close():void {
    if (thread && advanced) {back();setAdvanced(false);return;}
    if (leaving) return setLeaving(false);
    if (proposal) return setLeaving(true);
    cancel();
    onClose();
  }
  useEffect(()=>cancel,[]);
  const unsaved = !!proposal || busy || reviewing || !!text || !!thread && started;
  useEffect(()=>{
    if (!unsaved) return;
    const warn = (event:BeforeUnloadEvent)=>event.preventDefault();
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[unsaved]);
  useEffect(()=>{
    if (outgoing && ((!allowFrames && outgoing.preview.frames.length) || reference && !board)) back();
  },[allowFrames,outgoing,reference,board]);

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
    const choices = keepSelection ? result.choices : motionChoices(edit,{...result,after:review.after},result.request?.brief ?? brief);
    setProposal({...result,after:review.after,inspection:review,choices});
    if (!keepSelection && brief.mode!=='revise') {
      const first = review.after.scenes?.find(item=>!edit.scenes?.some(existing=>existing.id===item.id));
      if (first) select({scene:first.id});
    }
  }

  async function preview(result:MotionProposal,input:MotionRequest,signal:AbortSignal,message:string,kind:'agent'|'local'):Promise<void> {
    const next = proposal ? reviseDraft(proposal,result,input) : {...result,original:result.after,request:input};
    book.check(video.id,edit,next.after);
    await inspect(next,signal,!!proposal);
    signal.throwIfAborted();
    if (input.brief.target) select(input.brief.target);
    if (!thread) return;
    if (proposal) setPrevious({draft:proposal,selection});
    if (!proposal) setBrief({...input.brief,stills:[]});
    else patch({stills:[]});
    setReply('');setAdvice(undefined);
    const count = result.origins?.length ?? result.after.scenes?.length ?? 0;
    const answer = input.brief.mode==='revise' ? result.changes.join(' · ') :
      (kind==='local'?'I sketched ':'I drafted ')+count+(count===1?' shot.':' shots.')+' Play it, then choose a shot or tell me what to change.';
    record(message,answer,kind);
  }

  async function reviewDrawing({input,message,skill,choice,plan,seed=crypto.getRandomValues(new Uint32Array(1))[0]}:{
    input:MotionRequest; message:string; skill:DrawingSkill; choice:RenderChoice; plan?:MotionProposal; seed?:number;
  },signal:AbortSignal):Promise<void> {
    if (plan && !plan.previewId) throw new Error('Review the guided draft again before drawing.');

    const review=await desktopApi.reviewEngine({...input,conversation,skill:skill.id,seed,...choice,guided:plan?.previewId},signal);
    if (signal.aborted || skill.version!==review.skill.version || skill.engine.digest!==review.engine.digest) {
      void desktopApi.declineEngine(review.token).catch(()=>{});
      signal.throwIfAborted();
      throw new Error('The skill changed. Review the new engine before using it.');
    }
    engineTicket.current=review.token;
    const first=plan?.origins?.[0];
    setDrawing({input,message,review,pending,plan,selection:first && {scene:first.scene}});
  }

  function previewPlan():void {
    if (!drawing?.plan) return;
    const {plan,input,message}=drawing;
    back();
    void run('Preparing the guided draft…',signal=>preview(plan,input,signal,message,'agent'));
  }

  function draw():void {
    if (!drawing || engineTicket.current!==drawing.review.token) return;
    void run('Rendering editable shots…',async signal=>{
      engineTicket.current=null;
      setDrawing(undefined);
      let result:MotionProposal;
      try {
        result=await desktopApi.renderEngine(drawing.review.token,signal);
      } catch (error) {
        if (drawing.plan && !signal.aborted) await preview(drawing.plan,drawing.input,signal,drawing.message,'agent');
        throw error;
      }
      signal.throwIfAborted();
      book.consume(video.id,drawing.pending);
      await preview(result,drawing.input,signal,drawing.message,drawing.plan?'agent':'local');
    });
  }

  function renderShot(command:RendererCommand,message:string,skill?:DrawingSkill):void {
    void run('Checking this shot…',async signal=>{
      if (proposal && !proposal.previewId) throw new Error('Keep your manual changes before switching renderer.');
      const scene=rendererTarget(current,command,selection);
      const rendering=shotRendering(scene);
      const decision=rendererDecision({action:command.action,rendering,library,
        selected:skill ?? (pending?.choice?.lead ? motionEngine(library,message,pending.choice) : undefined)});
      const currentBrief=withShotKit(form,{rendering,edits:edits[scene.id],preview:proposal?.request?.brief});
      const input:MotionRequest={project:video.id,base,reference,conversation,motionPreview:proposal?.previewId,
        brief:{...currentBrief,mode:'revise',word:undefined,stills:[],
          message:'Regenerate this shot',target:{scene:scene.id}}};
      if (decision.kind==='missing') {
        setMissing({input,message,pin:decision.pin,seed:rendering?.seed});
        return;
      }
      if (decision.kind==='engine') {
        const seed=command.action==='regenerate' && rendering?.by!=='cue' ? undefined : rendering?.seed;
        return reviewDrawing({input,message,skill:decision.skill,choice:{override:decision.override},seed},signal);
      }
      const result=await desktopApi.changeRenderer(input,decision.action,signal);
      await preview(result,input,signal,message,'local');
    });
  }

  function recoverShot(skill?:DrawingSkill):void {
    if (!missing) return;
    const {input,message,seed}=missing;
    void run(skill?'Checking the saved engine…':'Drawing a Cue preview…',async signal=>{
      if (skill) await reviewDrawing({input,message,skill,seed,choice:{}},signal);
      else {
        const result=await desktopApi.changeRenderer(input,'cue-once',signal);
        await preview(result,input,signal,'Preview with Cue · '+shotLabel(current,input.brief.target),'local');
      }
      setMissing(undefined);
    });
  }

  function generate(useModel:boolean):void {
    if (!inline && !ready) return;
    const asking = !!inline && ask;
    const command=aboutShot && !asking && rendererCommand(skillMessage);
    if (command) return renderShot(command,skillMessage);
    const message = inline && text || (started ? useModel?'Make the draft':'Preview locally' : brief.message);
    void run(useModel?'Preparing a private preview…':proposal?'Updating this shot…':'Drawing a local sketch…',async signal=>{
      if (proposal && !proposal.previewId) throw new Error('Keep your manual changes before asking for another revision.');
      if (accepting && (!suggestion || !useModel)) throw new Error('Tell me the change you want, or ask for a suggestion with this model first.');
      if (suggestion && (suggestion.target?.scene!==selection?.scene || suggestion.target?.layer!==selection?.layer)) {
        throw new Error('That suggestion was for '+shotLabel(current,suggestion.target)+'. Select it again or describe a new change.');
      }
      const instruction = accepting && suggestion && !selection?.layer ? suggestedRevision(suggestion.text) : skillMessage;
      const requestBrief = inline && aboutShot ? revisionBrief(brief,{edit:current,message:instruction,selection,advice:asking}) :
        inline && text ? asking ? {...brief,message:skillMessage} : refineMotionBrief(brief,text) :
        {...brief,target:brief.mode==='revise' ? resolveTarget(edit,brief.message,selection) : undefined};
      if (requestBrief.message.length>8000) throw new Error('Shorten the brief in Controls or send a shorter reply.');
      const input:MotionRequest = {project:video.id,base,reference,brief:requestBrief,
        conversation,motionPreview:proposal?.previewId};
      if (engine && (useModel ? engineOnly : localEngine)) {
        return reviewDrawing({input,message,skill:engine,choice:{mode:preference}},signal);
      }
      if (!useModel) {
        const result = await desktopApi.motionDraft(input,signal);
        return preview(result,input,signal,message,'local');
      }
      if (referenceShot!==undefined && !board?.shots[referenceShot-1]) throw new Error('Choose a shot in the reference storyboard.');
      const request:DesktopRequest = {project:video.id,base,selection:null,turn:crypto.randomUUID(),
        conversation,motionPreview:input.motionPreview,
        referenceShot,motionSuggestion:suggestion?.text,policy:asking?'Ask':'Review',history:[],model,effort:modelEffort(model),message:requestBrief.message,motion:requestBrief,
        skills:library.length ? selectSkills(library,requestBrief.message,choice) : undefined,
        direction:activeDirection(book.read(video.id),edit.clips.map(clip=>clip.id)),
        sharing:{details:true,history:false,transcript:false,frames:false,notes:false},
        ...(reference && {reference:{kind:'file',id:reference,frames:!!requestBrief.stills.length}})};
      const prepared = await desktopApi.prepare(request,signal);
      if (signal.aborted) return revoke(prepared.id);
      ticket.current=prepared.id;
      checkPreview(request,prepared);
      if (inline && requestBrief.target) select(requestBrief.target);
      const lead=prepared.skills?.find(role=>role.role==='lead');
      setOutgoing({input,preview:prepared,pending,message,advice:asking,referenceShot,
        engine:engine && !asking && lead?.id===engine.id && lead.version===engine.version ? engine : undefined,
        scope:referenceScope ?? shotLabel(current,requestBrief.target),suggestion:suggestion?.text});
    });
  }

  function send():void {
    if (!outgoing || ticket.current!==outgoing.preview.id) return;
    const label = outgoing.advice ? 'Considering your question…' :
      outgoing.scope ? 'Revising '+outgoing.scope+'…' : 'Designing your animation…';
    void run(label,async signal=>{
      book.consume(video.id,outgoing.pending);
      const response=await desktopApi.send(outgoing.preview.id,signal);
      signal.throwIfAborted();
      ticket.current=null;setOutgoing(undefined);
      if (outgoing.advice) {
        record(outgoing.message,response.text,'agent');
        patch({stills:[]});
        setReply('');setAdvice({text:response.text,target:outgoing.input.brief.target,referenceShot:outgoing.referenceShot,model:outgoing.preview.model});
        return;
      }
      if (!response.motion) throw new Error(response.regenerate || response.text || 'No motion proposal arrived.');
      if (outgoing.engine) {
        const {input,message,engine:skill}=outgoing;
        try {
          return await reviewDrawing({input,message,skill,choice:{mode:preference},plan:response.motion},signal);
        } catch (error) {
          if (!signal.aborted) await preview(response.motion,input,signal,message,'agent');
          throw error;
        }
      }
      await preview(response.motion,outgoing.input,signal,outgoing.message,'agent');
    });
  }

  function changeScene(value:MotionScene):void {
    if (!target || target.id!==value.id) return;
    const after = {...current,scenes:current.scenes!.map(item=>item.id===value.id?value:item)};
    try {validateTimeline(after);} catch (error) {setIssue(messageOf(error));return;}
    const summary = target.name+' · '+(selection?.layer ?? 'Shot settings');
    const changes = [...new Set([...proposal?.changes ?? [],summary])];
    setIssue('');
    setPrevious(undefined);setAdvice(undefined);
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
      if (thread) {
        const result = next.find(c=>c.kind===step.kind)!;
        setPrevious({draft:proposal,selection});setAdvice(undefined);
        record(pick===answer ? text : answer==='decide'?'You decide':answer==='rest'?'Handle the rest':step[answer],
          answer==='rest'?'I chose the remaining details and switched to Quick draft.':'I updated the preview with “'+result[result.answer ?? 'A']+'”.');
        if (pick===answer) setReply('');
      }
      if (answer==='rest') book.update(video.id,{mode:'quick'});
      const opening = next.find(c=>c.kind==='opening');
      if (opening?.kind==='opening' && (!thread || step.kind==='opening')) {
        select({scene:opening.scene});
        const first = sceneSpans(after).find(s=>s.scene.id===opening.scene);
        if (first) player.current?.seekTo(first.from);
      }
    });
  }
  function lockOpening(id:string,locked=true):void {
    if (!proposal) return;
    setProposal(shotLock(proposal,id,locked));
    setPrevious(prior=>prior && {...prior,draft:shotLock(prior.draft,id,locked)});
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
        record('Keep draft','I applied this draft to the timeline. You can undo it as one edit.','kept');
        preserveReply();
        const approved = thread && isLaunchFilm(brief) ? brief : proposal.request?.brief;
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
        if (mark) updateKit({logo:image.src});
        else {pictures.push(image.src);updateKit({pictures:[...pictures]});}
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

  const brandKit = <details open={inline ? undefined : !target} className="motion-kit">
      <summary>Brand kit{inline && ' · '+brief.brand+(brief.logo?' · Logo added':'')}</summary>
      <fieldset disabled={blocked}>
        <div className="motion-fields"><label>Brand<input value={brief.brand} maxLength={64} onChange={e=>{overrides.current.brand=true;updateKit({brand:e.target.value});}}/></label>
          <label>Accent<input type="color" value={brief.accent} onChange={e=>updateKit({accent:e.target.value})}/></label></div>
        {brief.brand===brandPlaceholder && <small>“Your brand” is a placeholder for the end title. Enter the name you want viewers to see.</small>}
        <label>Approved copy<input value={brief.copy} maxLength={120} placeholder="Optional closing line" onChange={e=>updateKit({copy:e.target.value})}/></label>
        <label>Brand notes<textarea value={brief.brandNotes??''} maxLength={2000} rows={2}
          placeholder="Product, palette and how to use your images" onChange={e=>patch({brandNotes:e.target.value})}/></label>
        <label>Mark<select value={brief.logo??''} onChange={e=>updateKit({logo:e.target.value || undefined})}>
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
          <button key={src} aria-label={'Remove '+pictureName(src)} onClick={()=>updateKit({pictures:brief.pictures.filter(file=>file!==src)})}>
            <img alt={pictureName(src)} src={mediaUrl(video.id,src)}/><span>×</span>
          </button>)}</div>}
      </fieldset>
    </details>;
  const guided=drawing?.plan;
  const expandReference = !guided && (inline || !reviewing) && !hasContent(current) && !!reference;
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
  const referencePanel = <MotionReference inline={!!inline} focusShot={focusShot} display={expandReference ? boardHost : null} compare={!!proposal} project={video.projectId} video={video.id} base={base} usedSources={usedSources}
            reference={reference} brief={brief} allowFrames={allowFrames} disabled={busy || reviewing || !!proposal && !inline}
            onChange={(id,value,storyboard)=>{
              if (reviewing && id!==reference) back();
              if (id!==reference || value.referenceRevision!==brief.referenceRevision || value.starts!==brief.starts) setAdvice(undefined);
              if (brief.parts.includes('palette')!==value.parts.includes('palette')) overrides.current.palette=true;
              setReference(id);setBrief(value);setBoard(storyboard);
            }}
            onBusy={setMeasuring} onSeek={seekReference} onViewShot={inline && !aboutShot ? viewShot : undefined}/>;
  const stage = <MotionStage project={video.id} edit={guided?.after ?? current} origins={(guided ?? proposal)?.origins}
    brief={brief} before={edit} {...{media,player,start}} selected={guided ? drawing.selection : selection}
    onSelect={guided ? selection=>setDrawing(item=>item && {...item,selection}) : select}
    followPlayhead={!!inline} disabled={busy || reviewing && !guided}/>;
  const checks = proposal?.origins?.filter(o=>o.kind==='fallback' || o.uncertain) ?? [];
  const fallback = checks.filter(o=>o.kind==='fallback').length;
  const localChanges = proposal?.inspection;
  const discrepancy = [...proposal?.warnings??[],...localChanges?.unresolved??[]];
  const work = busy || leaving || reviewing;
  const review=missing ? <MissingEngine pin={missing.pin} label={shotLabel(current,missing.input.brief.target)}
    keep={back} preview={()=>recoverShot()} review={recoverShot} disabled={busy}/> :
    drawing ? <EngineApproval review={drawing.review} approve={draw} usePlan={drawing.plan ? previewPlan : undefined} cancel={back} disabled={busy}/> :
    outgoing && <AgentPreview inline={!!inline} outgoing={outgoing} send={send} back={back} disabled={busy}/>;
  const rendering=engine && <EngineMode skill={engine} mode={preference} change={setPreference} disabled={blocked}/>;
  const renderer=aboutShot && target && !selection?.layer &&
    <ShotRenderer scene={target} label={shotLabel(current,selection)?.split(' · ')[0] ?? target.name} change={renderShot}
      disabled={work || loading || measuring || book.unreadable(video.id) || !!text && !!inline}/>;
  const localLabel=localEngine ? 'Review engine' : 'Preview locally';
  if (thread && inline) {
    const turnBlocked = busy || leaving || measuring || reviewing || loading || book.unreadable(video.id) ||
      !!reference && !board || !brief.brand.trim() || !!brief.stills.length && !allowFrames;
    const disabled = turnBlocked || !(proposal || quoting ? text : skillMessage.trim());
    const named = namedShot(current,text);
    const scope = referenceScope ?? shotLabel(current,named ? {scene:named} : selection);
    const choose = (words:string,typed=false) => {
      const next = refineMotionBrief(brief,words);
      setBrief(next);
      setIssue('');setAdvice(undefined);
      if (typed || words===text) setReply('');
      const follow = motionPitch(next,board);
      const confirmation = next.brand!==brief.brand ? 'I’ll use '+next.brand+' for the name.' :
        next.copy!==brief.copy && next.copy ? 'I’ll close on “'+next.copy+'” under the name.' :
        follow.writingLine ? 'I’ll make room for a line.' :
        pitch.part==='palette' ? next.parts.includes('palette') ? 'I’ll use the measured colors from each shot.' : 'I’ll use your brand colors from the kit.' :
        pitch.part==='timing' ? next.parts.includes('timing') ? 'I’ll cut on the same beats.' : 'I’ll give the new shots their own timing.' :
        words==='Name only' ? 'I’ll close on the name and leave out the tagline.' : 'I’ll leave the title as a placeholder for now.';
      record(typed ? text : words,[confirmation,follow.question].filter(Boolean).join('\n\n'));
    };
    const answer = !aboutShot && mode==='direct' && !suggestion && pitchReply(brief,pitch,text);
    const submit = () => {
      if (question && pick) tryChoice(question,pick);
      else if (answer) choose(answer,true);
      else generate(true);
    };
    const closeDraft = () => {
      if (proposal) record('Discard draft','I left the saved cut unchanged.','discarded');
      preserveReply();
      cancel();onClose();
    };
    const askForChoice = proposal ? question?.question : mode==='direct' && !quoting && pitch.question;
    const buttons = question ? [question.A,question.B,'You decide'] : !proposal && pitch.options;
    const previousTurn = thread.chat.turns.at(-1);
    const continuing = !!askForChoice && previousTurn?.motion==='local' && previousTurn.answer.endsWith(askForChoice);
    const colors = !proposal && askForChoice && pitch.part==='palette' && board ? referenceColors(board) : [];
    const guidance = <article className="cue-chat-answer mc-guidance" data-continuing={continuing}>
      {!continuing && <div className="cue-chat-byline"><b>Cue</b></div>}
      {reference && !board ? <p>{measuring?'I’m measuring the reference on this Mac…':'Check the reference before continuing.'}</p> : <>
        {!proposal && !started && <p>{pitch.idea}</p>}
        {!proposal && started && !askForChoice && !advice && <p>Ready to try it? Play a local sketch or review what I’ll send to the model.</p>}
        {rendering}
        {renderer}
        {question && <p>{question.pitch}</p>}
        {askForChoice && !continuing && <p>{askForChoice}</p>}
        {colors.length>0 && <div className="mc-palette" role="img" aria-label={'Reference colors '+colors.join(', ')}>
          {colors.map(color=><span key={color} title={color} style={{backgroundColor:color}}/>)}
        </div>}
        {buttons && askForChoice && <div className="cue-chat-actions">
          {buttons.map((label,i)=><button type="button" className="cue-pill" key={label} disabled={turnBlocked}
            title={question?'Update the playable preview without changing the saved cut':'Update this direction on your Mac'}
            onClick={()=>question ? tryChoice(question,i===0?'A':i===1?'B':'decide') : choose(label)}>{label}</button>)}
        </div>}
        {lastAnswer && <div className="cue-chat-actions">
          {!quoting && <button type="button" className="cue-pill" disabled={turnBlocked || !!text}
            title={shotLabel(current,lastAnswer.target)} onClick={()=>{select(lastAnswer.target);setReply('Use this direction');}}>
            Use this direction</button>}
          <button type="button" className="cue-pill" disabled={turnBlocked} aria-pressed={!!quoting}
            title="Quote just the last answer in a read-only question. Check it before sending."
            onClick={()=>{
              if (!quoting) select(lastAnswer.target);
              setAdvice({...lastAnswer,quote:!quoting});
            }}>{quoting?'Cancel follow-up':'Ask a follow-up'}</button>
        </div>}
        {proposal && <>
          {fallback>0 && <p>{fallback} of {proposal.origins!.length} shots use local fallback artwork.</p>}
          <details><summary>Changes in this draft</summary><ul>
            {[...proposal.changes,...localChanges?.corrections??[]].map((line,i)=><li key={i}>{line}</li>)}
          </ul></details>
          {!!discrepancy.length && <details open><summary>{discrepancy.length} differences to review</summary>
            <ul>{discrepancy.map((line,i)=><li key={i}>{line}</li>)}</ul></details>}
        </>}
      </>}
    </article>;
    return <>
      {departure && <ChatDialog title="Leave this draft?" className="mc-leave" onClose={()=>depart(undefined)}>
        <p>Your messages stay in chat. Leaving discards the preview and its reference settings.</p>
        <div className="cue-dialog-actions">
          <button className="cue-pill" autoFocus onClick={()=>depart(undefined)}>Keep editing</button>
          <button className="cue-pill" onClick={()=>{closeDraft();departure();}}>Discard and leave</button>
        </div>
      </ChatDialog>}
      <MotionChat thread={thread} brief={brief} first={started ? undefined : initial} message={reply}
      onMessage={value=>{player.current?.pause();setReply(value);}} scope={scope} quoting={quoting} question={guidance} progress={progress} applying={applying} problem={issue || props.issue}
      disabled={disabled} status={guided?'Cue draft · Unsaved':proposal?'Draft · Unsaved':measuring?'Analyzing…':'Direction'}
      primary={pick?'Update preview':answer?'Reply':ask?'Review question':aboutShot?'Review change':engineOnly?'Review engine':'Review draft'}
      local={ask || pick || answer || accepting || aboutShot && rendererCommand(skillMessage) ? undefined : aboutShot?'Try locally':localLabel} onSubmit={submit} onLocal={()=>generate(false)}
      onOpen={()=>setAdvanced(true)} onClose={reviewing?back:proposal?close:closeDraft} onStop={back}
      files={!proposal && brandKit} onLogo={()=>logo.current?.click()} onImages={()=>screens.current?.click()}
      reference={(!proposal || reference) && <details className="mc-reference" open={reference && !board ? true : undefined}>
        <summary>{reference ? 'Reference · '+(brief.stills.length ? brief.stills.length+' selected stills' : 'No stills selected') : 'Add reference'}</summary>
        {referencePanel}
        {reference && !allowFrames && <button className="cue-pill" disabled={busy} onClick={thread.enableFrames}>Allow frame sharing</button>}
      </details>}
      review={review}
      options={<>
        <ModePicker compact mode={mode} disabled={turnBlocked} onChange={mode=>book.update(video.id,{mode})}/>
        <SkillPicker compact message={skillMessage} choice={choice} pinned={pinned} disabled={turnBlocked}
          onPin={lead=>book.pin(video.projectId,lead)} onChange={choice=>book.choose(video.id,{choice})}/>
        <ModelPicker compact label="Motion model" value={model} disabled={turnBlocked}
          onChange={model=>{if (model!==lastAnswer?.model) setAdvice(undefined);setModel(model);thread.onModel(model);}}/>
      </>}
      stage={<><div className="motion-board" ref={showBoard} hidden={!expandReference}/>{!expandReference && stage}</>}
      draft={proposal && <div className="mc-draft" role={leaving?'alert':'group'} aria-label="Draft actions">
        {leaving ? <>
          <strong>Discard this draft?</strong>
          <button className="cue-pill" onClick={()=>setLeaving(false)}>Keep editing</button>
          <button className="cue-pill" onClick={closeDraft}>Discard changes</button>
        </> : <>
          <strong>Saved cut unchanged</strong>
          {previous && <button className="cue-pill" disabled={turnBlocked} onClick={()=>{
            setProposal(previous.draft);select(previous.selection);setPrevious(undefined);setIssue('');setAdvice(undefined);
            record('Undo change','I restored the previous draft.');
          }}>Undo change</button>}
          {target && <button className="cue-pill" disabled={turnBlocked} onClick={()=>{
            lockOpening(target.id,!target.locked);
          }}>{target.locked?'Unlock shot':'Lock shot'}</button>}
          <button className="cue-pill" disabled={busy || reviewing} onClick={close}>Discard</button>
          <button className="cue-pill cue-primary" disabled={turnBlocked} onClick={apply}>
            {!localChanges?'Check changes':discrepancy.length?'Keep with differences':'Keep draft'}
          </button>
        </>}
      </div>}/>
    </>;
  }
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
          <ModePicker mode={mode} disabled={busy || reviewing || book.unreadable(video.id)}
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
          {referencePanel}
          <section className="motion-generate">
            <SkillPicker message={brief.message} choice={choice} pinned={pinned} disabled={blocked}
              onPin={lead=>book.pin(video.projectId,lead)} onChange={choice=>book.choose(video.id,{choice})}/>
            <ModelPicker label="Motion model" value={model} disabled={blocked} onChange={setModel}/>
            {rendering}
            <button className="cue-pill cue-primary" disabled={!ready} onClick={()=>generate(true)}>{engineOnly?'Review engine':'Review agent request'}</button>
            <button className="cue-pill" disabled={!ready} onClick={()=>generate(false)}>{localLabel}</button>
            <small>{engine ? 'Review engine inputs separately on this Mac.' : 'Local sketches use built-in shapes and movement.'}</small>
          </section>
        </section>
        <div className="motion-canvas">
          <div className="motion-board" ref={showBoard} hidden={!expandReference}/>
          {review || (expandReference && board ? null : stage)}
        </div>
        <section className="motion-side motion-controls" aria-label="Graphic properties">
          {renderer}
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
              onSelect={layer=>select({scene:target.id,layer})} onChange={changeScene} onCompile={rebuild} disabled={work}/>
          : <>{brandKit}
              <div className="motion-empty-controls"><strong>Layers</strong>
                <p>Select a shot in the preview to edit its artwork, lock a layer or adjust keyframes.</p></div>
            </>}
        </section>
      </div>
    </ChatDialog>
  </div>;
}
