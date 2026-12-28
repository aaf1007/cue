import React, {useEffect,useRef} from 'react';
import type {Storyboard} from '../../shared/storyboard.ts';

// The analysis grid rounds timestamps to the closest frame. Show the last
// source image in the same interval, including the held image at EOF.
export const referenceTime = (frame:number,fps:number,duration:number):number =>
  Math.max(0,Math.min(duration,(frame+.5)/fps)-.0001);

type Props = {src:string; board:Storyboard; index:number; onSelect:(frame:number)=>void};

export function ReferenceStrip({src,board,index,onSelect}:Props):React.ReactElement {
  const strip = useRef<HTMLDivElement>(null);
  const {shots,fps} = board;
  // One local decoder services the visible strip, independently of the
  // playhead. No thumbnail bytes go to disk or into a model request.
  useEffect(()=>{
    const root = strip.current!;
    const video = document.createElement('video');
    video.muted=true;
    const queue = new Set<HTMLCanvasElement>();
    let drawing:HTMLCanvasElement|undefined;
    function next():void {
      if (drawing || !video.videoWidth || !Number.isFinite(video.duration)) return;
      drawing=queue.values().next().value;
      if (!drawing) return;
      queue.delete(drawing);
      video.currentTime=referenceTime(Number(drawing.dataset.frame),fps,video.duration);
    }
    video.onloadedmetadata=next;
    video.onseeked=()=>{
      if (!drawing || video.readyState<2) return;
      if (drawing.isConnected) {
        const ratio = Math.min(192/video.videoWidth,108/video.videoHeight);
        drawing.width=Math.max(1,Math.round(ratio*video.videoWidth));
        drawing.height=Math.max(1,Math.round(ratio*video.videoHeight));
        drawing.getContext('2d')?.drawImage(video,0,0,drawing.width,drawing.height);
        drawing.dataset.ready='true';
      }
      drawing=undefined;
      next();
    };
    const observer = new IntersectionObserver(entries=>{
      for (const entry of entries) {
        const canvas = entry.target as HTMLCanvasElement;
        if (!entry.isIntersecting) {
          queue.delete(canvas);
          // Bound memory even when scrolling through a long reference.
          if (canvas.dataset.ready) {
            canvas.width=0;
            delete canvas.dataset.ready;
          }
        } else if (!canvas.dataset.ready && canvas!==drawing) queue.add(canvas);
      }
      next();
    },{root,rootMargin:'0px 240px'});
    for (const canvas of root.querySelectorAll('canvas')) observer.observe(canvas);
    video.src=src;
    return ()=>{
      observer.disconnect();
      video.onloadedmetadata=video.onseeked=null;
      video.removeAttribute('src');
      video.load();
    };
  },[src,shots,fps]);

  useEffect(()=>{
    const root = strip.current!;
    const active = root.children[index] as HTMLElement;
    if (active.offsetLeft<root.scrollLeft) root.scrollLeft=active.offsetLeft;
    if (active.offsetLeft+active.offsetWidth>root.scrollLeft+root.clientWidth) {
      root.scrollLeft=active.offsetLeft+active.offsetWidth-root.clientWidth;
    }
  },[index]);
  return <div ref={strip} className="sb-strip" role="group" tabIndex={-1} aria-label="Reference shots" onKeyDown={event=>{
    const next = {ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:shots.length-1}[event.key];
    if (next===undefined || !shots[next]) return;
    event.preventDefault();
    onSelect(shots[next].sampleFrame);
    (strip.current?.children[next] as HTMLElement).focus({preventScroll:true});
  }}>
    {shots.map(({sampleFrame,fromFrame},i)=><button type="button" key={sampleFrame}
      tabIndex={i===index?0:-1} aria-pressed={i===index} aria-label={'Reference shot '+(i+1)}
      title={'View shot '+(i+1)+' at '+(fromFrame/fps).toFixed(2)+' s'} onClick={event=>{
        // Mouse clicks release the button for editor shortcuts. Give the
        // strip arrow navigation while leaving keyboard focus on Tab stops.
        if (event.detail) strip.current?.focus({preventScroll:true});
        onSelect(sampleFrame);
      }}>
      <canvas data-frame={sampleFrame} width={0} height={0} aria-hidden="true"/>
      <b>{i+1}</b><time>{(fromFrame/fps).toFixed(2)} s</time>
    </button>)}
  </div>;
}
