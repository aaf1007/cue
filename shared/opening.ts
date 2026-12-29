import {clipFrames, type Clip, type EditDoc} from './types.ts';
import {MAX_VISUALS_PER_CLIP, placeVisual, type Visual} from './visuals.ts';

export type Opening = {edit:EditDoc; sourceShot?:number; frames:number};

// A second opening changes the picture only. Both players and the exporter
// keep the original camera audio, captions, duration and times of later cuts.
export function alternateOpening(edit:EditDoc, teaserShot?:number):Opening | undefined {
  const [first,...rest] = edit.clips;
  if (!first || first.blur?.length || (first.visuals?.length ?? 0) >= MAX_VISUALS_PER_CLIP) return;
  const {fps} = edit;
  const max = Math.min(clipFrames(first,fps),Math.round(1.5*fps),first.visuals?.[0]?.from ?? Infinity);
  const min = Math.max(1,Math.round(fps/4));
  if (max < min) return;
  // Reusing raw frames from a cropped or covered recording could reveal
  // something intentionally left out of the later composition.
  const concealed = new Set(edit.clips.filter(clip=>clip.blur?.length || clip.zoom || clip.backdrop).map(clip=>clip.src));
  const eligible = (clip:Clip) => !concealed.has(clip.src) && !clip.visuals?.length &&
    (clip.out-clip.in)*fps >= min && (first.src!==clip.src || Math.abs(first.in-clip.in)*fps >= max);
  const requested = teaserShot && teaserShot > 1 ? edit.clips[teaserShot-1] : undefined;
  const source = requested && eligible(requested) ? requested :
    rest.findLast(clip=>clip.src!==first.src && eligible(clip)) ?? rest.findLast(eligible);
  const frames = source ? Math.min(max,Math.floor((source.out-source.in)*fps)) : max;
  const insert:Visual = source ? {kind:'broll',src:source.src,in:source.in,from:0,frames} : {kind:'punch',from:0,frames};
  return {edit:{...edit,clips:[placeVisual(first,insert),...rest]},frames,
    sourceShot:source ? edit.clips.indexOf(source)+1 : undefined};
}
