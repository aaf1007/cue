import {sceneSpans} from '../../shared/motionTimeline.ts';
import {clipSpans} from '../../shared/timing.ts';
import {recordingSources} from '../../shared/visuals.ts';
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
