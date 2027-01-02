import {sceneSpans} from '../../shared/motionTimeline.ts';
import {clipSpans} from '../../shared/timing.ts';
import {timingLimit, type TimingInput, type TimingNote} from '../../shared/timingAnalysis.ts';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {recordingSources} from '../../shared/visuals.ts';
import {req} from '../api.ts';
import {editorPrivacy} from './editorPrivacy.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';

type Shot={from:number; len:number; protected:boolean};
type Cut={fps:number; shots:Shot[]; problem?:string};
export function timingCut({edit,media,savedRules}:EditorSnapshot):Cut {
  const {fps}=edit;
  const coverage=editorPrivacy(edit,media,savedRules);
  if (coverage.problem) return {fps,shots:[],problem:coverage.problem};
  const hidden=new Set(coverage.media.filter(row=>row.protected).map(row=>row.src));
  // Match the footage storyboard. Overlaid graphics do not add a cut.
  if (edit.clips.length) return {fps,shots:clipSpans(edit).map(({clip,from,len})=>({
    from,len,protected:[...recordingSources({clips:[clip]})].some(src=>hidden.has(src)),
  }))};
  const shots=sceneSpans(edit).sort((a,b)=>a.from-b.from);
  if (shots.some(({from},i)=>i>0 && from<shots[i-1].from+shots[i-1].len)) {
    return {fps,shots:[],problem:'This timeline has overlapping scenes. Choose a cut with one shot at a time.'};
  }
  return {fps,shots:shots.map(({from,len})=>({from,len,protected:false}))};
}

type Range = {input:TimingInput; problem?:never} | {input?:never;problem:string};
export function timingRange(cut:Cut,first:number,last:number):Range {
  if (cut.problem) return {problem:cut.problem};
  if (!cut.shots.length) return {problem:'Add a shot to the timeline first.'};
  if (!Number.isInteger(first) || !Number.isInteger(last) || first<1 || last<first || last>cut.shots.length) {
    return {problem:'Choose a start and end between shot 1 and shot '+cut.shots.length+'.'};
  }
  if (last-first+1>timingLimit) return {problem:'Check up to '+timingLimit+' shots at once.'};
  const selected=cut.shots.slice(first-1,last);
  if (selected.some(s=>s.protected)) return {problem:'This range includes protected footage. Choose other shots.'};
  return {input:{fps:cut.fps,frames:selected.map(s=>s.len)}};
}

// Create and spend a ticket only when the creator presses Run. A stale
// reply must never authorize a different set of shots or label another cut.
export async function runTimingCheck(skill:InstalledSkill,input:TimingInput,signal:AbortSignal,current:()=>boolean) {
  const {id,version,engine,enabled}=skill;
  if (!enabled || engine?.operation!=='analyze-timing') throw new Error('Choose an enabled timing analyzer.');
  const check=()=>{
    signal.throwIfAborted();
    if (!current()) throw new Error('The cut changed. Reopen the pacing check.');
  };
  check();
  const url='/api/desktop/skills/timing/';
  const request={id,version,engineDigest:engine.digest,input:{fps:input.fps,frames:[...input.frames]}};
  const review=await req<{token:string;input:TimingInput}>('POST',url+'review',request,{},{signal});
  check();
  if (!review.token || JSON.stringify(review.input)!==JSON.stringify(request.input)) {
    throw new Error('The shot lengths changed. Check the range again.');
  }
  const notes=await req<TimingNote[]>('POST',url+'run',{token:review.token,approve:true},{},{signal});
  check();
  if (!Array.isArray(notes)) throw new Error('Cue couldn’t read the timing results.');
  return notes;
}
