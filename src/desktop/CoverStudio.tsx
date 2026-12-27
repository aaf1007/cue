import React, {useEffect, useRef, useState} from 'react';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {clipsTotal} from '../../shared/timing.ts';
import type {EditDoc} from '../../shared/types.ts';
import {download, fetchFrame} from '../components/FrameExport.tsx';
import {desktopApi} from './api.ts';
import {libraryUrl} from './libraryUrl.ts';

const designs = ['Headline','Editorial','Highlight','Minimal'] as const;
type Design = typeof designs[number];
type Candidate = {frame:number;face:boolean;image:ImageBitmap};
type Props = {video:DesktopVideo; edit:EditDoc; rows:DesktopMedia[]; start:number; base:string};

function paint(canvas:HTMLCanvasElement, image:ImageBitmap, title:string, design:Design, color:string, height:number):void {
  canvas.width = 1080;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const scale = Math.max(1080 / image.width, height / image.height);
  context.drawImage(image,(1080-image.width*scale)/2,(height-image.height*scale)/2,image.width*scale,image.height*scale);
  if (!title.trim()) return;
  const headline = design === 'Headline';
  const centered = headline || design === 'Minimal';
  const top = design === 'Editorial';
  const size = headline ? 115 : design === 'Minimal' ? 68 : 98;
  const ink = context.createLinearGradient(0,top ? height*.6 : height*.42,0,top ? 0 : height);
  ink.addColorStop(0,'#0000');
  ink.addColorStop(1,'#000c');
  context.fillStyle = ink;
  context.fillRect(0,0,1080,height);
  context.font = top ? 'italic 104px Georgia' : '900 ' + size + 'px Helvetica Neue, Arial, sans-serif';
  context.textAlign = centered ? 'center' : 'left';
  const lines:string[] = [];
  let current = '';
  for (const word of (headline ? title.toUpperCase() : title).trim().split(/\s+/)) {
    if (current && context.measureText(current + ' ' + word).width > 895 && lines.length < 3) {
      lines.push(current);
      current = '';
    }
    current += (current ? ' ' : '') + word;
  }
  lines.push(current);
  const step = size * (design === 'Highlight' ? 1.23 : 1.08);
  const origin = top ? height*.26 : height*.77 - (lines.length - 1) * step;
  for (const [index,text] of lines.entries()) {
    const y = origin + index * step;
    const highlight = design === 'Highlight';
    if (highlight) {
      context.fillStyle = color;
      context.fillRect(65,y-size*.92,Math.min(895,context.measureText(text).width)+48,size*1.13);
    }
    context.fillStyle = highlight ? '#12151c' : color;
    if (!highlight) {context.shadowColor = '#0009'; context.shadowBlur = 16; context.shadowOffsetY = 4;}
    context.fillText(text,centered ? 540 : 89,y,895);
  }
}

function Cover({item,title,design,color,feed=false}:{item:Candidate;title:string;design:Design;color:string;feed?:boolean}):React.ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {paint(canvas.current!,item.image,title,design,color,feed ? 1350 : 1920);},[item,title,design,color,feed]);
  return <canvas ref={canvas} aria-label={design + ' cover'}/>;
}

export function CoverStudio({video, edit, rows, start, base}:Props):React.ReactElement {
  const [frames,setFrames] = useState<Candidate[]>([]);
  const [frame,setFrame] = useState<number>();
  const [design,setDesign] = useState<Design>('Headline');
  const [title,setTitle] = useState(video.title.slice(0,64));
  const [color,setColor] = useState('#fff4b3');
  const [mode,setMode] = useState('Portrait');
  const [issue,setIssue] = useState('');
  const [progress,setProgress] = useState('Finding cover frames on this Mac…');
  const controller = useRef<AbortController|null>(null);
  const resources = useRef(new Set<ImageBitmap>());
  useEffect(() => {
    for (const image of resources.current) {
      if (frames.some(frame => frame.image === image)) continue;
      image.close();
      resources.current.delete(image);
    }
  },[frames]);
  const selected = frames.find(item => item.frame === frame) ?? frames[0];
  const total = clipsTotal(edit);
  const [manual,setManual] = useState(Math.min(start,total-1));
  const neighbors = rows.filter(item => item.thumb && !item.protected && !item.missing && !item.unverified).slice(0,5);
  async function read(at:number,signal:AbortSignal):Promise<ImageBitmap> {
    const blob = await fetchFrame(video.id,{frame:at,base,withoutText:true},signal);
    const image = await createImageBitmap(blob);
    if (signal.aborted) image.close();
    signal.throwIfAborted();
    return image;
  }
  useEffect(() => {
    const task = new AbortController();
    controller.current = task;
    const {signal} = task;
    const saved = resources.current;
    async function load():Promise<void> {
      try {
        const shots = await desktopApi.coverFrames(video.id,base,signal);
        for (const [i,shot] of shots.entries()) {
          signal.throwIfAborted();
          setProgress('Rendering frame ' + (i+1) + ' of ' + shots.length + '…');
          try {
            const image = await read(shot.frame,signal);
            saved.add(image);
            setFrames(ready => [...ready,{...shot,image}]);
          } catch (error) {
            signal.throwIfAborted();
            setIssue(error instanceof Error ? error.message : 'Unable to read a cover frame.');
          }
        }
      } catch (error) {
        if (!signal.aborted) setIssue(error instanceof Error ? error.message : 'Unable to read these frames.');
      } finally {if (!signal.aborted) setProgress('');}
    }
    void load();
    return () => {
      task.abort();
      saved.forEach(image => image.close());
      saved.clear();
    };
  },[base,video.id]);

  async function render(height?:number):Promise<void> {
    const signal = controller.current!.signal;
    const at = height ? selected.frame : manual;
    setIssue('');
    setProgress(height ? 'Checking and rendering the saved cut…' : 'Rendering selected frame…');
    try {
      const image = await read(at,signal);
      if (!height) {
        resources.current.add(image);
        setFrame(at);
        setFrames(previous => {
          const earlier = previous.filter(item => item.frame !== at);
          return [...earlier.slice(0,4),{frame:at,image,face:false}];
        });
        return;
      }
      const canvas = document.createElement('canvas');
      paint(canvas,image,title,design,color,height);
      image.close();
      const png = await new Promise<Blob|null>(resolve => canvas.toBlob(resolve,'image/png'));
      signal.throwIfAborted();
      if (!png) throw new Error('Couldn’t draw the cover.');
      download(png,video.id + (height === 1920 ? '-portrait.png' : '-feed.png'));
    } catch (error) {
      if (!signal.aborted) setIssue(error instanceof Error ? error.message : 'Unable to render this cover.');
    } finally {if (!signal.aborted) setProgress('');}
  }

  const cover = selected && <Cover item={selected} {...{title,design,color}} feed={mode === 'Feed'}/>;
  return <div className="studio-grid">
    <div className="cover-preview">
      <div className="studio-actions">{['Portrait','Feed','Grid'].map(name =>
        <button className="cue-pill" key={name} aria-pressed={mode === name} onClick={() => setMode(name)}>{name}</button>)}</div>
      {mode === 'Grid' ? <div className="cover-grid">{cover}{Array.from({length:5},(_,i) => neighbors[i] ?
        <img key={i} src={libraryUrl(neighbors[i],neighbors[i].thumb!)} alt=""/> : <span key={i}/>)}</div> : cover}
      <small>{mode === 'Grid' ? 'Profile preview with project thumbnails' : mode === 'Feed' ? '1080 × 1350' : '1080 × 1920'}</small>
    </div>
    <section className="studio-panel">
      <h3>Cover studio</h3>
      <p>One frame per quarter, favoring clear faces. Covers hide timeline text. Your video stays unchanged.</p>
      {progress && <p role="status">{progress}</p>}
      {issue && <p className="studio-error" role="alert">{issue}</p>}
      <div className="cover-choices">{frames.map(item =>
        <button key={item.frame} aria-pressed={item === selected} onClick={() => setFrame(item.frame)}>
          <Cover item={item} design={design} title="" color={color}/>
          {(item.frame/edit.fps).toFixed(1)} s{item.face && ' · Face'}
        </button>)}</div>
      <div className="studio-actions"><input type="range" aria-label="Custom cover time" min={0} max={total-1} value={manual}
        onChange={e => setManual(Number(e.target.value))}/>
        <button className="cue-pill" disabled={!!progress} onClick={() => void render()}>Use {(manual/edit.fps).toFixed(2)} s</button>
      </div>
      {selected && <>
        <label>Headline<input type="text" aria-label="Cover headline" maxLength={64} value={title} onChange={e => setTitle(e.target.value)}/></label>
        <label>Accent<input type="color" value={color} onChange={e => setColor(e.target.value)}/></label>
        <div className="cover-choices">{designs.map(name => <button key={name} aria-pressed={design === name} onClick={() => setDesign(name)}>
          <Cover item={selected} design={name} title={title} color={color}/>{name}
        </button>)}</div>
        <div className="studio-actions">
          <button className="cue-pill cue-primary" disabled={!!progress} onClick={() => void render(1920)}>Save portrait PNG</button>
          <button className="cue-pill" disabled={!!progress} onClick={() => void render(1350)}>Save feed PNG</button>
        </div>
      </>}
    </section>
  </div>;
}
