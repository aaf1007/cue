import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import {referenceBeats} from '../shared/visualRhythm.ts';
import {clearStart, type MomentCosts} from './montageMoments.ts';

type Take = Pick<DesktopMedia,'src'|'duration'|'missing'|'unverified'|'protected'>;
type Input = {
  fps:number;
  media:readonly Take[];
  preserveOrder?:boolean;
  moments?:MomentCosts;
  reference:{fps:number; shots:readonly {frames:number}[]};
};
type Beat = {index:number; len:number};
type Piece = Beat & {source:number};
type Order = 'timeline'|'largest';

export type ShotWindow = {index:number; frames:number; src:string; in:number; out:number};
export class ShotRhythmError extends Error {}

// Cycle in selection order. When no recording spans the whole beat, start
// with the longest available piece and finish on another recording.
function chooseSource(remaining:number[], next:number, need:number, order:Order):number {
  let longest = next;
  let fit:number|undefined;
  for (let offset=0; offset<remaining.length; offset++) {
    const i = (next + offset) % remaining.length;
    if (remaining[i] > remaining[longest]) longest = i;
    if (remaining[i] < need) continue;
    if (order === 'timeline' || remaining[i] === need) return i;
    if (fit === undefined || remaining[i] < remaining[fit]) fit = i;
  }
  return fit ?? longest;
}

function allocate(beats:Beat[], capacities:number[], order:Order) {
  const remaining = [...capacities];
  const pieces:Piece[] = [];
  let next = 0;
  for (const {index,len} of beats) {
    let need = len;
    while (need > 0) {
      const source = chooseSource(remaining,next,need,order);
      const frames = Math.min(need,remaining[source]);
      pieces.push({index,source,len:frames});
      remaining[source] -= frames;
      need -= frames;
      next = (source+1)%remaining.length;
    }
  }
  return {pieces,remaining};
}

// Try a full rotation before splitting a beat or repeating a take. Pair the
// busiest slots in the rotation with the longest recordings when needed.
function rotation(beats:Beat[], capacities:number[]) {
  const sources = capacities.map((_,i) => i);
  const loads = capacities.map((_,i) => ({slot:i,frames:0}));
  beats.forEach(({len},i) => {loads[i % loads.length].frames += len;});
  if (loads.some(({slot,frames}) => frames > capacities[slot])) {
    const longest = sources.toSorted((a,b) => capacities[b]-capacities[a]);
    for (const [i,{slot,frames}] of loads.sort((a,b) => b.frames-a.frames).entries()) {
      if (frames > capacities[longest[i]]) return;
      sources[slot] = longest[i];
    }
  }
  const remaining = [...capacities];
  const pieces = beats.map(({index,len},i) => {
    const source = sources[i % sources.length];
    remaining[source] -= len;
    return {source,index,len};
  });
  return {pieces,remaining};
}

// Pack backwards to find the earliest beat each suffix of recordings can
// cover without splits. Both passes visit each beat and recording once.
function wholeBeatLimits(beats:Beat[], capacities:number[], total:number) {
  const limits = new Array<number>(capacities.length);
  let beat = beats.length;
  for (let i=capacities.length-1; i>=0; i--) {
    limits[i] = total;
    let left = capacities[i];
    while (beat && beats[beat-1].len <= left) {
      const frames = beats[--beat].len;
      left -= frames;
      total -= frames;
    }
  }
  return beat ? undefined : limits;
}

// For a chronological story, place each change of recording on the closest
// feasible beat. Reserve enough capacity for the rest of the story. If no
// boundary fits the recording, split only the beat that crosses its end.
function orderedPass(beats:Beat[], capacities:number[], total:number, available:number, goal:'balanced'|'coverage'|'proportional') {
  const remaining = [...capacities];
  const pieces:Piece[] = [];
  const limits = goal !== 'proportional' ? wholeBeatLimits(beats,capacities,total) : undefined;
  let sourceEnd = 0, used = 0, beat = 0, offset = 0, takes = 0;
  for (const [source,capacity] of capacities.entries()) {
    if (used === total) break;
    sourceEnd += capacity;
    const minimum = Math.max(used, limits?.[source] ?? total - (available - sourceEnd));
    const maximum = Math.min(total, used + capacity);
    // A long recording is often a single activity with more lead-in. Divide
    // the remaining screen time among the remaining activities, letting
    // short recordings hand unused time to the ones that follow.
    const target = goal === 'balanced' ? used+(total-used)/(capacities.length-source) : total*sourceEnd/available;
    let end = used + beats[beat].len - offset;
    if (end > maximum) {
      // Skip a short take if the next can still hold the complete beat.
      if (minimum === used) continue;
      end = maximum;
    } else {
      let next = beat + 1;
      while (next < beats.length) {
        const later = end + beats[next].len;
        if (later > maximum) break;
        if (end >= minimum) {
          // Leave a beat for each remaining take. Prefer the boundary
          // that lets the next take play, then the closer timing.
          let stop = Math.abs(target-end) <= Math.abs(target-later);
          if (goal !== 'proportional' && source+1 < capacities.length) {
            if (beats.length-next <= capacities.length-source-1) break;
            const fits = beats[next].len <= capacities[source+1];
            const fitsLater = beats[next+1].len <= capacities[source+1];
            if (fits !== fitsLater) stop = fits;
          }
          if (stop) break;
        }
        end = later;
        next++;
      }
      if (end < minimum) end = maximum;
    }
    takes++;
    while (used < end) {
      const current = beats[beat];
      const len = Math.min(end - used, current.len - offset);
      pieces.push({source,index:current.index,len});
      remaining[source] -= len;
      used += len;
      offset += len;
      if (offset === current.len) { beat++; offset = 0; }
    }
  }
  return {pieces,remaining,takes};
}

function inOrder(beats:Beat[], capacities:number[], total:number, available:number) {
  let best = orderedPass(beats,capacities,total,available,'balanced');
  // Prefer fewer extra cuts, then more distinct recordings. Keep the most
  // balanced arrangement when these are tied.
  for (const goal of ['coverage','proportional'] as const) {
    if (best.pieces.length === beats.length && best.takes === Math.min(beats.length,capacities.length)) break;
    const candidate = orderedPass(beats,capacities,total,available,goal);
    if (candidate.pieces.length < best.pieces.length ||
        (candidate.pieces.length === best.pieces.length && candidate.takes > best.takes)) best = candidate;
  }
  return best;
}

export function shotRhythm({fps,media,reference,preserveOrder,moments}:Input) {
  const lengths = reference.shots.map(shot => shot.frames);
  if (![fps,reference.fps].every(rate => Number.isFinite(rate) && rate > 0) ||
      !lengths.length || lengths.some(frames => !Number.isSafeInteger(frames) || frames < 1)) {
    throw new ShotRhythmError('Check the reference timing.');
  }
  if (!media.length || new Set(media.map(item => item.src)).size !== media.length) {
    throw new ShotRhythmError('Select distinct recordings.');
  }
  const capacities = media.map(({src,duration,protected:hidden,missing,unverified}) => {
    const capacity = Math.floor(duration * fps + 1e-7);
    if (!src || hidden || missing || unverified || !Number.isSafeInteger(capacity) || capacity < 1) {
      throw new ShotRhythmError('Choose available, unprotected footage at least one frame long.');
    }
    return capacity;
  });
  const available = capacities.reduce((sum,frames) => sum + frames,0);
  const measured = lengths.reduce((sum,frames) => sum + frames,0);
  const requested = Math.max(1,Math.round(measured * fps / reference.fps));
  if (![available,measured,requested].every(Number.isSafeInteger)) throw new ShotRhythmError('Check the reference timing.');
  const total = Math.min(requested,available);
  const beats = referenceBeats(lengths,total);
  let plan = preserveOrder ? inOrder(beats,capacities,total,available) :
    rotation(beats,capacities) ?? allocate(beats,capacities,'timeline');
  if (!preserveOrder && plan.pieces.length > beats.length) {
    // Reserve long takes for long beats only when it avoids extra cuts.
    const alternative = allocate([...beats].sort((a,b) => b.len-a.len),capacities,'largest');
    if (alternative.pieces.length < plan.pieces.length) {
      alternative.pieces.sort((a,b) => a.index-b.index);
      plan = alternative;
    }
  }
  // Distribute spare footage around the chosen windows. Successive shots
  // from one recording skip ahead instead of replaying its start.
  const offsets = media.map(() => ({count:0,ordinal:0,used:0}));
  for (const {source} of plan.pieces) offsets[source].count++;
  const windows = plan.pieces.map(({source,index,len},i):ShotWindow => {
    const {src,duration} = media[source];
    const at = offsets[source];
    const start = clearStart(moments?.get(src),{from:at.used,length:len,slack:plan.remaining[source],
      count:at.count,ordinal:++at.ordinal,fps,closing:!!preserveOrder && i===plan.pieces.length-1});
    at.used += len;
    return {index,frames:len,src,in:start/fps,out:Math.min(duration,(start+len)/fps)};
  });
  return {windows,total,requested,used:offsets.filter(take => take.count).length,
    merged:lengths.length-beats.length,splits:windows.length-beats.length};
}
