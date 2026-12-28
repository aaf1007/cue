import {lookFor, textCanvas} from '../remotion/styles.ts';
import {type EditDoc, LOOK_TYPES, MOVE_TYPES, TRANSITION_TYPES, type ClipEffects, type Effect, type Transition} from './types.ts';
import {validMatch, type MatchChoices, type ReferenceLayout} from './referenceMatch.ts';

// Portable measurements. No source IDs, words, frames or file locations.
export type ReferencePattern = {
  fps:number;
  choices?:MatchChoices;
  shots:{frames:number; effects?:Pick<ClipEffects,'look'|'move'>; transition?:Transition}[];
  caption?:ReferenceLayout; title?:ReferenceLayout;
};

function layout(line?:ReferenceLayout):ReferenceLayout | undefined {
  if (!line) return;
  const {y,height,color} = line;
  return {y,height,...(color && {color})};
}

export function portableEffect<T extends string>({type,amount}:Effect<T>):Effect<T> {
  return amount === undefined ? {type} : {type,amount};
}

type PatternShot = ReferencePattern['shots'][number];

// Project nested settings too. A local analysis may contain additional
// geometry and timing that was never approved for reuse or sharing.
export function patternShot({frames,effects,transition}:PatternShot):PatternShot {
  const shot:PatternShot = {frames};
  if (transition) {
    const {type,dur} = transition;
    shot.transition = dur === undefined ? {type} : {type,dur};
  }
  if (effects?.look || effects?.move) {
    shot.effects = {};
    if (effects.look) shot.effects.look = portableEffect(effects.look);
    if (effects.move) shot.effects.move = portableEffect(effects.move);
  }
  return shot;
}

export function extractPattern({fps,caption,title,shots}:ReferencePattern):ReferencePattern {
  return {fps,caption:layout(caption),title:layout(title),shots:shots.map(patternShot)};
}

export function measuredLine(edit: EditDoc, kind: 'caption'|'title', layout:ReferenceLayout) {
  const pixels = Number(lookFor(edit.style)[kind].fontSize);
  const ratio = layout.height * textCanvas(edit.width, edit.height).height / (.92 * pixels);
  const scale = Number(Math.max(.25, Math.min(2.5, ratio)).toFixed(2));
  return {x:.5, y:layout.y, align:'center' as const, scale, ...(layout.color && {color:layout.color})};
}

function only(data:unknown, keys:string[]):boolean {
  return !!data && typeof data === 'object' && Object.getPrototypeOf(data) === Object.prototype &&
    Object.keys(data).every(key => keys.includes(key));
}
const unit = (value:number) => Number.isFinite(value) && value >= 0 && value <= 1;

export function validPattern(pattern:ReferencePattern):boolean {
  if (!only(pattern, ['fps','shots','caption','title','choices']) || !Number.isFinite(pattern.fps) ||
    pattern.fps <= 0 || pattern.fps > 120 || !Array.isArray(pattern.shots) ||
    !pattern.shots.length || pattern.shots.length > 9000) return false;
  if (pattern.choices !== undefined && !validMatch(pattern.choices)) return false;
  for (const layout of [pattern.title,pattern.caption]) {
    if (layout === undefined) continue;
    if (!only(layout,['y','height','color']) || !unit(layout.y) || !unit(layout.height) ||
      (layout.color !== undefined && (typeof layout.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(layout.color)))) return false;
  }
  for (const shot of pattern.shots) {
    if (!only(shot,['frames','effects','transition']) || !Number.isSafeInteger(shot.frames) || shot.frames < 1 || shot.frames > 9000) return false;
    const {effects,transition} = shot;
    if (transition !== undefined && (!only(transition,['type','dur']) || !TRANSITION_TYPES.includes(transition.type) ||
        (transition.dur !== undefined && (!Number.isFinite(transition.dur) || transition.dur < .1 || transition.dur > 1.5)))) return false;
    if (effects === undefined) continue;
    if (!only(effects,['look','move'])) return false;
    for (const effect of [effects.look,effects.move]) {
      if (effect !== undefined && (!only(effect,['type','amount']) || (effect.amount !== undefined && !unit(effect.amount)))) return false;
    }
    if ((effects.look && !LOOK_TYPES.includes(effects.look.type)) || (effects.move && !MOVE_TYPES.includes(effects.move.type))) return false;
  }
  return true;
}
