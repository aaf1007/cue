import type {ClipEffects, Transition} from './types.ts';

// Absolute frames on the analysis grid. Regions start at the top left and
// poses describe centers, in fractions of the picture. Scale is relative to
// the first observation. Confidence is a heuristic in [0, 1].
export type Region = {x:number; y:number; width:number; height:number; confidence:number};
export type Pose = {frame:number; x:number; y:number; scale:number};
export type MotionTrack = {
  poses:Pose[];
  easing:'still'|'linear'|'ease-in'|'ease-out'|'ease-in-out'|'unknown';
  confidence:number;
};
export type SubjectRegion = Region & {track?:MotionTrack};
type ShotTiming = {
  fromFrame:number; frames:number; effects?:ClipEffects; transition?:Transition;
  brightness:number; chroma:number; warmth:number; motion:number;
};
type ShotDetails = {
  sampleFrame:number; confidence:number; palette:string[];
  subjects:SubjectRegion[]; typeRegions:Region[]; camera?:MotionTrack;
};
export type StoryboardShot = ShotTiming & ShotDetails;
export type Storyboard = {
  fps:number; shots:StoryboardShot[];
  audio:'silent'|'present'|'unavailable'; onsets:number[];
};
export type MeasuredReference = {
  fps:number; shots:(ShotTiming & Partial<ShotDetails>)[];
  audio?:Storyboard['audio']; onsets?:number[];
};

export function toStoryboard({fps,shots,audio,onsets}:MeasuredReference):Storyboard {
  return {fps,audio:audio ?? 'unavailable',onsets:onsets ?? [],shots:shots.map(shot => ({
    ...shot, sampleFrame:shot.sampleFrame ?? shot.fromFrame + Math.floor(shot.frames / 2),
    confidence:shot.confidence ?? 0, palette:shot.palette ?? [],
    subjects:shot.subjects ?? [], typeRegions:shot.typeRegions ?? [],
  }))};
}

export type BoundaryEdit =
  | {type:'split'; frame:number}
  | {type:'move'; fromFrame:number; frame:number}
  | {type:'merge'; fromFrame:number};

export class InvalidStoryboard extends Error {}

export function validateStarts(starts:readonly number[], end:number):void {
  if (!Array.isArray(starts) || starts[0] !== 0 || starts.length > end || !Number.isSafeInteger(end)) {
    throw new InvalidStoryboard('Shot timing must start at frame zero.');
  }
  for (let i = 0; i < starts.length; i++) {
    const frame = starts[i];
    if (!Number.isSafeInteger(frame) || frame >= end || (i > 0 && frame <= starts[i-1])) {
      throw new InvalidStoryboard('Keep at least one frame in each shot.');
    }
  }
}

// Send only boundaries back for remeasurement. Never reuse a stale palette,
// transition or pose after a cut shifts into another shot.
export function correctBoundaries({shots}:Storyboard, edit:BoundaryEdit):number[] {
  const starts = shots.map(shot => shot.fromFrame);
  const last = shots.at(-1);
  if (!last) throw new InvalidStoryboard('No shots to adjust.');
  const end = last.fromFrame + last.frames;
  if (edit.type === 'split') {
    starts.push(edit.frame);
    starts.sort((a,b) => a-b);
  } else {
    const index = starts.indexOf(edit.fromFrame);
    if (index <= 0) throw new InvalidStoryboard('Select a cut between two shots.');
    if (edit.type === 'move') starts[index] = edit.frame;
    else if (edit.type === 'merge') starts.splice(index,1);
    else throw new InvalidStoryboard('Unknown cut change.');
  }
  validateStarts(starts,end);
  return starts;
}

export const quickReferenceStills = 6;
export const stillsPerSheet = 9;
// A motion brief can name up to 128 shots. Preserve one view of each
// before spending the remaining budget on changes within a shot.
export const maxReferenceStills = 128;

export function storyboardStills({shots}:Storyboard, detail:'shots'|'motion'):number[] {
  if (shots.length > maxReferenceStills) {
    return Array.from({length:maxReferenceStills},(_,i) =>
      shots[Math.round(i*(shots.length-1)/(maxReferenceStills-1))].sampleFrame);
  }
  const selected = new Set(shots.map(shot=>shot.sampleFrame));
  if (detail==='shots') return [...selected];
  const gaps = shots.flatMap(({fromFrame,frames,sampleFrame})=>{
    const end = fromFrame+frames-1;
    return [[fromFrame,sampleFrame],[sampleFrame,end]];
  });
  const length = ([from,to]:number[]) => to-from;
  for (const gap of gaps.sort((a,b)=>length(b)-length(a))) {
    if (selected.size===maxReferenceStills) break;
    selected.add(selected.has(gap[0]) ? gap[1] : gap[0]);
  }
  // Repeatedly split the longest uncovered interval. This gives long
  // reveals more poses and never repeats a frame from a short flash.
  while (selected.size<maxReferenceStills && gaps.length) {
    const gap = gaps.reduce((a,b)=>length(a)>=length(b) ? a : b);
    if (length(gap)<2) break;
    const mid = Math.floor((gap[0]+gap[1])/2);
    selected.add(mid);
    gaps.push([mid,gap[1]]);
    gap[1] = mid;
  }
  return [...selected].sort((a,b)=>a-b);
}

// An empty explicit selection must never fall back to automatic sampling.
export function selectedSampleTimes({shots,fps}:Storyboard, frames:readonly number[]):number[] {
  if (!Array.isArray(frames) || frames.length > maxReferenceStills || new Set(frames).size !== frames.length ||
      [...frames].some(frame => !Number.isSafeInteger(frame) ||
        !shots.some(shot=>frame>=shot.fromFrame && frame<shot.fromFrame+shot.frames))) {
    throw new InvalidStoryboard('Select up to '+maxReferenceStills+' different frames from the current reference.');
  }
  return frames.map(frame => frame / fps);
}
