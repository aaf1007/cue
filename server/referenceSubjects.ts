import type {MotionTrack, Pose, Region, SubjectRegion} from '../shared/storyboard.ts';
import {curves, side} from './referenceMotion.ts';

type Patch = Region & {color:number[]; weight:number};
export type Composition = {palette:string[]; patches:Patch[]};
const pixels = side*side;
const rounded = (value:number) => Number(value.toFixed(3));

// Coarse connected color patches are useful landmarks in flattened motion
// graphics. They carry no semantic labels or identity across cuts.
export function composition(rgb:Buffer):Composition {
  const bins = new Uint16Array(pixels);
  const histogram = new Uint32Array(512*4);
  for (let i = 0; i < pixels; i++) {
    const r = rgb[3*i], g = rgb[3*i+1], b = rgb[3*i+2];
    const bin = (r>>5)*64 + (g>>5)*8 + (b>>5);
    bins[i] = bin+1;
    histogram[4*bin]++;
    histogram[4*bin+1] += r;
    histogram[4*bin+2] += g;
    histogram[4*bin+3] += b;
  }
  const color = (bin:number) => [1,2,3].map(channel => Math.round(histogram[4*bin+channel]/histogram[4*bin]));
  const frequent:number[] = [];
  for (let i = 0; i < 512; i++) if (histogram[4*i] >= 6) frequent.push(i);
  frequent.sort((a,b) => histogram[4*b]-histogram[4*a]);
  const palette = frequent.slice(0,5).map(bin => '#' + color(bin).map(v => v.toString(16).padStart(2,'0')).join(''));

  // A flat graphic often acquires a fringe of intermediate colors when
  // downsampled. Classify the fringe by coverage so motion across a pixel
  // boundary doesn't alternately shrink and enlarge the same mark.
  if (frequent.length >= 2 && histogram[4*frequent[0]] >= pixels*.75) {
    const background = color(frequent[0]), ink = color(frequent[1]);
    const contrast = Math.hypot(...ink.map((value,i) => value-background[i]));
    if (contrast > 80) {
      const fringe = new Uint8Array(513);
      for (let bin = 0; bin < 512; bin++) {
        if (!histogram[4*bin]) continue;
        const distance = Math.hypot(...color(bin).map((value,i) => value-ink[i]));
        if (distance < contrast*.5) fringe[bin+1] = 1;
      }
      for (let i = 0; i < pixels; i++) if (fringe[bins[i]]) bins[i] = frequent[1]+1;
    }
  }

  const patches:Patch[] = [];
  const pending = new Uint16Array(pixels);
  for (let start = 0; start < pixels; start++) {
    const bin = bins[start];
    if (!bin) continue;
    bins[start] = 0;
    pending[0] = start;
    let size = 1, left = side, top = side, right = 0, bottom = 0;
    for (let cursor = 0; cursor < size; cursor++) {
      const index = pending[cursor];
      const x = index%side, y = Math.floor(index/side);
      left = Math.min(x,left);
      top = Math.min(y,top);
      right = Math.max(x+1,right);
      bottom = Math.max(y+1,bottom);
      for (const next of [index-side,index+side,x ? index-1 : -1,x+1 < side ? index+1 : -1]) {
        if (bins[next] !== bin) continue;
        bins[next] = 0;
        pending[size++] = next;
      }
    }
    const w = right-left, h = bottom-top;
    if (size < 6 || w < 2 || h < 2 || w > side*.8 || h > side*.8) continue;
    const fill = size/(w*h);
    if (fill < .32) continue;
    const centered = Math.hypot(left+right-side, top+bottom-side)/side;
    const edge = left === 0 || top === 0 || right === side || bottom === side;
    const weight = (edge ? .35 : 1) * Math.sqrt(size) * fill / (.2+centered);
    patches.push({x:left/side,y:top/side,width:w/side,height:h/side,color:color(bin-1),
      weight,confidence:rounded((edge ? .45 : .85)*fill)});
  }
  patches.sort((a,b) => b.weight-a.weight);
  return {palette,patches:patches.slice(0,8)};
}

function easing(poses:Pose[]):MotionTrack['easing'] {
  const first = poses[0], last = poses.at(-1)!;
  const deltas = poses.map(p => [p.x-first.x,p.y-first.y,(p.scale-1)*.25]);
  if (deltas.every(delta => Math.hypot(...delta) < .035)) return 'still';
  const final = deltas.at(-1)!;
  const travel = Math.hypot(...final);
  if (poses.length < 4 || travel < .08) return 'unknown';
  let best:MotionTrack['easing'] = 'unknown';
  let error = .12;
  for (const {name,at} of curves) {
    let worst = 0;
    poses.forEach((pose,i) => {
      const t = (pose.frame-first.frame)/(last.frame-first.frame);
      const drift = deltas[i].map((value,j) => value-final[j]*at(t));
      worst = Math.max(worst, Math.hypot(...drift)/travel);
    });
    if (worst < error) {
      best = name;
      error = worst;
    }
  }
  return best;
}

function matchPatch(anchor:Patch, choices:Patch[]):Patch | undefined {
  let best:Patch | undefined;
  let smallest = 1;
  for (const patch of choices) {
    const tint = anchor.color.reduce((sum,c,i) => sum + Math.abs(c-patch.color[i]),0);
    const shape = Math.abs(Math.log((patch.width/patch.height)/(anchor.width/anchor.height)));
    const size = Math.abs(Math.log((patch.width*patch.height)/(anchor.width*anchor.height)));
    if (tint > 95 || shape > .55 || size > 1.5) continue;
    const score = tint/180 + Math.hypot(anchor.x-patch.x,anchor.y-patch.y) + shape*.4 + size*.15;
    if (score < smallest) {
      smallest = score;
      best = patch;
    }
  }
  return best;
}

export function trackedSubjects(images:Composition[], from:number, to:number):SubjectRegion[] {
  const middle = Math.floor((from+to)/2);
  const samples = [...new Set([0,.25,.5,.75,1].map(t => from+Math.round((to-from-1)*t)))];
  return images[middle].patches.slice(0,3).map(anchor => {
    const region:SubjectRegion = {x:rounded(anchor.x),y:rounded(anchor.y),
      width:rounded(anchor.width),height:rounded(anchor.height),confidence:anchor.confidence};
    const poses:Pose[] = [];
    let size = 0, confidence = anchor.confidence;
    for (const frame of samples) {
      const patch = frame === middle ? anchor : matchPatch(anchor,images[frame].patches);
      if (!patch) return region;
      const span = Math.sqrt(patch.width*patch.height);
      size ||= span;
      confidence = Math.min(confidence,patch.confidence);
      poses.push({frame,x:rounded(patch.x+patch.width/2),y:rounded(patch.y+patch.height/2),scale:rounded(span/size)});
    }
    if (poses.length > 1) region.track = {poses,easing:easing(poses),confidence};
    return region;
  });
}
