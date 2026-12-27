// How each transition looks at one moment: a plain function of how far along it is, so the video, the export and the
// library's tiles all draw the same thing, each at its own size (transitions.tsx).
import type {CSSProperties} from 'react';
import {Easing} from 'remotion';
import type {TransitionType} from '../shared/types.ts';

// What happens to one shot's picture, all of it in parts of the frame. Nothing set: the picture as it is.
export type Layer = {
  opacity?: number;
  x?: number; // moved by this many widths
  y?: number; // and heights
  scale?: number;
  turn?: number; // degrees
  soft?: number; // blur, in widths
  smear?: readonly [across: number, down: number]; // blur along one axis, in widths
  clip?: string; // clip-path
  mask?: string; // mask-image
};
export type Over = {background: string; opacity: number; blend?: CSSProperties['mixBlendMode']};
// The shot before (held on its last frame), the shot that comes in over it, and light over both.
export type TransitionLook = {before: Layer; after: Layer; over?: Over};

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
const between = (p: number, from: number, to: number): number => clamp((p - from) / (to - from));
const smooth = (p: number): number => p * p * (3 - 2 * p);
const settle = Easing.bezier(0.4, 0, 0.2, 1); // moves off softly and comes to rest
const rush = Easing.bezier(0.6, 0, 0.2, 1); // quickest in the middle
const speedOf = (ease: (p: number) => number, p: number): number => (ease(clamp(p + 0.02)) - ease(clamp(p - 0.02))) / 0.04;

const WAYS: Record<string, readonly [across: number, down: number]> = {left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1]};
const SIDES: Record<string, string> = {left: 'left', right: 'right', up: 'top', down: 'bottom'};
const SOFT_EDGE = 0.14; // of a wipe, in frames
const CORNER = 72; // the radius that takes in the frame's corners, in the percent a circle() counts in
const SEAM = 0.012; // two pictures side by side overlap by this much, in frames: no dark hairline shows between them

// The two pictures side by side, `gone` of the way over.
function sideBySide([across, down]: readonly [number, number], gone: number, overlap = SEAM): Pick<TransitionLook, 'before' | 'after'> {
  const left = (1 - gone) * (1 - overlap);
  return {before: {x: across * gone, y: down * gone}, after: {x: -across * left, y: -down * left}};
}

export function transitionLook(type: TransitionType, p: number, aspect = 1): TransitionLook {
  const to = type.split('-')[1];
  const way = WAYS[to] ?? [0, 0];
  switch (type) {
    case 'dissolve':
      return {before: {}, after: {opacity: Math.sin((p * Math.PI) / 2)}};
    case 'dip-black':
      return {before: {opacity: 1 - smooth(between(p, 0, 0.5))}, after: {opacity: smooth(between(p, 0.5, 1))}};
    case 'dip-white':
      return {before: {}, after: {opacity: p < 0.5 ? 0 : 1}, over: {background: '#fff', opacity: smooth(p < 0.5 ? between(p, 0, 0.5) : 1 - between(p, 0.5, 1))}};
    case 'flash':
      return {before: {opacity: 0}, after: {}, over: {background: '#fff', opacity: (1 - p) ** 1.8}};
    case 'light-leak': {
      const glow = Math.sin(p * Math.PI);
      const at = 130 - 160 * p;
      return {
        before: {},
        after: {opacity: smooth(between(p, 0.3, 0.7))},
        over: {
          background: `radial-gradient(90% 70% at ${at}% 28%, #fff2cf 0%, #ffb347 26%, #ff5a2b 52%, transparent 78%), radial-gradient(70% 60% at ${at - 34}% 82%, #ffd27a 0%, #ff4d4d 45%, transparent 75%)`,
          opacity: glow,
          blend: 'screen',
        },
      };
    }
    case 'blur': {
      const most = 0.035;
      const [before, after] = [smooth(between(p, 0, 0.6)), smooth(between(p, 0.4, 1))];
      return {
        before: {soft: most * before, scale: 1 + 0.12 * before},
        after: {soft: most * (1 - after), scale: 1 + 0.12 * (1 - after), opacity: smooth(between(p, 0.25, 0.75))},
      };
    }
    case 'push-left': case 'push-right': case 'push-up': case 'push-down':
      return sideBySide(way, settle(p));
    case 'whip-left': case 'whip-right': case 'whip-up': case 'whip-down': {
      const amount = 0.035 * speedOf(rush, p);
      const smear = [Math.abs(way[0]) * amount, Math.abs(way[1]) * amount] as const;
      const {before, after} = sideBySide(way, rush(p), Math.max(SEAM, Math.min(0.12, amount))); // a smear thins their edges
      return {before: {...before, smear}, after: {...after, smear}};
    }
    case 'wipe-left': case 'wipe-right': case 'wipe-up': case 'wipe-down': {
      const edge = settle(p) * (1 + SOFT_EDGE);
      return {before: {}, after: {mask: `linear-gradient(to ${SIDES[to]}, #000 ${(edge - SOFT_EDGE) * 100}%, transparent ${edge * 100}%)`}};
    }
    case 'circle':
      return {before: {}, after: {clip: `circle(${CORNER * settle(p)}% at 50% 50%)`}};
    case 'split': {
      const shut = 50 * (1 - settle(p));
      return {before: {}, after: {clip: `inset(0 ${shut}%)`}};
    }
    case 'zoom-in': {
      const out = between(p, 0, 0.55) ** 2;
      const back = 1 - settle(between(p, 0.35, 1));
      return {
        before: {scale: 1 + 1.4 * out, soft: 0.02 * out},
        after: {scale: 1 + 0.35 * back, soft: 0.015 * back, opacity: smooth(between(p, 0.35, 0.6))},
      };
    }
    case 'zoom-out': {
      const back = 1 - settle(p);
      return {before: {}, after: {scale: 1 + 1.2 * back, soft: 0.018 * back, opacity: smooth(between(p, 0, 0.45))}};
    }
    case 'spin': {
      const out = between(p, 0, 0.55) ** 2;
      const back = 1 - settle(between(p, 0.4, 1));
      // On long canvases the far corners swing out of the picture. Keep the
      // original zoom and bound their travel by the extra 1.5 short sides.
      const ratio = Math.max(aspect, 1 / aspect);
      const long = ratio > 16 / 9;
      const turn = long ? (1.5 / ratio) * 180 / Math.PI : 50;
      const soft = long ? 0.02 / Math.max(1, aspect) : 0.02;
      return {
        before: {turn: turn * out, scale: 1 + 1.5 * out, soft: soft * out},
        after: {turn: -turn * back, scale: 1 + 1.5 * back, soft: soft * back, opacity: smooth(between(p, 0.4, 0.58))},
      };
    }
  }
}
