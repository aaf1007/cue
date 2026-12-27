import {type SourceRule} from '../../shared/sourcePrivacy.ts';
import {editorPrivacy} from './editorPrivacy.ts';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {withAutoCaptions, type Heard} from '../../shared/captions.ts';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {styleAutoCaptions} from '../../shared/desktopStyle.ts';
import {clipAtFrame, clipsTotal} from '../../shared/timing.ts';
import {placeVisual, type Visual} from '../../shared/visuals.ts';
import {scriptLines} from '../../shared/visualRhythm.ts';
import type {EditDoc,MediaInfo} from '../../shared/types.ts';
import {CutPlayer} from '../components/CutPlayer.tsx';
import {desktopApi} from './api.ts';
import {filename} from './library.ts';
import {VisualLane} from './ReferenceReview.tsx';
import type {FrameRange} from './session.ts';

type Props = {
  rules?:readonly SourceRule[];
  draft:EditDoc; setDraft:(edit:EditDoc)=>void;
  video:DesktopVideo; edit:EditDoc; media:MediaInfo[]; rows:DesktopMedia[]; start:number; applying:boolean;
  apply:(edit:EditDoc)=>Promise<void>; onSelect:(range:FrameRange)=>void;
};

export function ScriptPanel({video,edit,media,rows,start,applying,apply,onSelect,rules,draft,setDraft}:Props):React.ReactElement {
  const player = useRef<PlayerRef>(null);
  const total = clipsTotal(edit);
  const [frame,setFrame] = useState(Math.min(start,total-1));
  const [status,setStatus] = useState('');
  const [issue,setIssue] = useState('');
  const coverage = useMemo(() => editorPrivacy(draft,media,rules),[draft,media,rules]);
  const [source,setSource] = useState('');
  const [offset,setOffset] = useState(0);
  const [duration,setDuration] = useState(2);
  const request = useRef<AbortController|null>(null);
  const lines = useMemo(() => scriptLines(draft),[draft]);
  const line = lines.find(line => frame >= line.from && frame < line.to);
  const host = clipAtFrame(draft,frame)!;
  const active = host.clip.visuals?.find(item => item.from <= host.offset && item.from + item.frames > host.offset);
  const options = rows.filter(item => video.mediaIds.includes(item.id) && !item.protected && !item.missing &&
    !item.unverified && item.src !== host.clip.src);
  const file = options.find(row => row.id === source) ?? options[0];
  const locked = applying || !!status;
  const end = Math.min(host.from + host.len, line?.to ?? frame + Math.max(1,Math.round(duration * edit.fps)));
  function jump(to:number):void {
    player.current?.pause();
    player.current?.seekTo(to);
    setFrame(to);
    setIssue('');
  }
  useEffect(() => {
    const current = player.current;
    if (!current) return () => request.current?.abort();
    const update = () => setFrame(Math.min(total-1,current.getCurrentFrame()));
    current.addEventListener('frameupdate',update);
    return () => {current.removeEventListener('frameupdate',update);request.current?.abort();};
  },[total,coverage.problem]);

  async function transcribe():Promise<void> {
    player.current?.pause();
    const controller = new AbortController();
    request.current = controller;
    const {signal} = controller;
    const heard:Heard = {};
    const audible = new Set(edit.clips.filter(clip => !clip.muted && clip.volume !== 0).map(clip => clip.src));
    const recordings = rows.filter(row => audible.has(row.src) && !row.protected && !row.unverified && !row.missing);
    setIssue('');
    try {
      for (const [i,row] of recordings.entries()) {
        setStatus('Reading speech · ' + (i+1) + ' of ' + recordings.length);
        heard[row.src] = await desktopApi.transcript(video.projectId,row.id,{action:'transcribe',signal});
      }
      signal.throwIfAborted();
      const next = withAutoCaptions(draft,heard,'lines',() => crypto.randomUUID());
      if (!scriptLines(next).length) throw new Error('No speech found in unprotected camera audio.');
      setDraft(styleAutoCaptions(draft,next));
    } catch (error) {
      if (!signal.aborted) setIssue(error instanceof Error ? error.message : 'Unable to read speech.');
    } finally {if (!signal.aborted) setStatus('');}
  }

  function change(kind?:Visual['kind']):void {
    player.current?.pause();
    setIssue('');
    let clip = host.clip;
    if (!kind) {
      const visuals = clip.visuals?.filter(item => item !== active);
      clip = {...clip,visuals:visuals?.length ? visuals : undefined};
    } else {
      const window = {from:host.offset,frames:end - frame};
      if (kind !== 'punch' && (!file || offset < 0 || !Number.isFinite(offset) ||
          window.frames > Math.round((file.duration-offset) * edit.fps))) {
        setIssue('This recording is too short for that selection. Choose an earlier source time or a shorter range.');
        return;
      }
      try {
        clip = placeVisual(clip,kind === 'punch' ? {...window,kind} : {...window,kind,src:file.src,in:offset});
      } catch {setIssue('There’s already a visual in that range. Select it on the track to remove it first.');return;}
    }
    setDraft({...draft,clips:draft.clips.with(host.index,clip)});
  }
  return <div className="studio-grid">
    <div className="match-review">
      <div className="match-players"><div className="match-player">
        {coverage.problem ? <p role="alert" className="studio-error">{coverage.problem}</p> :
          <CutPlayer project={video.id} edit={draft} media={coverage.media} start={frame} player={player} spaceKeyToPlayOrPause={false}/>}
      </div></div>
      <div className="match-tracks">
        <VisualLane edit={draft} frame={frame} jump={jump}/>
        <label><time>{(frame/edit.fps).toFixed(2)} s</time><input type="range" aria-label="Script time"
          min={0} max={total-1} value={frame} onChange={e => jump(Number(e.target.value))}/></label>
      </div>
    </div>
    <section className="studio-panel">
      <h3>Script</h3>
      {lines.length ? <div className="script-lines">{lines.map(item =>
        <button key={item.id} aria-pressed={item === line} onClick={() => jump(item.from)}>
          <time>{(item.from / draft.fps).toFixed(2)} s</time>{item.text}
        </button>)}</div> : <>
        <p>Turn speech into clickable, timed captions. Audio stays on this Mac.</p>
        <button className="cue-pill" disabled={locked || !!coverage.problem || draft.texts.some(t => t.auto)}
          onClick={() => void transcribe()}>{status || 'Transcribe on this Mac'}</button>
      </>}
      <strong>Visuals · {(frame/edit.fps).toFixed(2)}–{(end/edit.fps).toFixed(2)} s</strong>
      {active ? <button className="cue-pill" disabled={locked} onClick={() => change()}>Remove visual</button> : <>
        {!line && <label>Length (s) <input type="number" min={.1} step={.1} value={duration}
          onChange={e => setDuration(Math.max(.1, Number(e.target.value)))}/></label>}
        {options.length > 0 ? <>
          <select aria-label="Insert footage" value={file.id} onChange={e => {setSource(e.target.value);setOffset(0);}}>
            {options.map(row => <option key={row.id} value={row.id}>{filename(row)} · {row.duration.toFixed(1)} s</option>)}
          </select>
          <label>Start in recording (s) <input type="number" min={0} step={.1} value={offset}
            onChange={e => setOffset(Number(e.target.value))}/></label>
        </> : <p>Add another recording to this video for screen inserts and B-roll.</p>}
        <div className="studio-actions">{(['punch','screen','broll'] as const).map(kind =>
          <button className="cue-pill" key={kind} disabled={locked || (kind !== 'punch' && !file)}
            onClick={() => change(kind)}>{{punch:'Punch-in',screen:'Screen',broll:'B-roll'}[kind]}</button>)}</div>
      </>}
      {issue && <p role="alert" className="studio-error">{issue}</p>}
      {draft !== edit ? <div className="studio-actions">
        <button className="cue-pill" disabled={locked} onClick={() => setDraft(edit)}>Reset</button>
        <button className="cue-pill cue-primary" disabled={locked || !!coverage.problem} onClick={() => void apply(draft)}>Apply changes</button>
      </div> : <button className="cue-pill cue-primary" disabled={locked} onClick={() => onSelect({from:line?.from ?? frame,to:end})}>
        Select in editor</button>}
    </section>
  </div>;
}
