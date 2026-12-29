import React, {useEffect, useMemo, useRef, useState} from 'react';
import {correctBoundaries, InvalidStoryboard, maxReferenceStills, storyboardStills, type BoundaryEdit,
  type MotionTrack, type Region, type Storyboard as Board, type StoryboardShot} from '../../shared/storyboard.ts';
import {MOVE_NAMES} from '../../shared/effects.ts';
import {ReferenceStrip,referenceTime} from './ReferenceStrip.tsx';
import {IconChevron, IconPause, IconPlay, IconSplit} from '../components/icons.tsx';
import './storyboard.css';

type Props = {
  storyboard:Board;
  src:string;
  disabled:boolean;
  lockCuts?:boolean;
  allowFrames:boolean;
  selected:number[];
  focusShot?:number;
  onViewShot?:(shot:number)=>void;
  inline?:boolean;
  onSelected:(frames:number[]) => void;
  onChange:(starts:number[]) => void;
  onSeek?:(seconds:number) => void;
};

const percent = (n:number) => Math.round(n*100) + '%';
const time = (frame:number, fps:number) => (frame/fps).toFixed(2) + ' s';

function describeTrack({poses,easing,confidence}:MotionTrack):string {
  const end = poses.at(-1)!;
  const scale = Math.abs(end.scale-1) > .03 ? ' · ' + end.scale.toFixed(2) + '×' : '';
  const movement = easing === 'unknown' ? 'unclear motion' : easing;
  return movement + scale + (confidence < .7 && easing !== 'unknown' ? ' (uncertain)' : '');
}

function RegionBox({region,kind}:{region:Region;kind:'subject'|'type'}):React.ReactElement {
  return <i aria-hidden="true" data-kind={kind} style={{
    left:region.x*100+'%',top:region.y*100+'%',width:region.width*100+'%',height:region.height*100+'%',
  }}/>;
}

function Evidence({board,shot}:{board:Board;shot:StoryboardShot}):React.ReactElement {
  const subject = shot.subjects[0];
  const ticks = board.onsets.filter(frame => frame >= shot.fromFrame && frame < shot.fromFrame+shot.frames);
  const camera = shot.effects?.move?.type;
  return <dl className="sb-evidence">
    <dt>Cut</dt><dd>{shot.fromFrame === 0 ? 'Start' : shot.transition?.type ?? 'Hard cut'}
      {shot.confidence < .75 && <em> · uncertain</em>}</dd>
    <dt>Palette</dt><dd className="sb-palette">{shot.palette.length ? shot.palette.map((color,i) =>
      <span key={i} style={{backgroundColor:color}} title={color} role="img" aria-label={color}/>) : 'No clear colors'}</dd>
    <dt>Camera</dt><dd>{shot.camera && camera ? MOVE_NAMES[camera] + ' · ' + describeTrack(shot.camera) : 'No clear move'}</dd>
    <dt>Subject</dt><dd>{subject ? <>
      {percent(subject.x+subject.width/2)} across, {percent(subject.y+subject.height/2)} down
      {subject.track ? ' · ' + describeTrack(subject.track) : ' (estimate)'}
    </> : 'No clear subject'}</dd>
    <dt>Type</dt><dd>{shot.typeRegions.length ? shot.typeRegions.length + ' possible text ' +
      (shot.typeRegions.length === 1 ? 'line' : 'lines') : 'No clear placement'}</dd>
    <dt>Sound</dt><dd>{board.audio === 'silent' ? 'Silent' : board.audio === 'unavailable' ? 'Timing unavailable' :
      ticks.length ? (ticks.length === 1 ? 'Frame ' : 'Frames ') + ticks.slice(0,6).join(', ') +
        (ticks.length > 6 ? ' and ' + (ticks.length-6) + ' more' : '') : 'No clear attacks'}</dd>
  </dl>;
}

function CutControls({storyboard,disabled,index,frame,onChange}:Pick<Props,'storyboard'|'disabled'|'onChange'> &
  {index:number; frame:number}):React.ReactElement {
  const {fromFrame,frames} = storyboard.shots[index];
  const [value,setValue] = useState(String(fromFrame));
  const [issue,setIssue] = useState('');
  const min = index > 0 ? storyboard.shots[index-1].fromFrame + 1 : 0;
  const max = fromFrame + frames - 1;
  const start = Number(value);
  const invalid = !Number.isInteger(start) || start < min || start > max;
  function apply(edit:BoundaryEdit):void {
    try {
      const starts = correctBoundaries(storyboard,edit);
      setIssue('');
      onChange(starts);
    } catch (error) {
      if (!(error instanceof InvalidStoryboard)) throw error;
      setIssue(error.message);
    }
  }
  return <div className="sb-cuts">
    <div>
      <button type="button" disabled={disabled || frame === fromFrame} onClick={() => apply({type:'split',frame})}>
        <IconSplit size={14}/> Split at frame {frame}</button>
      <button type="button" disabled={disabled || !index} onClick={() => apply({type:'merge',fromFrame})}>Merge with previous</button>
    </div>
    {index > 0 && <div>
      <label>Start frame <input type="number" value={value} min={min} max={max} step="1"
        aria-invalid={invalid} disabled={disabled} onChange={event => setValue(event.currentTarget.value)}/></label>
      <button type="button" disabled={disabled || invalid || start === fromFrame}
        onClick={() => apply({type:'move',fromFrame,frame:start})}>Move cut</button>
    </div>}
    {invalid ? <small role="alert">Choose a frame from {min} to {max}.</small> :
      issue && <small role="alert">{issue}</small>}
  </div>;
}

function Review({storyboard,src,disabled,lockCuts,allowFrames,selected,onSelected,onChange,onSeek,focusShot,onViewShot,inline}:Props):React.ReactElement {
  const {shots,fps} = storyboard;
  const last = shots.at(-1)!;
  const max = last.fromFrame+last.frames-1;
  const video = useRef<HTMLVideoElement>(null);
  const [position,setPosition] = useState(shots[0].sampleFrame);
  const [decoded,setDecoded] = useState<number>();
  const [ratio,setRatio] = useState(16/9);
  const [unavailable,setUnavailable] = useState(!src);
  const [playing,setPlaying] = useState(false);
  const [regions,setRegions] = useState(false);
  const frame = Math.min(position,max);
  const index = shots.findLastIndex(shot => frame >= shot.fromFrame);
  const shot = shots[index];
  useEffect(()=>{onViewShot?.(index+1);},[index,onViewShot]);
  const atSample = frame === shot.sampleFrame;
  const checked = selected.includes(frame);
  const singles = useMemo(()=>storyboardStills(storyboard,'shots'),[storyboard]);
  const motion = useMemo(()=>storyboardStills(storyboard,'motion'),[storyboard]);
  const matches = (frames:number[]) => frames.length===selected.length && frames.every(f=>selected.includes(f));
  const full = shots.length<=maxReferenceStills;
  const options = useMemo(() => shots.map((item,i) => <option key={item.fromFrame} value={i}>
    Shot {i+1} of {shots.length} · {(item.fromFrame/fps).toFixed(2)}–{time(item.fromFrame+item.frames,fps)}
  </option>),[shots,fps]);
  const seconds = frame/fps;
  const seekTime = (duration:number) => referenceTime(frame,fps,duration);
  function togglePlayback():void {
    const player = video.current;
    if (!player) return;
    if (!player.paused) return player.pause();
    if (frame===max || player.ended) player.currentTime=0;
    void player.play().catch(error=>{if (error.name!=='AbortError') setUnavailable(true);});
  }
  useEffect(()=>{
    const player = video.current;
    if (!playing || !player) return;
    let callback:number;
    const update:VideoFrameRequestCallback = (_,metadata)=>{
      setPosition(Math.floor(metadata.mediaTime*fps));
      callback=player.requestVideoFrameCallback(update);
    };
    callback=player.requestVideoFrameCallback(update);
    return ()=>player.cancelVideoFrameCallback(callback);
  },[playing,fps]);
  useEffect(()=>{if (disabled) video.current?.pause();},[disabled]);
  function align():void {
    const player = video.current;
    if (!player || !player.paused || playing || !Number.isFinite(player.duration)) return;
    const target = seekTime(player.duration);
    if (Math.abs(player.currentTime-target) > .00005) player.currentTime = target;
    else if (!player.seeking && player.readyState >= 2) setDecoded(frame);
  }
  useEffect(align,[seconds,playing]);
  useEffect(()=>{
    const focused = focusShot && shots[focusShot-1];
    if (focused) setPosition(at=>at>=focused.fromFrame && at<focused.fromFrame+focused.frames ? at : focused.sampleFrame);
  },[focusShot,shots]);
  function seek(next:number):void {
    video.current?.pause();
    if (next !== frame) setDecoded(undefined);
    setPosition(next);
    onSeek?.(next/fps);
  }
  function markDecoded():void {
    const player = video.current;
    if (player && !player.seeking && Math.abs(player.currentTime-seekTime(player.duration)) < .00005) setDecoded(frame);
  }
  const ready = !playing && atSample && decoded === frame && !unavailable;
  return <section className="cue-storyboard" inert={!!inline && disabled} aria-label="Reference storyboard">
    <div className="sb-nav">
      <button type="button" aria-label="Previous reference shot" disabled={!index}
        onClick={() => seek(shots[index-1].sampleFrame)}><IconChevron/></button>
      <select aria-label="Reference shot" value={index}
        onChange={event => seek(shots[Number(event.currentTarget.value)].sampleFrame)}>{options}</select>
      <button type="button" aria-label="Next reference shot" disabled={index === shots.length-1}
        onClick={() => seek(shots[index+1].sampleFrame)}><IconChevron/></button>
    </div>
    <div className="sb-stage">
      {unavailable ? <span role="status">Local preview unavailable</span> :
        <div style={{width:'min(100%, calc(' + ratio + ' * var(--reference-height, 28dvh)))'}}>
          <video ref={video} style={{aspectRatio:ratio}} muted playsInline preload="auto" src={src} aria-label="Muted reference preview"
            onPlay={()=>{setPlaying(true);setDecoded(undefined);}} onPause={()=>setPlaying(false)}
            onLoadedMetadata={event => {
              const media = event.currentTarget;
              if (media.videoWidth && media.videoHeight) setRatio(media.videoWidth/media.videoHeight);
              align();
            }} onLoadedData={markDecoded} onSeeked={markDecoded} onError={() => setUnavailable(true)}/>
          {regions && ready && <>
            {shot.subjects.map((subject,i) => <RegionBox key={i} region={subject} kind="subject"/>)}
            {shot.typeRegions.map((type,i) => <RegionBox key={i} region={type} kind="type"/>)}
          </>}
        </div>}
    </div>
    <div className="sb-scrub">
      {inline && <button type="button" className="cue-icon" disabled={unavailable || disabled}
        onClick={togglePlayback} aria-label={playing?'Pause reference':'Play reference'} title={playing?'Pause':'Play the reference without sound'}>
        {playing?<IconPause/>:<IconPlay/>}</button>}
      <input type="range" min={0} max={max} step="1" value={frame} aria-label="Scrub reference"
        aria-valuetext={'Frame ' + frame + ' at ' + time(frame,fps)}
        style={{'--at':max ? frame/max : 0} as React.CSSProperties}
        onChange={event => seek(event.currentTarget.valueAsNumber)}/>
      <time>{time(frame,fps)} · f{frame}</time>
    </div>
    {inline && <ReferenceStrip src={src} board={storyboard} index={index} onSelect={seek}/>}
    <div className="sb-tools">
      <span>{shot.frames} {shot.frames === 1 ? 'frame' : 'frames'} · {Number(fps.toFixed(2))} fps</span>
      {!atSample ? <button type="button" onClick={() => seek(shot.sampleFrame)}>View still</button> :
        <button type="button" disabled={!ready || !(shot.subjects.length || shot.typeRegions.length)}
          aria-pressed={regions} onClick={() => setRegions(!regions)}>Show regions</button>}
    </div>
    {regions && ready && <small>Solid outlines mark possible subjects. Dashed outlines mark possible text.</small>}
    {allowFrames && <div className="sb-share" role="group" aria-label="Reference images for the agent">
      <div className="sb-coverage">
        <button type="button" disabled={disabled || playing || unavailable} aria-pressed={matches(singles)}
          title={full ? 'Choose one still from every shot' : 'Choose shots evenly across the reference'}
          onClick={()=>onSelected(singles)}>{full ? 'Every shot' : 'Sample shots'} · {singles.length}</button>
        {motion.length>singles.length && <button type="button" disabled={disabled || playing || unavailable}
          aria-pressed={matches(motion)} title="Include every shot and add frames to show movement and changes in color"
          onClick={()=>onSelected(motion)}>Motion detail · {motion.length}</button>}
      </div>
      <label><input type="checkbox" checked={checked}
        disabled={disabled || playing || (!checked && (decoded!==frame || unavailable || selected.length >= maxReferenceStills))}
        onChange={() => onSelected(checked ? selected.filter(value => value !== frame) : [...selected,frame].sort((a,b)=>a-b))}/>
        Share still at {time(frame,fps)}</label>
      <span aria-live="polite">{selected.length} selected</span>
      {selected.length > 0 && <button type="button" disabled={disabled} onClick={() => onSelected([])}>Clear</button>}
      <small>{selected.length===maxReferenceStills && 'Remove a still to choose another. '}
        Review before sending. Shared stills can show faces and words.</small>
    </div>}
    <details className="sb-measurements" open={!inline}>
      <summary>Shot details and cut timing</summary>
      <Evidence board={storyboard} shot={shot}/>
      {!lockCuts && <CutControls key={shot.fromFrame} storyboard={storyboard} index={index} frame={frame} disabled={disabled || playing} onChange={onChange}/>}
    </details>
  </section>;
}

export function Storyboard(props:Props):React.ReactElement {
  if (!props.storyboard.shots.length) return <p role="status">No shots to review.</p>;
  return <Review key={props.src} {...props}/>;
}
