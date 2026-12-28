import type {MotionThread} from './MotionChat.tsx';
import {ModePicker} from './DirectionControls.tsx';
import {useEditing} from './EditingContext.tsx';
import type {ModelId} from '../../shared/assistant.ts';
import {MotionStudio} from './MotionStudio.tsx';
import React, {useEffect, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {STARTER_STYLES, type DesktopStyle} from '../../shared/desktopStyle.ts';
import {matchForEdit, validMatch, type MatchPreview, type MatchSetup} from '../../shared/referenceMatch.ts';
import {recordingSources} from '../../shared/visuals.ts';
import {sourcePrivacyProblem} from '../../shared/sourcePrivacy.ts';
import {hasContent, type EditDoc} from '../../shared/types.ts';
import {api} from '../api.ts';
import type {EditorHandle} from '../components/EditView.tsx';
import {ChatDialog, messageOf} from './AgentDialogs.tsx';
import {desktopApi} from './api.ts';
import {MatchControls} from './MatchControls.tsx';
import {ReferenceReview} from './ReferenceReview.tsx';
import {ScriptPanel} from './ScriptPanel.tsx';
import {CoverStudio} from './CoverStudio.tsx';
import {StyleReferencePicker} from './StyleReferencePicker.tsx';
import {selectedFootage, type FrameRange} from './session.ts';
import './editStudio.css';

export type StudioTab = 'Match'|'Motion'|'Script'|'Cover';
type Props = {
  thread?:MotionThread;
  motion?:{scene?:string;message?:string}; model:ModelId; allowFrames:boolean;
  tab:StudioTab; video:DesktopVideo; edit:EditDoc; rows:DesktopMedia[]; handle:EditorHandle|null;
  onReviewReference:(setup:MatchSetup)=>void;
  initial?:MatchSetup; cuts:Pick<DesktopVideo,'id'|'title'>[];
  onSaveStyle:(style:DesktopStyle)=>void; onClose:()=>void; setRange:(range:FrameRange)=>void;
};

export function EditStudio(props:Props):React.ReactElement {
  const {video, edit, rows, handle, initial, cuts, onSaveStyle, onClose, setRange} = props;
  const {book} = useEditing();
  const [tab,setTab] = useState(props.tab);
  const [draft,setDraft] = useState(edit);
  const [leaving,setLeaving] = useState<StudioTab|'close'>();
  const [setup,setSetup] = useState<MatchSetup>(() => ({...initial,match:matchForEdit(edit,initial?.match)}));
  const [preview,setPreview] = useState<MatchPreview>();
  const [example,setExample] = useState<DesktopMedia>();
  const [styleName,setStyleName] = useState('');
  const [saved,setSaved] = useState('');
  const [progress,setProgress] = useState('');
  const [issue,setIssue] = useState('');
  const [importing,setImporting] = useState(false);
  const [applying,setApplying] = useState(false);
  const [transcribe,setTranscribe] = useState(false);
  const [base] = useState(() => handle?.current()?.base ?? '');
  const player = useRef<PlayerRef>(null);
  const request = useRef<AbortController | null>(null);
  const {match,reference} = setup;
  const snapshot = handle?.snapshot?.();
  const media = snapshot?.media ?? [];
  const selected = selectedFootage(video,rows);
  const busy = !!progress || applying || importing;
  const hasPattern = !!edit.preset?.pattern;
  const input = {...setup,project:video.id,base};
  const already = edit.texts.some(item => item.kind === 'caption');
  const first = !edit.clips.length;
  const taken = selected.filter(item => item.id !== reference?.id);
  const main = first ? (match.keepCuts ? taken.slice(0,1) : taken) : rows.filter(row => edit.clips.some(clip => clip.src === row.src));
  const canRead = main.filter(item => !item.protected && !item.missing && !item.unverified);
  const unavailableTake = first && main.length !== canRead.length;

  async function analyze():Promise<void> {
    const controller = new AbortController();
    request.current = controller;
    const {signal} = controller;
    setIssue('');
    setSaved('');
    try {
      if (transcribe && match.parts.includes('text') && !already) {
        for (const [i,row] of canRead.entries()) {
          if (row.id === reference?.id) continue;
          setProgress('Transcribing on this Mac · ' + (i+1) + ' of ' + canRead.length);
          await desktopApi.transcript(video.projectId,row.id,{action:'transcribe',signal});
        }
      }
      setProgress('Checking footage and measuring the reference…');
      const result = await desktopApi.match(input,signal);
      signal.throwIfAborted();
      setProgress('Checking the proposal and loading playback…');
      if (reference?.kind === 'file') {
        const files = await desktopApi.media(video.projectId,signal);
        const file = files.find(item => item.id === reference.id && !item.missing && !item.protected && !item.unverified);
        if (!file) throw new Error('The example changed. Choose it again.');
        setExample(file);
      } else setExample(undefined);
      await desktopApi.checkMatch({...input,check:result.scope},signal);
      signal.throwIfAborted();
      setPreview(result);
    } catch (error) {
      if (!signal.aborted) setIssue(messageOf(error));
    } finally {
      if (!signal.aborted) setProgress('');
    }
  }
  useEffect(() => {
    if (initial && !initial.motion && validMatch(match)) void analyze();
    return () => request.current?.abort();
  },[]);

  async function apply(after:EditDoc,onApplied?:()=>void):Promise<void> {
    setApplying(true);
    setIssue('');
    const controller = new AbortController();
    request.current = controller;
    try {
      if (!handle?.assistant || handle.project !== video.id) throw new Error('Reopen your video first.');
      if (preview) await desktopApi.checkMatch({...input,check:preview.scope},controller.signal);
      const disk = await api.project(video.id);
      controller.signal.throwIfAborted();
      const problem = sourcePrivacyProblem(after,[...disk.sourceRules ?? [],...handle.assistant.sourceRules()]);
      if (problem) throw new Error(problem);
      const available = new Set(disk.media.filter(row => !row.missing).map(item => item.src));
      if ([...recordingSources(after)].some(src => !available.has(src))) throw new Error('Relink missing footage first.');
      book.check(video.id,edit,after);
      await handle.assistant.apply(edit,after,undefined,controller.signal);
      onApplied?.();
      onClose();
    } catch (error) {
      if (!controller.signal.aborted) {setIssue(messageOf(error));setApplying(false);}
    }
  }

  function leave(next:StudioTab|'close', discard = false):void {
    if (next === tab) return;
    if (draft !== edit && !discard) {
      setLeaving(next);
      return;
    }
    if (next === 'close') return onClose();
    setLeaving(undefined);
    setDraft(edit);
    setIssue('');
    setPreview(undefined);
    setTab(next);
  }

  function save():void {
    if (!preview?.pattern) return;
    const {pattern,summary,after} = preview;
    const caption = after.texts.find(item => item.kind === 'caption');
    const seed = STARTER_STYLES.find(s => s.style === after.style) ?? STARTER_STYLES[1];
    const title = styleName.trim();
    try {
      onSaveStyle({...seed,id:'s-' + crypto.randomUUID(),title,pattern:{...pattern,choices:match},instructions:'',
        grade:null,
        y:Math.min(.85,Math.max(.15,pattern.caption?.y ?? caption?.y ?? seed.y)),
        color:pattern.caption?.color ?? caption?.color ?? seed.color,
        scale:Math.min(1.45,Math.max(.65,caption?.scale ?? seed.scale)),
        pacing:summary.medianSeconds < 1.6 ? 'Fast' : summary.medianSeconds > 4 ? 'Relaxed' : 'Balanced'});
      setSaved(title);
      setIssue('');
    } catch (error) {setIssue(messageOf(error));}
  }
  const collaborate = reference && !match.montage && validMatch(match) && <div className="studio-actions">
    <ModePicker mode={book.read(video.id).mode} disabled={busy || book.unreadable(video.id)}
      onChange={mode=>book.update(video.id,{mode})}/>
    <button className="cue-pill" disabled={busy || unavailableTake || (first && !main.length)}
      title="Review your reference and what to borrow in chat. Nothing is sent until you press Send."
      onClick={()=>props.onReviewReference({match,reference:reference.kind==='file'?{...reference,frames:false}:reference})}>
      Review with Cue</button>
  </div>;
  if (tab === 'Motion') return <MotionStudio thread={props.thread} video={video} edit={edit} initial={props.motion}
    reference={initial?.reference?.kind==='file'?initial.reference.id:undefined}
    media={media} base={base} applying={applying} issue={issue} model={props.model} allowFrames={props.allowFrames}
    start={handle?.frame?.()??0} onApply={apply} onClose={onClose}/>;
  return <div className="cue-studio-host"><ChatDialog title="Edit studio" className="edit-studio" busy={applying} onClose={() => leaving ? setLeaving(undefined) : leave('close')}>
    <nav aria-label="Studio tools">{(['Match','Motion','Script','Cover'] as const).map(name =>
      <button key={name} disabled={busy || (first && name !== 'Match' && name !== 'Motion')} aria-pressed={name === tab}
        onClick={() => leave(name)}>{name}</button>)}</nav>
    {leaving && <div role="alert" className="studio-actions">
      Discard the unapplied Script changes?
      <button className="cue-pill" autoFocus onClick={() => setLeaving(undefined)}>Keep editing</button>
      <button className="cue-pill" onClick={() => leave(leaving,true)}>Discard changes</button>
    </div>}
    {issue && <p className="studio-error" role="alert">{issue}</p>}
    <div className="cue-request-content" inert={!!leaving}>
      {tab === 'Match' && (preview ? <div className="studio-grid">
        <ReferenceReview project={video.id} edit={preview.after} media={media} reference={example}
          lengths={preview.lengths} referenceFps={preview.referenceFps} player={player}/>
        <section className="studio-panel">
          <h3>Review your match</h3>
          <p>{preview.summary.shots} reference shots · {preview.summary.medianSeconds} s median</p>
          {preview.summary.textUnavailable && <p>Couldn’t check text in this reference. Retry the match to check captions and titles.</p>}
          {preview.summary.titleY != null && <p>Fixed headline · {Math.round(preview.summary.titleY * 100)}% down</p>}
          {preview.summary.captionY != null && <p>Captions · {Math.round(preview.summary.captionY * 100)}% down</p>}
          {match.keepCuts && <strong>Timing and camera audio preserved</strong>}
          {preview.changes.length ? <ul>{preview.changes.map(change => <li key={change}>{change}</li>)}</ul> :
            <p>No changes for these settings. Try another part or add captions in Script.</p>}
          {match.parts.includes('text') && !preview.after.texts.some(t => t.kind === 'caption') &&
            <p>No timed words available. You can transcribe your take in Script.</p>}
          <div className="studio-actions">
            <button className="cue-pill" disabled={busy} onClick={() => {setPreview(undefined); setIssue('');}}>Adjust</button>
            <button className="cue-pill cue-primary" disabled={busy || !preview.changes.length}
              onClick={() => void apply(preview.after)}>{applying ? 'Applying…' : 'Apply match'}</button>
          </div>
          {collaborate}
          {example && preview.pattern && <div className="studio-save">
            <strong>Save these measurements</strong>
            <p>Keep the timing and appearance in Saved looks. No source footage or words are saved.</p>
            {saved ? <p role="status">Added “{saved}” to Saved looks</p> : <>
              <input aria-label="Look name" type="text" placeholder="Look name" maxLength={64} value={styleName}
                onChange={e => setStyleName(e.target.value)}/>
              <button className="cue-pill" disabled={busy || !styleName.trim()} onClick={save}>Save look</button></>}
          </div>}
        </section>
      </div> : <section className="studio-setup">
        <h3>What should we borrow?</h3>
        <p>Add a reference for timing, color or titles. This preview runs on your Mac. Your reference stays off the timeline.</p>
        <StyleReferencePicker project={video.projectId} usedSources={recordingSources(edit)}
          enabled={!progress && !applying} local allowFrames={false} cuts={cuts} value={reference}
          onChange={value => setSetup({...setup,reference:value})} importing={importing} onImport={setImporting} needsReference={false}/>
        {!reference && hasPattern && <p>Using saved look “{edit.preset?.title}”</p>}
        <MatchControls value={match} onChange={value => setSetup({...setup,match:value})} firstCut={first}
          allowMontage={!hasContent(edit)} disabled={busy}/>
        {first && <p>{main.length > 1 ? main.length + (match.montage ? ' recordings selected' : ' recordings in order') :
          'Main take · ' + (main[0]?.src.split('/').pop() ?? 'Add footage to this video first')}</p>}
        {unavailableTake && <p className="studio-error" role="alert">Choose available, unprotected footage in Media first.</p>}
        {match.parts.includes('text') && !already && !!canRead.length && <label>
          <input type="checkbox" disabled={busy} checked={transcribe} onChange={event => setTranscribe(event.target.checked)}/>
          Transcribe on this Mac if needed
        </label>}
        <div className="studio-actions">
          <button className="cue-pill cue-primary" disabled={busy || !validMatch(match) || (!reference && !hasPattern) || unavailableTake || (first && !main.length)}
            onClick={() => void analyze()}>Preview match</button>
          {progress && <span role="status">{progress}</span>}
        </div>
        {collaborate}
      </section>)}
      {tab === 'Script' && <ScriptPanel {...{video,edit,media,rows,applying,apply,draft,setDraft}} rules={snapshot?.savedRules} start={handle?.frame?.() ?? 0}
        onSelect={range => {handle?.seek?.(range.from);setRange(range);onClose();}}/>}
      {tab === 'Cover' && <CoverStudio {...{video,edit,base,rows}} start={handle?.frame?.() ?? 0}/>}
    </div>
  </ChatDialog></div>;
}
