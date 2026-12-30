import {backgroundRequest, motionSelection, type MotionProposal} from '../shared/motionBrief.ts';
import {hasLocks, sceneSpans} from '../shared/motionTimeline.ts';
import {SceneError, shotRendering, type MotionScene, type ShotRendering} from '../shared/scene.ts';
import type {SkillRef} from '../shared/skillRouting.ts';
import {launchShot, reframe, replaceScene, wordmark, type FilmInput, type FilmShot} from './motionFilm.ts';

type Selection = {shot:FilmShot; scene:MotionScene; rendering:ShotRendering};

function selectShot({edit,brief}:FilmInput):Selection {
  const selected=motionSelection(edit,brief.message,brief.target);
  if (brief.mode!=='revise' || !brief.target || !selected || selected.layer || selected.requested.length ||
      backgroundRequest(brief.message)!=='none') {
    throw new SceneError('Select a whole shot to regenerate. Use the layer or background controls for smaller changes.');
  }
  const {scene}=selected;
  if (hasLocks(scene)) throw new SceneError('The selected shot or one of its layers is locked.');
  const visible=sceneSpans(edit).sort((a,b)=>a.from-b.from);
  const position=visible.findIndex(item=>item.scene===scene);
  if (position<0) throw new SceneError('Select a visible shot.');
  const rendering=shotRendering(scene) ?? {by:'cue',index:position,count:visible.length,mode:'auto'};
  if (rendering.count>128) throw new SceneError('Use a sequence of up to 128 shots for this renderer.');
  const {id,from,frames,clip,height,width}=scene;
  const shot={id,from,frames,...(clip && {clip}),...(height && {height}),...(width && {width}),
    index:rendering.index,start:visible[position].from};
  return {scene,shot,rendering};
}

export function revisionTarget(film:FilmInput,skill:SkillRef,digest:string,override=false):Selection {
  const selected=selectShot(film);
  if (override) return selected;
  const {scene,rendering}=selected;
  const {preference}=rendering;
  if (preference==='cue') throw new SceneError('This shot uses Cue. Choose another renderer to change it.');
  const recipe=scene.source && JSON.parse(scene.source)?.engine;
  // A temporary native replacement may have no procedural source. Its
  // saved preference still requires the same exact, freshly reviewed code.
  const expected=preference ?? rendering.by;
  if (expected==='cue' || expected.digest!==digest || expected.skill!==skill.id || expected.pin!==skill.version ||
      rendering.by!=='cue' && (!recipe || recipe.index!==rendering.index || recipe.count!==rendering.count ||
        recipe.digest!==digest || recipe.skill!==skill.id || recipe.pin!==skill.version)) {
    throw new SceneError('Regeneration needs the original skill and engine version. This shot is still editable locally.');
  }
  return selected;
}

export type RendererAction='pin'|'auto'|'cue'|'cue-once'|'redraw';
export function changeRenderer(film:FilmInput,action:RendererAction):MotionProposal {
  const {scene,shot,rendering}=selectShot(film);
  const {preference,by,...settings}=rendering;
  const change=(next:MotionScene,label:string)=>replaceScene(film.edit,next,[scene.name+' · '+label]);
  if (action==='auto') return change({...scene,rendering:{...settings,by}},'Returned to Auto');
  if (action==='pin' || action==='cue' && by==='cue') {
    return change({...scene,rendering:{...rendering,preference:by}},'Remember '+(by==='cue'?'Cue':by.id));
  }
  if (action==='cue-once' && typeof preference!=='object') throw new SceneError('No saved skill preference to keep.');
  if (action==='redraw' && typeof preference==='object') throw new SceneError('Review the saved renderer before redrawing.');
  const input:FilmInput={...film,brief:{...film.brief,mode:shot.clip?'overlay':'compose'}};
  const next=settings.launch && !shot.clip
    ? shot.index===settings.count-1 ? wordmark(input,shot) : launchShot(input,shot,film.brief.pictures[0])
    : reframe(input,shot);
  const saved=action==='cue' ? 'cue' : preference;
  next.rendering={...settings,by:'cue',...(saved && {preference:saved})};
  return change(next,action==='cue-once' ? 'Previewed with Cue once · saved preference kept' : 'Rendered with Cue');
}
