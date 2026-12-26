// What is behind the person in a shot, in place of the room as it was filmed. How it is drawn is in remotion/backdrop.tsx,
// and server/mattes.ts finds the person.
import {BACKDROP_TYPES, type Backdrop, type BackdropType, type EditDoc} from './types.ts';

export const BACKDROP_NAMES: Record<BackdropType, string> = {blur: 'Blur', grey: 'Black and white', dark: 'Dark', color: 'Color'};
export const BACKDROP_COLOR = '#FFE14D'; // when it has none of its own

// Where a composition finds the matte of a recording: its own file, beside the recording's under `src`.
export const matteKey = (src: string): string => 'matte:' + src;

// The same object when it is fine as it is, a corrected copy, or undefined when it names nothing Studio has.
export function readBackdrop(value: unknown): Backdrop | undefined {
  const {type, amount, color, ...rest} = (typeof value === 'string' ? {type: value} : value ?? {}) as Record<string, unknown>;
  const name = String(type).trim().toLowerCase();
  const known = BACKDROP_TYPES.find((one) => one === (name === 'colour' ? 'color' : name === 'gray' ? 'grey' : name));
  if (!known) return undefined;
  const n = typeof amount === 'string' && amount.trim() ? Number(amount) : amount;
  const strength = typeof n === 'number' && Number.isFinite(n) && n < 1 && known !== 'color' ? Math.max(0, n) : undefined;
  const paint = known === 'color' && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
  if (typeof value === 'object' && type === known && amount === strength && color === paint && !Object.keys(rest).length) return value as Backdrop;
  return {type: known, ...(strength === undefined ? {} : {amount: strength}), ...(paint ? {color: paint} : {})};
}

export function setBackdrop(edit: EditDoc, backdrop: Backdrop | undefined, id: string): EditDoc {
  const next = backdrop && readBackdrop(backdrop);
  return {...edit, clips: edit.clips.map((clip) => {
    if (clip.id !== id) return clip;
    const {backdrop: _, ...rest} = clip;
    return next ? {...rest, backdrop: next} : rest;
  })};
}

// "blurred background" and so on, or 'own background'.
export const backdropWords = (backdrop?: Backdrop | null): string =>
  (backdrop ? {blur: 'blurred', grey: 'black and white', dark: 'dark', color: backdrop.color ?? BACKDROP_COLOR}[backdrop.type] : 'own') + ' background';
