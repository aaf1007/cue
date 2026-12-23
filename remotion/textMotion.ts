// What a text's way in or out does to it on each frame. The way out runs its way in backwards, on through the same
// direction: one that slides in from the left leaves to the right.
import type React from 'react';
import type {TextItem, TextMotion} from '../shared/types.ts';
import {countUnits, motionFrames, motionOf, movingLines, type By, type MotionSide} from '../shared/motion.ts';

export type Moved = {opacity: number; x: number; y: number; scale: number; rotate: number; blur: number}; // px of the frame, degrees
export type Reveal = {by: By; shown: number}; // the characters or words that show, the last one partly
export type Motion = {moved?: Moved; reveal?: Reveal};

const REST: Moved = {opacity: 1, x: 0, y: 0, scale: 1, rotate: 0, blur: 0};
const slow = (p: number): number => 1 - (1 - p) ** 3; // quick at first
const past = (p: number): number => 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2; // a little too far, and back
// Drops, and bounces twice.
function bounce(p: number): number {
  if (p < 0.5) return 4 * p * p;
  if (p < 0.8) return 1 - 0.16 * (1 - ((p - 0.65) / 0.15) ** 2);
  return 1 - 0.04 * (1 - ((p - 0.9) / 0.1) ** 2);
}

// `p`: how much of the text is there, 0 to 1 (at rest).
export function movedBy(motion: TextMotion, p: number, side: MotionSide): Moved {
  const away = 1 - slow(p);
  const way = side === 'enter' ? 1 : -1;
  const seen = (times: number): number => Math.min(1, p * times);
  switch (motion) {
    case 'fade':
      return {...REST, opacity: p};
    case 'slide':
      return {...REST, opacity: seen(2), x: -260 * away * way};
    case 'scale':
      return {...REST, opacity: seen(2), scale: 1 - 0.6 * away};
    case 'pop':
      return {...REST, opacity: seen(4), scale: 0.3 + 0.7 * past(p)};
    case 'fall':
      return side === 'enter' ? {...REST, opacity: seen(4), y: -320 * (1 - bounce(p))} : {...REST, opacity: seen(2), y: 320 * away};
    case 'blur':
      return {...REST, opacity: seen(1.4), blur: 30 * away};
    case 'zoom':
      return {...REST, opacity: seen(1.6), scale: 1 + 1.4 * away};
    case 'rise':
      return {...REST, opacity: seen(2), y: 120 * away * way};
    case 'spin':
      return {...REST, opacity: seen(2.5), scale: 1 - 0.7 * away, rotate: -200 * away * way};
    default:
      return REST; // at once, or word by word (Reveal)
  }
}

// A small, quick tremble; the same on every render.
function shaken(at: Moved, seconds: number): Moved {
  const wave = (hz: number, phase: number): number => Math.sin(2 * Math.PI * hz * seconds + phase);
  return {...at, x: at.x + 5 * wave(7.3, 0) + 3 * wave(11.9, 2), y: at.y + 4 * wave(8.9, 1) + 3 * wave(13.1, 4), rotate: at.rotate + 0.7 * wave(6.1, 3)};
}

// On frame `f` of the `len` a text is on screen. `held`: it carries on from the text before it, `kept`: the next one
// carries it on (texts.ts heldPairs), so it doesn't come on or go there. Nothing for a text at rest.
export function motionAt(text: TextItem, f: number, len: number, fps: number, held = false, kept = false): Motion {
  if (text.kind === 'popup') return {};
  const on = held ? 0 : motionFrames(text, 'enter', len, fps);
  const off = kept ? 0 : motionFrames(text, 'exit', len, fps);
  const side: MotionSide | null = f < on ? 'enter' : f >= len - off ? 'exit' : null;
  let moved: Moved | undefined;
  let reveal: Reveal | undefined;
  if (side) {
    const p = side === 'enter' ? (f + 1) / (on + 1) : (len - f) / (off + 1);
    const motion = motionOf(text, side)!;
    if (motion === 'type' || motion === 'words') reveal = {by: motion, shown: p * movingLines(text, side).reduce((n, line) => n + countUnits(line, motion), 0)};
    else moved = movedBy(motion, p, side);
  }
  if (text.shake) moved = shaken(moved ?? REST, f / fps);
  return {moved, reveal};
}

// The same as styles, over the ones the text has. `size`: px it is drawn at for each px of the frame.
export const movedStyle = ({opacity, x, y, scale, rotate, blur}: Moved, size = 1): {opacity: number; transform: string; filter?: string} => ({
  opacity,
  transform: `translate(${x * size}px, ${y * size}px) rotate(${rotate}deg) scale(${scale})`,
  ...(blur ? {filter: `blur(${blur * size}px)`} : {}),
});

// A text's own way in or out, over what its kind gives it. The mark is for the editor's overlay, which measures a text
// where it comes to rest.
export type Place = {opacity: number; transform: string};
export const moving = (own: Place | undefined, motion: Motion | undefined): React.CSSProperties => {
  if (!motion?.moved) return own ?? {};
  const {opacity, transform, filter} = movedStyle(motion.moved);
  return {opacity: opacity * (own?.opacity ?? 1), transform: own ? `${transform} ${own.transform}` : transform, filter};
};
export const MOVES = {'data-text-moves': ''};
