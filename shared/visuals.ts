import type {Clip, EditDoc} from './types.ts';

export const MAX_VISUALS_PER_CLIP = 500;

// Output frames relative to the host clip. Inserts always play silently at 1×.
export type Visual = {from:number; frames:number; auto?:true} & (
  {kind:'punch'} | {kind:'screen'|'broll'; src:string; in:number}
);

export function punchScale(clip:Clip,frame:number):number {
  return clip.visuals?.some(item => item.kind === 'punch' && frame >= item.from && frame < item.from + item.frames) ? 1.12 : 1;
}

export function validVisuals(items: Visual[]): boolean {
  if (!Array.isArray(items) || items.length > MAX_VISUALS_PER_CLIP) return false;
  let end = 0;
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.from) || item.from < end ||
        !Number.isSafeInteger(item.frames) || item.frames < 1) return false;
    end = item.from + item.frames;
    if (!Number.isSafeInteger(end)) return false;
    if (item.auto !== undefined && item.auto !== true) return false;
    const keys = ['kind','from','frames','auto'];
    if (item.kind !== 'punch') {
      if (item.kind !== 'screen' && item.kind !== 'broll') return false;
      if (typeof item.src !== 'string' || !/^raw\/(?!\.{1,2}$)[^/\\\0]+$/i.test(item.src) ||
          !Number.isFinite(item.in) || item.in < 0) return false;
      keys.push('src','in');
    }
    if (Object.keys(item).some(key => !keys.includes(key))) return false;
  }
  return true;
}

export function recordingSources(edit?: Pick<EditDoc, 'clips'> | null): Set<string> {
  const result = new Set<string>();
  for (const clip of edit?.clips ?? []) {
    result.add(clip.src);
    for (const item of clip.visuals ?? []) if (item.kind !== 'punch') result.add(item.src);
  }
  return result;
}

export function sliceVisuals(clip: Clip, start:number, end:number, fps:number): Clip {
  if (!clip.visuals?.length) return clip;
  const visuals = clip.visuals.flatMap(item => {
    const first = Math.max(item.from, start);
    const frames = Math.min(end, item.from + item.frames) - first;
    if (frames <= 0) return [];
    const source = item.kind === 'punch' ? item : {...item, in:item.in + (first - item.from) / fps};
    return [{...source, from:first - start, frames}];
  });
  const {visuals:_, ...rest} = clip;
  return visuals.length ? {...rest, visuals} : rest;
}

export function placeVisual(clip:Clip, item:Visual): Clip {
  const visuals = [...clip.visuals ?? [], item].sort((a,b) => a.from - b.from);
  if (!validVisuals(visuals)) throw new Error('Choose an empty stretch of this shot for the insert.');
  return {...clip, visuals};
}
