import type {MotionRequest} from './motionBrief.ts';
import type {ShotRendering} from './scene.ts';
import type {SkillPackage} from './skillLibrary.ts';
import type {SkillRef} from './skillRouting.ts';

export type EngineInput = {
  width:number; height:number; frames:number; fps:number; shot:number; count:number; seed:number;
  brand?:string; copy?:string; accent?:string; pictures?:string[];
};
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
