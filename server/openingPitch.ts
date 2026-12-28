import type {FootageCoverage} from '../shared/desktopAgent.ts';
import {alternateOpening} from '../shared/opening.ts';
import {clipFrames, type Clip, type EditDoc} from '../shared/types.ts';

type Pitch = {teaserShot?:number; localCue?:string; question:string};

// Vision often returns broad categories ahead of the subject of the shot.
const category = new Set(['structure','outdoor','indoor','land','liquid','sky','blue sky','water body','natural object','object','living thing']);

// Keep private subjects out of the provider exchange, including any question
// a creator may delegate later. Only the local callout describes the picture.
export function openingPitch(edit:EditDoc,coverage:FootageCoverage,aliases:Map<string,string>,requested?:number):Pitch|undefined {
  const [first] = edit.clips;
  if (!first) return;
  const takes = new Map(coverage.takes.map(t=>[t.alias,t.evidence]));
  function subject(clip:Clip,end=clip.out):string|undefined {
    if (clip.visuals?.length || clip.blur?.length || clip.backdrop || clip.zoom) return;
    const observations = takes.get(aliases.get(clip.src) ?? '');
    if (observations?.status!=='visual') return;
    const sample = observations.samples.find(s=>s.at>=clip.in && s.at<end && s.labels.length);
    return sample?.labels.filter(label=>!category.has(label)).slice(0,2).join(', ') || undefined;
  }

  const seconds = (clip:Clip) => Number((clipFrames(clip,edit.fps)/edit.fps).toFixed(2))+'s';
  const start = subject(first,Math.min(first.out,first.in+3));
  const contrast = start ? edit.clips.findLastIndex((clip,i)=>{
    if (!i) return false;
    const other = subject(clip,Math.min(clip.out,clip.in+1.5));
    return other && other!==start;
  }) : -1;
  const hint = requested ?? (contrast>0 ? contrast+1 : undefined);
  const opening = alternateOpening(edit,hint);
  const teaserShot = opening?.sourceShot;
  const teaser = teaserShot && edit.clips[teaserShot-1];
  const other = teaser && opening && subject(teaser,Math.min(teaser.out,teaser.in+opening.frames/edit.fps));
  const localCue = start && other && start!==other
    ? 'I’d save the shift from “'+start+'” to “'+other+'” for shot '+teaserShot+'. Try B for a glimpse up front over the same sound.'
    : start ? 'The opening frames suggest “'+start+'”. Shot 1 sets the pace for '+seconds(first)+'.' : undefined;
  const question = teaser && teaserShot
    ? 'Shot '+teaserShot+' runs '+seconds(teaser)+'. Should we hold that moment longer or keep the current pace?'
    : 'The opening runs '+seconds(first)+'. Give it more room or keep it tight?';
  return {localCue,teaserShot,question};
}
