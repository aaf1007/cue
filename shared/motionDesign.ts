// The reusable part of a drawing is self-contained. A new interpretation of these units,
// clocks or defaults needs a new version. A saved cut never looks up a preset by name.
import type {TextItem} from './types.ts';

export type PathCommand =
  | ['M' | 'L', number, number]
  | ['Q', number, number, number, number]
  | ['C', number, number, number, number, number, number];
export type MotionKey = {
  at: number; // 0..1 of the drawing's time
  draw: number; // 0..1 of the stroke, from its start
  opacity?: number; // default 1
  x?: number; y?: number; // offset in selected line widths and heights, default 0
  ease?: 'linear' | 'in' | 'out' | 'inOut'; // toward the next key, default linear
};
export type MotionLayer = {
  path: PathCommand[]; // (0,0) to (1,1) covers the selected words on each rendered line
  color: string;
  width: number; // composition pixels
  keys: MotionKey[];
};
export type MotionDesign = {
  version: 1;
  timing:
    | {relativeTo: 'clip' | 'caption'; offset: number; duration: number} // seconds from the start
    | {relativeTo: 'words'; offset: number; tail: number}; // first word + offset through last word + tail
  layers: MotionLayer[]; // back to front
};

// Only this instance belongs to the caption. A style copies design alone.
export type CaptionMotion = {
  design: MotionDesign;
  anchor: {first: number; count: number; fingerprint: number};
  split?: {clip: number; caption: number; origin?: number}; // elapsed frames and the original caption identity
};

export class MotionError extends Error {}
export const MAX_MOTION_SECONDS = 8;
export const MAX_ANCHOR_WORDS = 12;
const MAX_LAYERS = 6;
const MAX_COMMANDS = 32;
export const MAX_COMMANDS_PER_FRAME = MAX_LAYERS * MAX_COMMANDS * MAX_ANCHOR_WORDS;

function reject(where: string, why: string): never {
  throw new MotionError(`Motion ${where} ${why}.`);
}

function fields(value: unknown, where: string, allowed: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) reject(where, 'needs an object');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) reject(where, 'has an unsupported field');
}

function list(value: unknown, where: string, min: number, max: number): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) reject(where, `needs ${min} to ${max} entries`);
  const keys = Object.keys(value);
  if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) reject(where, 'has missing entries or unsupported fields');
}

function bounded(value: unknown, where: string, min: number, max: number, unit: 'integer' | 'decimal' = 'decimal'): asserts value is number {
  const integer = unit === 'integer';
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    reject(where, `needs ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  }
}

function validateLayer(layer: unknown, where: string): void {
  fields(layer, where, ['path', 'color', 'width', 'keys']);
  if (typeof layer.color !== 'string' || !/^#[a-f\d]{6}$/i.test(layer.color)) reject(where, 'needs a #RRGGBB color');
  bounded(layer.width, `${where} width`, 0.25, 32);
  list(layer.path, `${where} path`, 2, MAX_COMMANDS);
  for (const [index, command] of layer.path.entries()) {
    const path = `${where} path[${index}]`;
    list(command, path, 3, 7);
    const op = command[0];
    if (index === 0 ? op !== 'M' : op !== 'L' && op !== 'C' && op !== 'Q') reject(path, 'must start with M and continue with L, Q or C');
    if (command.length !== (op === 'C' ? 7 : op === 'Q' ? 5 : 3)) reject(path, 'has the wrong number of points');
    for (const coord of command.slice(1)) bounded(coord, `${path} coordinate`, -2, 3);
  }
  list(layer.keys, `${where} keys`, 2, 16);
  let last = -1;
  for (const [index, key] of layer.keys.entries()) {
    const name = `${where} keys[${index}]`;
    fields(key, name, ['at', 'draw', 'opacity', 'x', 'y', 'ease']);
    bounded(key.at, `${name} at`, 0, 1);
    if (key.at <= last || (!index && key.at !== 0)) reject(name, 'must start at 0 and increase strictly');
    last = key.at;
    bounded(key.draw, `${name} draw`, 0, 1);
    if ('opacity' in key) bounded(key.opacity, `${name} opacity`, 0, 1);
    for (const axis of ['x', 'y']) if (axis in key) bounded(key[axis], `${name} ${axis}`, -2, 2);
    if ('ease' in key && !['linear', 'in', 'out', 'inOut'].some(ease => key.ease === ease)) reject(name, 'needs a supported ease');
  }
  if (last !== 1) reject(where, 'keys must end at 1');
}

export function validateMotionDesign(value: unknown): asserts value is MotionDesign {
  fields(value, 'design', ['version', 'timing', 'layers']);
  if (value.version !== 1) reject('version', 'is unsupported. Choose a version 1 drawing');
  const timing = value.timing;
  fields(timing, 'timing', ['relativeTo', 'offset', 'duration', 'tail']);
  if (timing.relativeTo === 'words') {
    if ('duration' in timing) reject('word timing', 'uses tail in seconds');
    bounded(timing.tail, 'timing tail', 0, MAX_MOTION_SECONDS);
  } else {
    if (timing.relativeTo !== 'clip' && timing.relativeTo !== 'caption') reject('timing relativeTo', 'must be words, clip or caption');
    if ('tail' in timing) reject('clip or caption timing', 'uses duration in seconds');
    bounded(timing.duration, 'timing duration', 0.01, MAX_MOTION_SECONDS);
  }
  bounded(timing.offset, 'timing offset', -MAX_MOTION_SECONDS, 3600);
  list(value.layers, 'layers', 1, MAX_LAYERS);
  for (const [index, layer] of value.layers.entries()) validateLayer(layer, `layer ${index + 1}`);
}

// Saving a cut must still work while the creator repairs a missing word. Resolve that link
// separately before accepting a new effect or exporting the cut.
export function validateCaptionMotion(item: TextItem): void {
  const value = item.originalMotion;
  if (value === undefined) return;
  if (item.kind !== 'caption') reject('target', 'must be a caption');
  fields(value, 'binding', ['anchor', 'split', 'design']);
  validateMotionDesign(value.design);
  fields(value.anchor, 'anchor', ['first', 'count', 'fingerprint']);
  bounded(value.anchor.first, 'anchor first', 0, 1023, 'integer');
  bounded(value.anchor.count, 'anchor count', 1, MAX_ANCHOR_WORDS, 'integer');
  bounded(value.anchor.fingerprint, 'anchor fingerprint', 0, Number.MAX_SAFE_INTEGER, 'integer');
  if ('split' in value) {
    fields(value.split, 'split', ['clip', 'caption', 'origin']);
    if ('origin' in value.split) bounded(value.split.origin, 'split origin', 0, 0xffffffff, 'integer');
    for (const clock of ['clip', 'caption'] as const) bounded(value.split[clock], `split ${clock}`, 0, 1e9, 'integer');
  }
}
