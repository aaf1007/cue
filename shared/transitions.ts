// The way from one shot into the next. It plays over the first moments of the shot it leads into: that shot runs from
// its cut as it always does, and the one before stays on its last frame until it is covered. So the video keeps its
// length, every word and sound keeps its time, and no footage from outside a shot's In and Out ever shows.
import {TRANSITION_TYPES, clipFrames, type Clip, type EditDoc, type Transition, type TransitionType} from './types.ts';

export const TRANSITION_SECONDS = 0.4; // one without dur
export const SHORTEST_TRANSITION = 0.1;
export const LONGEST_TRANSITION = 1.5;

export const WAYS = ['left', 'right', 'up', 'down'] as const; // the way the pictures move
const everyWay = <Kind extends 'whip' | 'push' | 'wipe'>(kind: Kind) => WAYS.map((way) => `${kind}-${way}` as const);

// What there is to choose from, in the library's order. One that moves a way has a type for each of WAYS.
export type TransitionChoice = {name: string; types: readonly TransitionType[]};
export const TRANSITIONS: readonly TransitionChoice[] = [
  {name: 'Dissolve', types: ['dissolve']},
  {name: 'Blur', types: ['blur']},
  {name: 'Flash', types: ['flash']},
  {name: 'Whip', types: everyWay('whip')},
  {name: 'Push', types: everyWay('push')},
  {name: 'Spin', types: ['spin']},
  {name: 'Zoom in', types: ['zoom-in']},
  {name: 'Zoom out', types: ['zoom-out']},
  {name: 'Light leak', types: ['light-leak']},
  {name: 'Wipe', types: everyWay('wipe')},
  {name: 'Circle', types: ['circle']},
  {name: 'Split', types: ['split']},
  {name: 'Dip to black', types: ['dip-black']},
  {name: 'Dip to white', types: ['dip-white']},
];

export const choiceOf = (type: TransitionType): TransitionChoice => TRANSITIONS.find(({types}) => types.includes(type))!;
export const transitionName = (type: TransitionType): string => {
  const {name, types} = choiceOf(type);
  return types.length > 1 ? `${name} ${WAYS[types.indexOf(type)]}` : name;
};
export const transitionSeconds = ({dur}: Transition): number => dur ?? TRANSITION_SECONDS;

// The frames it takes: never more than the shot it leads into has, and none on the first shot, which nothing comes before.
export function transitionFrames({clips, fps}: Pick<EditDoc, 'clips' | 'fps'>, index: number): number {
  const clip = clips[index];
  if (index < 1 || !clip?.transition) return 0;
  return Math.min(clipFrames(clip, fps), Math.max(1, Math.round(transitionSeconds(clip.transition) * fps)));
}

// How far along it is on its frame `frame`, between 0 and 1. The shots alone are the frames before the first and after
// the last, so no frame of it repeats one of those.
export const transitionAt = (frame: number, frames: number): number => (frame + 1) / (frames + 1);

// One written by hand: its type alone also counts, in any case and with spaces. The same object when it is fine as it is,
// undefined when it names none of them.
export function readTransition(value: unknown): Transition | undefined {
  const {type, dur} = (typeof value === 'string' ? {type: value} : value ?? {}) as {type?: unknown; dur?: unknown};
  const name = String(type).trim().toLowerCase().replace(/[\s_]+/g, '-');
  const known = TRANSITION_TYPES.find((one) => one === name);
  if (!known) return undefined;
  const seconds = typeof dur === 'string' && dur.trim() ? Number(dur) : dur;
  const fine = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0;
  const read: Transition = fine ? {type: known, dur: seconds} : {type: known};
  return type === read.type && dur === read.dur ? (value as Transition) : read;
}

export const withoutTransition = ({transition: _, ...clip}: Clip): Clip => clip;

// The cut into a shot becomes this transition, or a plain cut. id: only that shot's, else every cut in the video.
export function setTransition(edit: EditDoc, transition: Transition | undefined, id?: string): EditDoc {
  const same = ({transition: now}: Clip): boolean => now?.type === transition?.type && now?.dur === transition?.dur;
  let changed = false;
  const clips = edit.clips.map((clip, index) => {
    if (index === 0 || (id !== undefined && clip.id !== id) || same(clip)) return clip;
    changed = true;
    return transition ? {...clip, transition} : withoutTransition(clip);
  });
  return changed ? {...edit, clips} : edit;
}

// The cut nearest to a frame, as the place of the shot it leads into. -1 when there are no two shots to have one.
export function nearestCut({clips, fps}: Pick<EditDoc, 'clips' | 'fps'>, frame: number): number {
  let nearest = -1;
  let away = Infinity;
  let from = 0;
  for (let index = 1; index < clips.length; index++) {
    from += clipFrames(clips[index - 1], fps);
    if (Math.abs(from - frame) >= away) break; // they only get further from here
    [nearest, away] = [index, Math.abs(from - frame)];
  }
  return nearest;
}
