import type {MotionRequest} from './motionBrief.ts';
import type {EnginePin, ShotRendering} from './scene.ts';
import type {SkillPackage} from './skillLibrary.ts';
import type {SkillRef} from './skillRouting.ts';

export type EngineInput = {
  width:number; height:number; frames:number; fps:number; shot:number; count:number; seed:number;
  brand?:string; copy?:string; accent?:string; pictures?:string[];
};
// Virtual picture names resolved only by the trial player. The engine
// receives the handles, never these names or any project media.
export const sampleArtwork = {logo:'pictures/cue-00000001.png',image1:'pictures/camera-00000002.png'};
export type RenderChoice = {mode?:ShotRendering['mode']; override?:true; guided?:string};
export type EngineRequest = MotionRequest & RenderChoice & {skill:string; seed:number; conversation:string};
export type EngineReview = RenderChoice & {
  token:string;
  engine:NonNullable<SkillPackage['engine']>;
  skill:SkillRef;
  inputs:EngineInput[];
  cue:{shot:number;reason:string}[];
  output:'editable-layers';
};

export const rendererActions=['pin','auto','cue','cue-once','redraw'] as const;
export type RendererAction=typeof rendererActions[number];

// Resetting a choice keeps the visible artwork. The next regeneration
// follows the original project decision, even after a temporary substitute.
export function rendererForRevision(rendering:ShotRendering):ShotRendering['by'] {
  return rendering.preference ?? rendering.automatic ?? rendering.by;
}

export function sameRenderer(a:EnginePin,b:EnginePin):boolean {
  return a.skill===b.skill && a.pin===b.pin && a.id===b.id && a.version===b.version && a.digest===b.digest;
}

export function matchesRenderer(skill:SkillRef & {engine:EngineReview['engine']}, pin:EnginePin):boolean {
  return sameRenderer({...skill.engine,skill:skill.id,pin:skill.version},pin);
}
