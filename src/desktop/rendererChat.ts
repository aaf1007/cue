import {matchesRenderer, rendererForRevision, type RendererAction} from '../../shared/engineReview.ts';
import {namedShot, type MotionBrief, type MotionTarget} from '../../shared/motionBrief.ts';
import {hasLocks, sceneSpans} from '../../shared/motionTimeline.ts';
import {SceneError, type EnginePin, type MotionScene, type ShotRendering} from '../../shared/scene.ts';
import {numberedShot, wholeShotLabel} from '../../shared/shotNumber.ts';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {canDraw, type DrawingSkill} from '../../shared/skillRouting.ts';
import type {EditDoc} from '../../shared/types.ts';

export type RendererCommand={action:'skill'|'cue'|'auto'|'regenerate'; target?:string};

// Match a complete command. Color, text and layer edits can still use the
// compiled artwork, even if the original renderer is no longer available.
export function rendererCommand(message:string):RendererCommand|undefined {
  const text=message.trim().toLowerCase().replaceAll('’',"'").replace(/\s+/g,' ')
    .replace(/^please /,'').replace(/[.!]$/,'').replace(/ instead$/,'').replace(' back to ',' to ');
  const choose=/^(?:use|try|prefer) (?:the )?(skill|cue|auto)(?:'s)?(?: version| engine)?(?: (?:for|on) (.+))?$/.exec(text);
  const change=/^(?:reset|switch|return)(?: (.+?))? to (?:the )?(skill|cue|auto)(?:'s)?(?: version| engine)?$/.exec(text);
  const redraw=/^(?:regenerate|redraw|redo|rerender|re-render|redesign)(?: (.+))?$/.exec(text);
  if (!choose && !change && !redraw) return;
  const renderer=choose?.[1] ?? change?.[2];
  const action=renderer==='skill' || renderer==='cue' || renderer==='auto' ? renderer : 'regenerate';
  const target=(choose?.[2] ?? change?.[1] ?? redraw?.[1])?.replace(/^(?:just|only) /,'');
  if (!target || /^(?:it|this one|(?:the )?(?:selected|current) (?:shot|scene))$/.test(target)) return {action};
  if (!wholeShotLabel(target) && !/^(?:the )?(opening|intro|ending|outro)(?: shot| scene)?$/.test(target) &&
      numberedShot(target)!==null) return;
  return {action,target};
}

export function rendererTarget(edit:EditDoc, {target}:RendererCommand, selected?:MotionTarget):MotionScene {
  const shots=sceneSpans(edit).sort((a,b)=>a.from-b.from);
  if (target && numberedShot(target)===null) throw new SceneError('Name just one shot to change.');
  const current=!target || /^(?:the )?this (?:shot|scene)$/.test(target);
  if (current && selected?.layer) throw new SceneError('Select the whole shot before changing its renderer.');
  const id=current ? selected?.scene ?? (shots.length===1 ? shots[0].scene.id : undefined)
    : /\b(opening|intro)\b/.test(target) ? shots[0]?.scene.id
    : /\b(ending|outro)\b/.test(target) ? shots.at(-1)?.scene.id : namedShot(edit,target);
  const shot=shots.find(item=>item.scene.id===id)?.scene;
  if (!shot) throw new SceneError('Select a visible shot or name a single shot in this timeline.');
  if (hasLocks(shot)) throw new SceneError('Unlock this shot and its layers before switching renderer.');
  return shot;
}

// Saved inputs belong to the shot, including when the user names a shot
// other than the selection. An explicit edit in the kit wins on that shot.
export function withShotKit(brief:MotionBrief, {rendering,edits,preview}:{
  rendering?:ShotRendering; edits?:ShotRendering['kit']; preview?:MotionBrief;
}):MotionBrief {
  const kit=rendering?.kit;
  const next={...brief,...(kit?.pictures && {logo:undefined}),...kit,...edits};
  if (preview && (preview.logo!==next.logo || preview.pictures.length!==next.pictures.length ||
      preview.pictures.some((src,index)=>src!==next.pictures[index]))) {
    throw new SceneError('This shot uses different pictures. Keep the current draft first, then review that shot separately.');
  }
  return next;
}

export type RendererDecision=
  | {kind:'engine'; skill:DrawingSkill; override?:true}
  | {kind:'local'; action:RendererAction}
  | {kind:'missing'; pin:EnginePin};

export function rendererDecision({rendering,action,library,lead}:{
  rendering?:ShotRendering; action:RendererCommand['action']; library:readonly InstalledSkill[]; lead?:string|null;
}):RendererDecision {
  if (action==='cue' || action==='auto') return {kind:'local',action};
  const {by,preference,candidate}=rendering ?? {};
  const available=library.filter(canDraw);
  if (action==='skill') {
    const wanted=typeof preference==='object' ? preference : typeof by==='object' ? by : candidate;
    const skill=lead!==undefined ? available.find(item=>item.id===lead) :
      wanted ? available.find(item=>matchesRenderer(item,wanted)) : available.length===1 ? available[0] : undefined;
    if (!skill) {
      if (typeof preference==='object' && (lead===undefined || preference.skill===lead)) return {kind:'missing',pin:preference};
      const selected=library.find(item=>item.id===lead);
      if (selected && !selected.engine) throw new SceneError(selected.name+' provides guidance only. Choose a graphics engine for this shot.');
      throw new SceneError('Choose an installed skill with a graphics engine for this shot.');
    }
    if (typeof by==='object' && matchesRenderer(skill,by)) return {kind:'local',action:'pin'};
    return {kind:'engine',skill,override:true};
  }
  const preferred=rendering && rendererForRevision(rendering);
  if (typeof preferred==='object') {
    const skill=available.find(item=>matchesRenderer(item,preferred));
    if (skill) return {kind:'engine',skill};
    if (preference) return {kind:'missing',pin:preferred};
  }
  return {kind:'local',action:'redraw'};
}
