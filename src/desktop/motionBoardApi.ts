import {InvalidStoryboard, type Storyboard} from '../../shared/storyboard.ts';
import {req} from '../api.ts';

type BoardInput = {project:string; base:string; reference:string; starts?:number[]};
export type BoardResult = {storyboard:Storyboard; sourceRevision:string};

export async function motionBoard(input:BoardInput, signal:AbortSignal):Promise<BoardResult> {
  const result = await req<BoardResult>('POST','/api/desktop/motion/storyboard',input,{},{signal});
  signal.throwIfAborted();
  const {shots,fps} = result.storyboard;
  if (!Array.isArray(shots) || !shots.length || !Number.isFinite(fps) || fps <= 0) {
    throw new InvalidStoryboard('The reference has no readable shots.');
  }
  if (input.starts && (shots.length !== input.starts.length || input.starts.some((frame,i) => shots[i].fromFrame !== frame))) {
    throw new InvalidStoryboard('The measured cuts changed. Review the reference again.');
  }
  return result;
}
