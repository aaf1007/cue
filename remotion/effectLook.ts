// How each effect looks at one moment: plain functions of the frame, so the preview, the export and the library's tiles
// draw the same thing. Lengths are in parts of the picture. Nothing here is left to chance: what looks random comes from
// the shot's id and the frame.
import type {CSSProperties} from 'react';
import {Easing, random} from 'remotion';
import {amountOf} from '../shared/effects.ts';
import type {ClipEffects, Effect, LookType, MoveType} from '../shared/types.ts';

// ---------- colours ----------
type Colours = {brightness?: number; contrast?: number; saturate?: number; sepia?: number; hue?: number; gray?: number; tint?: Tint[]};
type Tint = {background: string; blend: CSSProperties['mixBlendMode']; opacity: number};
const COLOURS: Record<LookType, Colours> = {
  warm: {saturate: 1.12, sepia: 0.14, brightness: 1.02, tint: [{background: '#ff9a3c', blend: 'soft-light', opacity: 0.3}]},
  golden: {saturate: 1.2, contrast: 0.97, brightness: 1.04, sepia: 0.2, tint: [{background: 'linear-gradient(200deg, #ffb347, #ff6a3d 70%, #7b3b6b)', blend: 'soft-light', opacity: 0.55}]},
  cool: {saturate: 0.94, contrast: 1.05, tint: [{background: '#2f7bff', blend: 'soft-light', opacity: 0.32}]},
  night: {brightness: 0.78, contrast: 1.12, saturate: 0.86, tint: [{background: '#1b2f7a', blend: 'soft-light', opacity: 0.6}, {background: '#0a1230', blend: 'screen', opacity: 0.35}]},
  vivid: {saturate: 1.45, contrast: 1.1, brightness: 1.02},
  faded: {saturate: 0.72, contrast: 0.84, brightness: 1.07, tint: [{background: '#f2d9c4', blend: 'soft-light', opacity: 0.25}]},
  film: {saturate: 0.86, contrast: 1.06, sepia: 0.12, tint: [{background: '#25405e', blend: 'screen', opacity: 0.22}, {background: '#ffb27a', blend: 'soft-light', opacity: 0.25}]},
  retro: {saturate: 1.18, contrast: 0.88, brightness: 1.05, sepia: 0.16, hue: -6, tint: [{background: '#7a3aa8', blend: 'screen', opacity: 0.12}]},
  mono: {gray: 1, contrast: 1.06},
  noir: {gray: 1, contrast: 1.42, brightness: 0.92},
};

function coloursAt({type, ...rest}: Effect<LookType>): {filter: string; tint: Tint[]} {
  const {brightness = 1, contrast = 1, saturate = 1, sepia = 0, hue = 0, gray = 0, tint = []} = COLOURS[type];
  const k = amountOf(rest);
  const part = (name: string, value: number, none = 1): string => (value === none ? '' : `${name}(${(none + (value - none) * k).toFixed(4)}${name === 'hue-rotate' ? 'deg' : ''})`);
  const filter = [part('brightness', brightness), part('contrast', contrast), part('saturate', saturate), part('sepia', sepia, 0), part('hue-rotate', hue, 0), part('grayscale', gray, 0)].filter(Boolean).join(' ');
  return {filter, tint: tint.map((one) => ({...one, opacity: one.opacity * k}))};
}

// ---------- the camera ----------
export type Move = {scale: number; x: number; y: number; turn: number}; // x, y: in widths and heights; turn: degrees
const out = Easing.out(Easing.cubic);
// Slow wandering between -1 and 1, its own for each seed.
const wander = (seed: string, seconds: number): number =>
  [1.1, 2.3, 3.7].reduce((sum, hz, i) => sum + Math.sin(2 * Math.PI * (hz * 0.42 * seconds + random(seed + i))) * [0.55, 0.3, 0.15][i], 0);

// `f` of `frames`: where in its shot. The picture is always enlarged by enough that no edge of it shows.
export function moveAt({type, ...rest}: Effect<MoveType>, f: number, frames: number, fps: number, seed: string): Move {
  const k = amountOf(rest);
  const p = frames > 1 ? Math.min(1, f / (frames - 1)) : 0;
  const t = f / fps;
  const still = {scale: 1, x: 0, y: 0, turn: 0};
  const pan = (across: number, down: number): Move => {
    const spare = 0.16 * k;
    const way = 0.97 * spare * (p - 0.5); // not quite to the edge
    return {scale: 1 + spare, x: across * way, y: down * way, turn: 0};
  };
  switch (type) {
    case 'push-in': return {...still, scale: 1 + 0.16 * k * p};
    case 'pull-out': return {...still, scale: 1 + 0.16 * k * (1 - p)};
    case 'pan-left': return pan(1, 0); // the camera turns left, so the picture goes right
    case 'pan-right': return pan(-1, 0);
    case 'pan-up': return pan(0, 1);
    case 'pan-down': return pan(0, -1);
    case 'handheld': return {scale: 1 + 0.07 * k, x: wander(seed + 'x', t) * 0.022 * k, y: wander(seed + 'y', t) * 0.016 * k, turn: wander(seed + 'r', t * 0.8) * 0.45 * k};
    case 'shake': {
      const step = Math.floor(t * 20);
      const roll = (axis: string): number => random(`${seed}${axis}${step}`) * 2 - 1;
      return {scale: 1 + 0.08 * k, x: roll('x') * 0.026 * k, y: roll('y') * 0.016 * k, turn: roll('r') * 0.5 * k};
    }
    case 'pulse': return {...still, scale: 1 + 0.09 * k * Math.exp(-(t % 0.5) * 7)};
    case 'zoom-hit': return {...still, scale: 1 + 0.4 * k * (1 - out(Math.min(1, t / 0.45)))};
    case 'jump-in': return {...still, scale: 1 + 0.28 * k * out(Math.min(1, Math.max(0, f - frames / 2) / (0.12 * fps)))};
  }
}
export const moveStyle = ({scale, x, y, turn}: Move): string =>
  `translate(${(x * 100).toFixed(4)}%, ${(y * 100).toFixed(4)}%)${turn ? ` rotate(${turn.toFixed(4)}deg)` : ''} scale(${scale.toFixed(5)})`;

// ---------- all of it ----------
export type EffectLook = {picture: CSSProperties; tint: Tint[]};
export function effectLook({look, move}: ClipEffects, f: number, frames: number, fps: number, seed: string): EffectLook {
  const colours = look && coloursAt(look);
  return {
    picture: {...(colours?.filter ? {filter: colours.filter} : {}), ...(move ? {transform: moveStyle(moveAt(move, f, frames, fps, seed))} : {})},
    tint: colours?.tint ?? [],
  };
}
