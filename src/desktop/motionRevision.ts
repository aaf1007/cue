import {backgroundRequest, namedShot, resolveTarget, type MotionBrief, type MotionProposal, type MotionRequest, type MotionTarget} from '../../shared/motionBrief.ts';
import type {MotionReview} from '../../shared/motionReview.ts';
import {requireLocks, sceneSpans, validateTimeline} from '../../shared/motionTimeline.ts';
import {SceneError, type MotionScene, type SceneLayer} from '../../shared/scene.ts';
import type {EditDoc} from '../../shared/types.ts';
import type {MotionChoice} from './motionChoices.ts';

export type Draft = MotionProposal & {
  request?:MotionRequest;
  inspection?:MotionReview;
  choices?:MotionChoice[];
  // The server knows the proposal from before local choices and inspection.
  original?:EditDoc;
};

export function shotLabel(edit:EditDoc, target?:MotionTarget):string|undefined {
  if (!target) return;
  const shots = sceneSpans(edit).sort((a,b)=>a.from-b.from);
  const index = shots.findIndex(shot=>shot.scene.id===target.scene);
  if (index<0) return;
  return ['Shot '+(index+1),shots[index].scene.name,target.layer].filter(Boolean).join(' · ');
}

// The lock belongs to the creator, independent of which revision is visible.
export function shotLock(draft:Draft,id:string,locked:boolean):Draft {
  const scenes = draft.after.scenes?.map(scene=>scene.id===id ? {...scene,locked} : scene);
  const choices = draft.choices?.map(c=>locked && c.kind==='opening' && c.scene===id && !c.answer ? {...c,answer:'A' as const} : c);
  return {...draft,after:{...draft.after,scenes},choices};
}

export function revisionBrief(brief:MotionBrief, {edit,message,selection,advice}:{
  edit:EditDoc; message:string; selection?:MotionTarget; advice:boolean;
}):MotionBrief {
  const named = namedShot(edit,message);
  const background = backgroundRequest(message);
  const focus = named || (background==='only' || background==='mixed' ? selection?.scene : undefined);
  const target = resolveTarget(edit,message,focus ? {scene:focus} : selection);
  if (!target) throw new SceneError('Pick a shot below the player or name it in your message.');
  if (!advice && edit.scenes?.some(item=>item.id===target.scene && item.locked)) {
    throw new SceneError('Unlock this shot before changing it.');
  }
  return {...brief,mode:'revise',word:undefined,message,target};
}

const equal = (left:unknown,right:unknown):boolean => JSON.stringify(left)===JSON.stringify(right);
function conflict():never {
  throw new SceneError('That change would overwrite a local adjustment. Keep this draft first or try a different change.');
}

// Apply only changed fields to the shot as the creator sees it. Inspection
// can move a layer, for example, before the next request recolors it.
function combine<T extends MotionScene|SceneLayer>(base:T, visible:T, next:T):T {
  if (equal(base,visible) || equal(visible,next)) return next;
  if (equal(base,next)) return visible;
  const merged = {...visible};
  for (const key of new Set([...Object.keys(base),...Object.keys(next)] as (keyof T)[])) {
    if (equal(base[key],next[key]) || equal(visible[key],next[key])) continue;
    if (equal(base[key],visible[key])) {
      if (Object.hasOwn(next,key)) merged[key]=next[key];
      else delete merged[key];
      continue;
    }
    if (key!=='layers' || !('layers' in base && 'layers' in visible && 'layers' in next && 'layers' in merged)) conflict();
    const old = base.layers;
    const local = visible.layers;
    if (next.layers.length!==old.length || local.length!==old.length) conflict();
    merged.layers=next.layers.map((layer,i)=>{
      if (old[i].id!==layer.id || local[i].id!==layer.id || old[i].type!==layer.type) conflict();
      return combine(old[i],local[i],layer);
    });
  }
  return merged;
}

export function reviseDraft(previous:Draft, result:MotionProposal, request:MotionRequest):Draft {
  const id = request.brief.target?.scene;
  const original = previous.original?.scenes?.find(scene=>scene.id===id);
  const changed = result.after.scenes?.find(scene=>scene.id===id);
  const current = previous.after.scenes?.find(scene=>scene.id===id);
  if (!original || !changed || !current || !request.motionPreview || request.motionPreview!==previous.previewId ||
      changed.frames!==original.frames || changed.from!==original.from || changed.clip!==original.clip) conflict();
  const scene = combine(original,current,changed);
  const after = {...previous.after,scenes:previous.after.scenes!.map(item=>item===current ? scene : item)};
  requireLocks(previous.after,after);
  validateTimeline(after);
  const choices = previous.choices?.filter(choice=>choice.kind!=='opening' || choice.scene!==id ||
    [...choice.artwork.keys()].every(key=>scene.layers.some(layer=>layer.id===key)));
  return {...result,after,original:result.after,request,choices,origins:previous.origins,
    warnings:[...new Set([...previous.warnings,...result.warnings])],
    changes:[...new Set([...previous.changes,...result.changes])]};
}
