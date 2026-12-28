import type {FootageCoverage} from '../shared/desktopAgent.ts';
import {alternateOpening} from '../shared/opening.ts';
import {clipFrames, clipSpeed, type Clip, type EditDoc} from '../shared/types.ts';

type Pitch = {teaserShot?:number; localCue?:string; question:string};

// Vision often returns broad categories ahead of the subject of the shot.
const category = new Set(['structure','outdoor','indoor','land','liquid','sky','blue sky','water','water body','natural object','object','living thing']);

// Keep private subjects out of the provider exchange, including any question
// a creator may delegate later. Only the local callout describes the picture.
export function openingPitch(edit:EditDoc,coverage:FootageCoverage,aliases:Map<string,string>,requested?:number):Pitch|undefined {
  const [first] = edit.clips;
  if (!first) return;
  const takes = new Map(coverage.takes.map(t=>[t.alias,t.evidence]));
  function subjects(clip:Clip,seconds:number):string[] {
    if (clip.visuals?.length || clip.blur?.length || clip.backdrop || clip.zoom) return [];
    const observations = takes.get(aliases.get(clip.src) ?? '');
    if (observations?.status!=='visual') return [];
    const end = Math.min(clip.out,clip.in+seconds);
    const sample = observations.samples.find(s=>s.at>=clip.in && s.at<end && s.labels.length);
    return sample?.labels.filter(label=>!category.has(label)) ?? [];
  }

  const seconds = (clip:Clip) => Number((clipFrames(clip,edit.fps)/edit.fps).toFixed(2))+'s';
  const start = subjects(first,3*clipSpeed(first));
  // The labels overlap in many cuts. A bridge and a coastline may both
  // have rocks as the top result. Name what distinguishes the pictures.
  const distinct = (labels:string[],other:string[])=>labels.find(label=>!other.includes(label));
  const contrast = start.length ? edit.clips.findLastIndex((clip,i)=>{
    if (!i) return false;
    const other = subjects(clip,1.5);
    return distinct(other,start) && distinct(start,other);
  }) : -1;
  const hint = requested ?? (contrast>0 ? contrast+1 : undefined);
  const opening = alternateOpening(edit,hint);
  const teaserShot = opening?.sourceShot;
  const teaser = teaserShot && edit.clips[teaserShot-1];
  const other = teaser && opening ? subjects(teaser,opening.frames/edit.fps) : [];
  const from = distinct(start,other);
  const to = distinct(other,start);
  const localCue = from && to && opening
    ? 'I’d open on the '+from+' and give the '+to+' its own moment in shot '+teaserShot+
      '. Opening B brings a '+Number((opening.frames/edit.fps).toFixed(2))+'s glimpse forward.'
    : start.length ? 'The opening frames suggest '+start[0]+'. Shot 1 sets the pace for '+seconds(first)+'.' : undefined;
  const question = teaser && teaserShot
    ? 'Shot '+teaserShot+' runs '+seconds(teaser)+'. Should we hold that moment longer or keep the current pace?'
    : 'The opening runs '+seconds(first)+'. Give it more room or keep it tight?';
  return {localCue,teaserShot,question};
}
