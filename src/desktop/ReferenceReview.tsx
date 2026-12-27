import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import type {DesktopMedia} from '../../shared/desktopLibrary.ts';
import {clipSpans, clipsTotal} from '../../shared/timing.ts';
import {referenceTimeline} from '../../shared/visualRhythm.ts';
import type {EditDoc, MediaInfo} from '../../shared/types.ts';
import {CutPlayer} from '../components/CutPlayer.tsx';
import {libraryUrl} from './libraryUrl.ts';

type Segment = {from:number; len:number; label:string; kind?:string};

function Lane({name,items,total,jump,frame,fps}:{
  name:string; items:Segment[]; total:number; jump:(frame:number) => void; frame:number; fps:number;
}):React.ReactElement {
  const stride = Math.max(1, Math.ceil(items.length / 160));
  return <div className="match-lane">
    <span>{name}</span><div>
      {items.map(({from,len,label,kind},i) => {
        if (i % stride) return null;
        const width = stride === 1 ? len : (items[i+stride]?.from ?? total) - from;
        const title = label + ' · ' + (from / fps).toFixed(2) + ' s';
        return <button key={i} type="button" title={title} aria-label={title} data-kind={kind}
          style={{left:100 * from/total + '%',width:100 * width/total + '%'}}
          onClick={() => jump(Math.min(total-1,Math.round(from)))}/>;
      })}
      <i style={{left:100 * frame/total + '%'}}/>
    </div>
  </div>;
}

export function VisualLane({edit,frame,jump}:{edit:EditDoc;frame:number;jump:(frame:number)=>void}):React.ReactElement {
  const items = useMemo(() => clipSpans(edit).flatMap(({clip,from,len}) => clip.visuals?.flatMap(item =>
    item.from >= len ? [] : [{from:from + item.from,len:Math.min(item.frames,len - item.from),
      label:{screen:'Screen',broll:'B-roll',punch:'Punch-in'}[item.kind],kind:item.kind}]) ?? []), [edit]);
  return <Lane name="Visuals" items={items} frame={frame} total={clipsTotal(edit)} jump={jump} fps={edit.fps}/>;
}

type Props = {
  project:string; edit:EditDoc; media:MediaInfo[]; reference?:DesktopMedia; lengths:number[]; referenceFps?:number;
  player:React.RefObject<PlayerRef|null>; start?:number;
};

export function ReferenceReview({project,edit,media,reference,lengths,referenceFps,player,start=0}:Props):React.ReactElement {
  const example = useRef<HTMLVideoElement>(null);
  const [frame,setFrame] = useState(start);
  const [playing,setPlaying] = useState(false);
  const [unavailable,setUnavailable] = useState(false);
  const total = clipsTotal(edit);
  const spans = useMemo(() => clipSpans(edit).map(({from,len,index}) => ({from,len,label:'Shot ' + (index+1)})),[edit]);
  const {cycle, beats} = useMemo(() => {
    const follow = edit.clips[0]?.visuals?.some(item => item.auto);
    const timing = referenceTimeline(edit, lengths, follow ? referenceFps : undefined);
    return {cycle:timing.cycle, beats:timing.beats.map(({from,len,index}) =>
      ({from,len,label:'Reference shot ' + (index+1)}))};
  },[edit,lengths,referenceFps]);
  useEffect(() => {
    const current = player.current;
    if (!current) return;
    const update = () => setFrame(current.getCurrentFrame());
    const status = () => setPlaying(current.isPlaying());
    current.addEventListener('frameupdate', update);
    current.addEventListener('play', status);
    current.addEventListener('pause', status);
    current.addEventListener('ended', status);
    return () => {
      current.removeEventListener('frameupdate',update);
      current.removeEventListener('play',status);
      current.removeEventListener('pause',status);
      current.removeEventListener('ended',status);
    };
  },[player,edit]);
  function align():void {
    const video = example.current;
    if (!video || !cycle || !Number.isFinite(video.duration)) return;
    const target = video.duration * (frame % cycle) / cycle;
    // Let the decoder advance normally while playing. Only seek on scrub,
    // on excessive drift or when the duration ratio is outside normal rates.
    const rate = video.duration * edit.fps / cycle;
    const run = playing && rate >= .25 && rate <= 4;
    if (!run && !video.paused) video.pause();
    if (run && video.playbackRate !== rate) video.playbackRate = rate;
    if (Math.abs(video.currentTime - target) > (run ? .08 : .012)) video.currentTime = target;
    if (run && video.paused && !video.ended) void video.play().catch(() => {});
  }
  useEffect(align,[frame,cycle,reference,playing,edit.fps]);
  function jump(to:number):void {
    player.current?.pause();
    player.current?.seekTo(to);
    setFrame(to);
  }
  return <div className="match-review">
    <div className="match-players">
      {reference && <figure><figcaption>Reference · muted</figcaption>
        {unavailable ? <p>Reference playback unavailable</p> :
          <video muted playsInline loop={cycle < total} src={libraryUrl(reference)} ref={example} onLoadedMetadata={align} onError={() => setUnavailable(true)}/>}
      </figure>}
      <figure><figcaption>Your edit · {(total / edit.fps).toFixed(2)} s</figcaption>
        <div className="match-player"><CutPlayer project={project} player={player} edit={edit} media={media} start={start}
          spaceKeyToPlayOrPause={false}/></div>
      </figure>
    </div>
    <div className="match-tracks">
      <Lane name="Reference" items={beats} frame={frame} total={total} jump={jump} fps={edit.fps}/>
      <Lane name="Your edit" items={spans} frame={frame} total={total} jump={jump} fps={edit.fps}/>
      <VisualLane edit={edit} frame={frame} jump={jump}/>
      <label><time>{(frame/edit.fps).toFixed(2)} s</time><input type="range" aria-label="Compare at time"
        min={0} max={total - 1} value={frame} onChange={event => jump(Number(event.target.value))}/></label>
    </div>
    <small>{cycle < total ? 'The reference rhythm repeats while your take plays once.' :
      'Both tracks are aligned by percentage of runtime.'}</small>
  </div>;
}
