import {clipFrames,clipSpeed,clipsTotal,type Clip,type EditDoc} from '../../shared/types.ts';
import {placeVisual,validVisuals,type Visual} from '../../shared/visuals.ts';
import {timingCut} from './timingRange.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';

function plain(clip:Clip) {
  return !clip.zoom && !clip.backdrop && !clip.effects && !clip.transition && !clip.blur?.length && !clip.visuals?.length;
}

// The editor has two fixed picture-only actions. Neither takes instructions
// from a reviewer's text, and neither can search beyond the opening.
export function openingInsert(edit:EditDoc,end:number):Visual|undefined {
  const {fps,clips:[first,second]}=edit;
  if (!Number.isSafeInteger(end) || !first || !plain(first) || edit.scenes?.length ||
      end>10*fps || end>clipsTotal(edit)) return;
  const min=Math.ceil(fps/4);
  const start=clipFrames(first,fps);
  // Leave at least a quarter second of the original first picture.
  const available=Math.min(start,end)-min;
  if (available<min) return;
  if (end<=start) return {kind:'punch',from:0,frames:Math.min(available,fps)};
  if (!second || !plain(second) || clipSpeed(second)!==1 || second.fit==='fit') return;
  const frames=Math.min(available,end-start,Math.floor(fps*.6),Math.floor((second.out-second.in)*fps));
  if (frames<min || first.src===second.src && Math.abs(first.in-second.in)*fps<frames) return;
  const insert:Visual={kind:'broll',from:0,src:second.src,in:second.in,frames};
  return validVisuals([insert]) ? insert : undefined;
}

export function openingPreview(snapshot:EditorSnapshot,end:number) {
  const cut=timingCut(snapshot);
  if (cut.problem) throw new Error(cut.problem);
  if (cut.shots.some(shot=>shot.from<end && shot.protected)) throw new Error('This opening includes protected footage.');
  const {edit}=snapshot;
  const insert=openingInsert(edit,end);
  if (!insert) throw new Error('This cut has no safe space for an opening preview.');
  const [first,...rest]=edit.clips;
  const after={...edit,clips:[placeVisual(first,insert),...rest]};
  const time=(insert.frames/edit.fps).toFixed(2)+'s';
  const change=insert.kind==='punch' ? 'Start 12% closer for '+time+'.' : 'Show shot 2 for '+time+' before returning to shot 1.';
  return {after,changes:[change,'Keep the original sound, captions and timing.']};
}
