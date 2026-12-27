// Effects on a shot: what there is, what edit.json may say about them, and the edits that set them. How each one looks is in
// remotion/effectLook.ts.
import {LOOK_TYPES, MOVE_TYPES, OVER_TYPES, type Clip, type ClipEffects, type EditDoc, type Effect, type LookType, type MoveType, type OverType} from './types.ts';

export const LOOK_NAMES: Record<LookType, string> = {
  warm: 'Warm', golden: 'Golden hour', cool: 'Cool', night: 'Night', vivid: 'Vivid', faded: 'Faded', film: 'Film', retro: 'Retro', mono: 'Mono', noir: 'Noir',
};
export const MOVE_NAMES: Record<MoveType, string> = {
  'push-in': 'Push in', 'pull-out': 'Pull out', 'pan-left': 'Pan left', 'pan-right': 'Pan right', 'pan-up': 'Tilt up', 'pan-down': 'Tilt down',
  handheld: 'Handheld', shake: 'Shake', pulse: 'Pulse', 'zoom-hit': 'Zoom hit', 'jump-in': 'Jump in',
};
export const OVER_NAMES: Record<OverType, string> = {
  grain: 'Grain', dust: 'Dust', 'light-leak': 'Light leak', vignette: 'Vignette', scanlines: 'Scan lines', camcorder: 'Camcorder', bars: 'Cinema bars', round: 'Rounded',
};

// Several at once, to start from.
export const RECIPES: readonly {name: string; effects: ClipEffects}[] = [
  {name: 'Old film', effects: {look: {type: 'film'}, move: {type: 'handheld', amount: 0.5}, over: [{type: 'dust'}, {type: 'grain', amount: 0.8}, {type: 'vignette', amount: 0.7}]}},
  {name: 'Home video', effects: {look: {type: 'retro'}, over: [{type: 'scanlines', amount: 0.7}, {type: 'camcorder'}]}},
  {name: 'Cinema', effects: {look: {type: 'cool', amount: 0.6}, move: {type: 'push-in', amount: 0.6}, over: [{type: 'vignette', amount: 0.5}, {type: 'bars'}]}},
  {name: 'Sunset', effects: {look: {type: 'golden'}, over: [{type: 'light-leak', amount: 0.8}]}},
  {name: 'Night out', effects: {look: {type: 'night'}, move: {type: 'handheld', amount: 0.8}, over: [{type: 'grain', amount: 0.6}]}},
  {name: 'Hype', effects: {look: {type: 'vivid'}, move: {type: 'pulse'}}},
];

export const amountOf = ({amount}: {amount?: number}): number => amount ?? 1;

// The renderer and finished-video matching use the same framing at each
// point in a smooth camera move. Translation is a fraction of the picture.
export const SMOOTH_MOVES = ['push-in', 'pull-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down'] as const;
export function smoothMoveAt(type: typeof SMOOTH_MOVES[number], amount: number, progress: number) {
  const travel = .16 * amount;
  const pan = .97 * travel * (progress - .5);
  return {
    scale: 1 + travel * (type === 'push-in' ? progress : type === 'pull-out' ? 1 - progress : 1),
    x: type === 'pan-left' ? pan : type === 'pan-right' ? -pan : 0,
    y: type === 'pan-up' ? pan : type === 'pan-down' ? -pan : 0,
    turn: 0,
  };
}

// ---------- reading them ----------
function readEffect<Type extends string>(value: unknown, types: readonly Type[]): Effect<Type> | undefined {
  const {type, amount} = (typeof value === 'string' ? {type: value} : value ?? {}) as {type?: unknown; amount?: unknown};
  const name = String(type).trim().toLowerCase().replace(/[\s_]+/g, '-');
  const known = types.find((one) => one === name);
  if (!known) return undefined;
  const n = typeof amount === 'string' && amount.trim() ? Number(amount) : amount;
  const strength = typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
  const read: Effect<Type> = strength === undefined || strength === 1 ? {type: known} : {type: known, amount: strength};
  return typeof value === 'object' && type === known && (amount === strength || (amount === 1 && strength === 1)) ? (value as Effect<Type>) : read;
}

// The same object when it is fine as it is, a corrected copy, or undefined when it names no effect Studio has.
export function readEffects(value: unknown): ClipEffects | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const {look, move, over} = value as {look?: unknown; move?: unknown; over?: unknown};
  const list = over == null ? [] : Array.isArray(over) ? over : [over];
  const seen = new Set<OverType>();
  const onTop = list.flatMap((one) => {
    const read = readEffect(one, OVER_TYPES);
    if (!read || seen.has(read.type)) return [];
    seen.add(read.type);
    return [read];
  });
  const read = {look: look == null ? undefined : readEffect(look, LOOK_TYPES), move: move == null ? undefined : readEffect(move, MOVE_TYPES)};
  const same = read.look === (look ?? undefined) && read.move === (move ?? undefined) && (over == null || (over as unknown[]).length === onTop.length && onTop.every((one, i) => one === (over as unknown[])[i]))
    && look !== null && move !== null && over !== null && (over === undefined || onTop.length > 0);
  if (!read.look && !read.move && !onTop.length) return undefined;
  if (same) return value as ClipEffects;
  return {...(read.look ? {look: read.look} : {}), ...(read.move ? {move: read.move} : {}), ...(onTop.length ? {over: onTop} : {})};
}

// ---------- edits ----------
const withEffects = ({effects: _, ...clip}: Clip, effects: ClipEffects | undefined): Clip => (effects ? {...clip, effects} : clip);
export const sameEffects = (a?: ClipEffects, b?: ClipEffects): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// These become the effects of one shot, or of every shot in the video.
export function setEffects(edit: EditDoc, effects: ClipEffects | undefined, id?: string): EditDoc {
  const next = effects && readEffects(effects);
  let changed = false;
  const clips = edit.clips.map((clip) => {
    if ((id !== undefined && clip.id !== id) || sameEffects(clip.effects, next)) return clip;
    changed = true;
    return withEffects(clip, next);
  });
  return changed ? {...edit, clips} : edit;
}

export type EffectKind = 'look' | 'move' | 'over';
// One more, or the same one gone: a shot has one look and one move, and any number on top, in the order they are drawn.
export function toggleEffect(effects: ClipEffects | undefined, kind: EffectKind, type: string): ClipEffects | undefined {
  const now = effects ?? {};
  if (kind === 'over') {
    const over = now.over ?? [];
    const has = over.some((one) => one.type === type);
    const next = has ? over.filter((one) => one.type !== type) : [...over, {type: type as OverType}].sort((a, b) => OVER_TYPES.indexOf(a.type) - OVER_TYPES.indexOf(b.type));
    return readEffects({...now, over: next});
  }
  return readEffects({...now, [kind]: now[kind]?.type === type ? undefined : {type}});
}
export function setAmount(effects: ClipEffects, kind: EffectKind, type: string, amount: number): ClipEffects | undefined {
  const strength = Math.min(1, Math.max(0, Math.round(amount * 100) / 100));
  const change = <T extends {type: string}>(one: T): T => (one.type === type ? {type: one.type, ...(strength === 1 ? {} : {amount: strength})} as unknown as T : one);
  return readEffects(kind === 'over' ? {...effects, over: effects.over?.map(change)} : {...effects, [kind]: effects[kind] && change(effects[kind]!)});
}

// "Golden hour, push in, grain", or '' for none.
export const effectWords = ({look, move, over}: ClipEffects = {}): string =>
  [look && LOOK_NAMES[look.type], move && MOVE_NAMES[move.type], ...(over ?? []).map(({type}) => OVER_NAMES[type])].filter(Boolean).join(', ');
