import {clipAtFrame, clipsTotal} from '../shared/timing.ts';
import {clipSpeed,type EditDoc} from '../shared/types.ts';
import {macTool} from './macTool.ts';
import {projectPath} from './paths.ts';
import {CAPTION_LAYOUT} from './referenceCaption.ts';

// Take one candidate from each quarter so the options span the story.
// Vision ranks the unprotected camera frames, without identifying anyone.
export async function coverFrames(project:string,edit:EditDoc,hidden:(src:string)=>boolean,signal:AbortSignal) {
  const total = clipsTotal(edit);
  const groups = new Map<string,{frame:number;at:number}[]>();
  const scores = new Map<number,number>();
  const frames = Array.from({length:12},(_,i) => Math.floor((i + .5) * total / 12));
  for (const frame of frames) {
    const span = clipAtFrame(edit,frame);
    if (!span || hidden(span.clip.src) || span.clip.visuals?.some(v => v.kind === 'broll' &&
        v.from <= span.offset && v.from + v.frames > span.offset)) continue;
    const {clip,offset} = span;
    const samples = groups.get(clip.src) ?? [];
    samples.push({frame,at:clip.in + offset * clipSpeed(clip) / edit.fps});
    groups.set(clip.src,samples);
  }
  for (const [src, samples] of groups) {
    try {
      const data = await macTool(CAPTION_LAYOUT,[projectPath(project,src),'--faces',...samples.map(s => String(s.at))],
        {signal,timeout:6000});
      const values:number[] = JSON.parse(data);
      samples.forEach(({frame},i) => {if (values[i] > 0) scores.set(frame,values[i]);});
    } catch {signal.throwIfAborted();}
  }
  const winners = new Set<number>();
  for (let i = 0; i < frames.length; i += 3) {
    const trio = frames.slice(i,i+3);
    winners.add(trio.reduce((a,b) => (scores.get(b) ?? 0) > (scores.get(a) ?? 0) ? b : a,trio[1]));
  }
  return [...winners].sort((a,b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)).map(frame => ({frame,face:scores.has(frame)}));
}
