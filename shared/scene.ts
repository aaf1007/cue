import {isPictureSrc} from './cards.ts';
import {FONT_NAMES} from './types.ts';

// A saved choice describes a renderer. Running it still needs the installed
// revision and a fresh review of the inputs for this project.
export type EnginePin = {skill:string; pin:string; id:string; version:string; digest:string};
export type ShotRendering = {
  by: 'cue' | EnginePin;
  preference?: 'cue' | EnginePin;
  automatic?: 'cue' | EnginePin;
  candidate?: EnginePin;
  seed?: number;
  kit?: {brand?:string; copy?:string; accent?:string; logo?:string; pictures?:string[]};
  mode: 'auto' | 'prefer';
  index: number;
  count: number;
  launch?: boolean;
  sketch?: 'route' | 'waveform';
  overlay?: boolean;
};

// Output frames, relative to the attached clip when present. Layers draw back to front
// on a fixed design canvas, so resizing a preview never changes layout or animation.
export type MotionScene = {
  version: 1;
  id: string;
  name: string;
  from: number;
  frames: number;
  clip?: string;
  width?: number;
  height?: number;
  background?: string;
  locked?: boolean;
  seed?: number;
  params?: Record<string, number>;
  source?: string; // Original procedural input. Playback only reads the compiled layers.
  rendering?: ShotRendering;
  layers: SceneLayer[];
};

export type ScenePose = {
  x: number;
  y: number;
  scale: number;
  scaleX: number;
  scaleY: number;
  rotate: number;
  opacity: number;
  draw: number;
};

export type SceneKey = Partial<ScenePose> & {
  at: number; // fraction of the scene, from its first through last visible frame
  easing?: 'linear' | 'in' | 'out' | 'inOut'; // toward the next key
};

export type SceneGradient = {
  type: 'linear' | 'radial';
  colors: string[];
  angle?: number; // clockwise degrees from left to right, for linear fills
};

export type SceneLayer = Partial<ScenePose> & {
  id: string;
  name?: string;
  hidden?: boolean;
  locked?: boolean;
  fill?: string;
  gradient?: SceneGradient;
  stroke?: string;
  strokeWidth?: number;
  mask?: string; // SVG clipping path in the layer's local coordinates
  keys?: SceneKey[];
  samples?: Partial<Record<keyof ScenePose, number[]>>; // compiled time expressions
} & (
  | {type: 'circle'; r: number}
  | {type: 'rect'; width: number; height: number; rx?: number}
  | {type: 'path'; d: string}
  | {type: 'text'; text: string; size: number; font?: string; weight?: number; spacing?: number}
  | {type: 'image'; src: string; width: number; height: number}
  | {type: 'logo'; size: number}
  | {type: 'group'; layers: SceneLayer[]}
);

export const sceneProgramGuide = `Draw layers back to front. Each needs type and a unique id (letters, digits, dash, colon, underscore or dot, starting with a letter or digit). Optional name, fill, stroke (hex or none), strokeWidth and mask (local SVG clipping path).
Layer types and properties: circle r, rect width height rx?, path d, text text size font? weight? spacing?, image src width height (listed project picture only), logo size (Cue glyph), group layers.
Shapes, text and logos can use "gradient":{"type":"linear","colors":["#ffba61","#a42e77"],"angle":90} with 2 to 8 evenly spaced hex colors. Measure the angle clockwise. Zero runs left to right and 90 runs top to bottom. Use type "radial" for center-to-edge shading. Keep fill as the solid fallback. Use one gradient for smooth shading instead of stacking thin shapes.
Motion fields: x y scale scaleX scaleY rotate (degrees) opacity draw (fraction of stroke revealed). Set keys:[{"at":0,"scale":0.5,"easing":"out"},{"at":1,"scale":1}]. Times run 0..1. Easing toward the next key is linear, in, out or inOut.
Keep scale between 0 and 64, scaleX and scaleY between -64 and 64. Size shapes in design pixels before applying small scale changes.
Use repeat:1..128 and formulas in numeric fields with i (copy index from 0), n (count), w,h, pi, named numeric params, + - * / %, sin cos sqrt abs min max clamp(x,lo,hi) lerp(a,b,u) rand(i) seeded by the scene. Use {formula} in SVG coordinates. In motion fields, t animates from 0 to 1 in place of keys. Limit total timed values to 32768 per scene.
Example layer: {"id":"spark","type":"circle","r":8,"fill":"#ff7744","repeat":12,"x":"w/2+230*cos(2*pi*(i/n+t))","y":"h/2+130*sin(2*pi*(i/n+t))"}.`;

export class SceneError extends Error {}

const motionBounds: Record<keyof ScenePose, readonly [number, number]> = {
  x: [-32768, 32768], y: [-32768, 32768], rotate: [-36000, 36000],
  scale: [0, 64], scaleX: [-64, 64], scaleY: [-64, 64], opacity: [0, 1], draw: [0, 1],
};
const channels = Object.keys(motionBounds) as (keyof ScenePose)[];
const basePose: ScenePose = {x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, opacity: 1, draw: 1};
const shapeFields: Record<SceneLayer['type'], string[]> = {
  circle: ['r'], rect: ['width', 'height', 'rx'], path: ['d'],
  text: ['text', 'size', 'font', 'weight', 'spacing'], image: ['src', 'width', 'height'], logo: ['size'], group: ['layers'],
};

function reject(message: string): never {
  throw new SceneError(message);
}

function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) reject('Expected an object.');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) reject(`Unsupported field "${key.slice(0, 48)}".`);
}

function list(value: unknown, min: number, max: number): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max || Object.keys(value).length !== value.length) {
    reject(`Expected ${min} to ${max} entries.`);
  }
}

function number(value: unknown, key: string, min: number, max: number, integer = false): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    reject(`${key} needs ${integer ? 'an integer' : 'a number'} from ${min} to ${max}.`);
  }
}

function label(value: unknown, key: string, length = 128): asserts value is string {
  if (typeof value !== 'string' || value.length > length || !value.trim() || /[\u0000-\u001f]/.test(value)) {
    reject(`${key} needs 1 to ${length} characters.`);
  }
}

function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,95}$/i.test(value)) reject('Expected a short, stable ID.');
}

function color(value: unknown): void {
  if (typeof value !== 'string' || !/^(?:none|transparent|#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8}))$/i.test(value)) {
    reject('Use a hex color, transparent or none.');
  }
}

export function validateGradient(value: unknown): SceneGradient {
  fields(value, ['type', 'colors', 'angle']);
  if (value.type !== 'linear' && value.type !== 'radial') reject('Choose a linear or radial gradient.');
  list(value.colors, 2, 8);
  for (const stop of value.colors) {
    if (typeof stop !== 'string' || !stop.startsWith('#')) reject('Use hex colors for gradient stops.');
    color(stop);
  }
  if ('angle' in value) number(value.angle, 'Gradient angle', -36000, 36000);
  return value as SceneGradient;
}

export function solidFill(layer: SceneLayer, fill: string): SceneLayer {
  const {gradient, ...rest} = layer;
  return {...rest, fill};
}

// Parse path data rather than admitting arbitrary SVG or URLs. Check complete
// commands, including repeated coordinate tuples and the two flags on an arc.
function path(value: unknown): number {
  if (typeof value !== 'string' || value.length > 8192 || !value.trim()) reject('Path needs 1 to 8192 characters.');
  const sizes: Record<string, number> = {M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0};
  const token = /\s*(?:,\s*)?([MLHVCSQTAZ]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/iy;
  let command = '';
  let count = 0;
  let index = 0;
  const data = value.trim();
  while (index < data.length) {
    token.lastIndex = index;
    const part = token.exec(data);
    if (!part) reject('Invalid SVG path token.');
    const text = part[1].toUpperCase();
    const comma = part[0].includes(',');
    if (Object.hasOwn(sizes, text)) {
      if (comma || (!command && text !== 'M') || (sizes[command] && (!count || count % sizes[command]))) reject('Incomplete SVG path command.');
      command = text;
      count = 0;
    } else {
      const size = sizes[command];
      if (!size || (!count && comma)) reject('Expected an SVG path command.');
      const coordinate = count % size;
      if (command === 'A' && (coordinate === 3 || coordinate === 4) && !/^[01]$/.test(text)) reject('Invalid arc flag.');
      number(Number(text), 'Path coordinate', command === 'A' && coordinate <= 1 ? 0 : -32768, 32768);
      count++;
    }
    index = token.lastIndex;
  }
  if (sizes[command] && (!count || count % sizes[command])) reject('Incomplete SVG path command.');
  return value.length;
}

type Budget = {ids: Set<string>; samples: number; paths: number};

function pose(value: Record<string, unknown>): void {
  for (const key of channels) if (key in value) number(value[key], key, ...motionBounds[key]);
}

function animation(layer: Record<string, unknown>, budget: Budget): void {
  pose(layer);
  const keyed = new Set<string>();
  if ('keys' in layer) {
    list(layer.keys, 1, 256);
    let last = -1;
    for (const key of layer.keys) {
      fields(key, ['at', 'easing', ...channels]);
      number(key.at, 'Key time', 0, 1);
      if (key.at <= last) reject('Key times must increase.');
      last = key.at;
      if ('easing' in key && !['linear', 'in', 'out', 'inOut'].some(easing => key.easing === easing)) reject('Unknown easing.');
      pose(key);
      for (const channel of channels) if (channel in key) keyed.add(channel);
    }
    budget.samples += layer.keys.length;
  }
  if ('samples' in layer) {
    fields(layer.samples, channels);
    for (const channel of channels) {
      const samples = layer.samples[channel];
      if (!(channel in layer.samples)) continue;
      if (keyed.has(channel)) reject(`${channel} cannot have both keyframes and a formula.`);
      list(samples, 1, 900);
      budget.samples += samples.length;
      for (const sample of samples) number(sample, channel, ...motionBounds[channel]);
    }
  }
  if (budget.samples > 32768) reject('Too many animation samples.');
}

function layers(value: unknown, budget: Budget, depth = 1): void {
  if (depth > 6) reject('Groups can nest at most six levels deep.');
  list(value, 1, 256);
  for (const layer of value) {
    const type = (layer as SceneLayer | null)?.type;
    if (!type || typeof type !== 'string' || !Object.hasOwn(shapeFields, type)) reject('Unknown layer type.');
    fields(layer, ['id', 'type', 'name', 'hidden', 'locked', 'fill', 'gradient', 'stroke', 'strokeWidth', 'mask', 'keys', 'samples',
      ...channels, ...shapeFields[type]]);
    identifier(layer.id);
    if (budget.ids.has(layer.id)) reject(`Duplicate layer "${layer.id}".`);
    budget.ids.add(layer.id);
    if (budget.ids.size > 256) reject('Use at most 256 layers including groups.');
    if ('name' in layer) label(layer.name, 'Layer name');
    for (const flag of ['hidden', 'locked']) if (flag in layer && typeof layer[flag] !== 'boolean') reject(`Invalid ${flag}.`);
    for (const paint of ['fill', 'stroke']) if (paint in layer) color(layer[paint]);
    if ('gradient' in layer) {
      if (type === 'image' || type === 'group') reject('Choose a shape, text or logo layer for a gradient.');
      validateGradient(layer.gradient);
    }
    if ('strokeWidth' in layer) number(layer.strokeWidth, 'Stroke width', 0, 2048);
    if ('mask' in layer) budget.paths += path(layer.mask);
    animation(layer, budget);
    switch (type) {
      case 'circle':
        number(layer.r, 'Radius', 0.01, 16384);
        break;
      case 'rect':
      case 'image':
        number(layer.width, 'Width', 0.01, 32768);
        number(layer.height, 'Height', 0.01, 32768);
        if (type === 'rect' && 'rx' in layer) number(layer.rx, 'Corner radius', 0, 16384);
        if (type === 'image' && !isPictureSrc(layer.src)) reject('Use a picture imported into this project.');
        break;
      case 'path':
        budget.paths += path(layer.d);
        break;
      case 'text':
        label(layer.text, 'Text', 1024);
        if ('font' in layer && !FONT_NAMES.some(font => layer.font === font)) reject('Use a bundled font.');
        if ('weight' in layer) number(layer.weight, 'Font weight', 100, 900, true);
        if ('spacing' in layer) number(layer.spacing, 'Letter spacing', -500, 500);
        number(layer.size, 'Text size', 1, 4096);
        break;
      case 'logo':
        number(layer.size, 'Logo size', 1, 16384);
        break;
      case 'group':
        layers(layer.layers, budget, depth + 1);
    }
    if (budget.paths > 65536) reject('Too much path data.');
  }
}

function validateRendering(value:unknown):void {
  fields(value,['by','preference','automatic','candidate','kit','seed','mode','index','count','launch','sketch','overlay']);
  if ('seed' in value) number(value.seed,'Renderer seed',0,0xffffffff,true);
  if ('kit' in value) {
    fields(value.kit,['brand','copy','accent','logo','pictures']);
    const {brand,copy,accent,logo,pictures}=value.kit;
    if (brand!==undefined) label(brand,'Brand',64);
    if (copy!==undefined && (typeof copy!=='string' || copy.length>120 || /[\u0000-\u001f]/.test(copy))) reject('Invalid brand copy.');
    if (accent!==undefined && (typeof accent!=='string' || !/^#[a-f0-9]{6}$/i.test(accent))) reject('Invalid brand color.');
    if (logo!==undefined && !isPictureSrc(logo)) reject('Invalid brand mark.');
    if (pictures!==undefined) {
      list(pictures,0,6);
      if (!pictures.every(isPictureSrc)) reject('Invalid brand pictures.');
    }
  }
  number(value.count,'Shot count',1,128,true);
  number(value.index,'Shot position',0,value.count-1,true);
  if (value.mode!=='auto' && value.mode!=='prefer') reject('Unknown rendering mode.');
  if ('launch' in value && typeof value.launch!=='boolean') reject('Invalid launch setting.');
  if ('sketch' in value && value.sketch!=='route' && value.sketch!=='waveform') reject('Invalid local sketch.');
  if ('overlay' in value && typeof value.overlay!=='boolean') reject('Invalid overlay setting.');
  for (const name of ['by','preference','automatic','candidate']) {
    if (name!=='by' && !(name in value)) continue;
    const pin=value[name];
    if (pin==='cue' && name!=='candidate') continue;
    fields(pin,['skill','pin','id','version','digest']);
    if (typeof pin.skill!=='string' || !/^[\p{L}\p{N}-]{1,128}$/u.test(pin.skill) ||
      typeof pin.pin!=='string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pin.pin) ||
      typeof pin.id!=='string' || !/^[a-z][a-z0-9-]{0,63}$/.test(pin.id) ||
      typeof pin.version!=='string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(pin.version) ||
      typeof pin.digest!=='string' || !/^[a-f0-9]{64}$/.test(pin.digest)) reject('Invalid renderer version.');
  }
}

// The first engine previews kept the renderer only in the procedural
// source. A later append or reorder must not change those shot numbers.
export function shotRendering(scene:MotionScene):ShotRendering|undefined {
  if (scene.rendering || !scene.source) return scene.rendering;
  const recipe=JSON.parse(scene.source)?.engine;
  if (!recipe) return;
  const {id,version,digest,skill,pin,index,count,seed,brand,copy,accent,logo,pictures}=recipe;
  const legacy:ShotRendering={by:{id,version,digest,skill,pin},index,count,mode:'prefer',
    ...(seed!==undefined && {seed}),kit:{...(brand!==undefined && {brand,copy,accent}),...(logo && {logo}),
      ...(pictures && {pictures})}};
  try {
    validateRendering(legacy);
    return legacy;
  } catch (error) {
    if (!(error instanceof SceneError)) throw error;
  }
}

export function validateScene(value: unknown): MotionScene {
  fields(value, ['version', 'id', 'name', 'from', 'frames', 'clip', 'background', 'width', 'height', 'locked', 'seed', 'params', 'source', 'rendering', 'layers']);
  identifier(value.id);
  try {
    if (value.version !== 1) reject('Unknown scene version.');
    if ('rendering' in value) validateRendering(value.rendering);
    label(value.name, 'Scene name');
    if ('clip' in value) label(value.clip, 'Clip ID');
    if ('background' in value) color(value.background);
    if ('locked' in value && typeof value.locked !== 'boolean') reject('Invalid scene lock.');
    number(value.from, 'Start frame', 0, 10000000, true);
    number(value.frames, 'Duration', 1, 7200, true);
    if ('width' in value) number(value.width, 'Canvas width', 1, 8192, true);
    if ('height' in value) number(value.height, 'Canvas height', 1, 8192, true);
    if ('seed' in value) number(value.seed, 'Seed', 0, 0xffffffff, true);
    if ('params' in value) {
      if (!value.params || typeof value.params !== 'object' || Object.getPrototypeOf(value.params) !== Object.prototype) reject('Invalid parameters.');
      const entries = Object.entries(value.params);
      if (entries.length > 32) reject('Use at most 32 parameters.');
      for (const [name, amount] of entries) {
        if (!/^[a-z][a-z0-9_]{0,31}$/i.test(name) || ['i', 'n', 't', 'w', 'h', 'pi', 'seed', 'j', 'u'].includes(name)) reject('Invalid parameter name.');
        number(amount, name, -1000000, 1000000);
      }
    }
    if ('source' in value) {
      if (typeof value.source !== 'string' || value.source.length > 65536) reject('Invalid scene source.');
      try {
        const source = JSON.parse(value.source);
        if (!Array.isArray(source?.layers)) reject('Missing source layers.');
      } catch {
        reject('Invalid scene source.');
      }
    }
    layers(value.layers, {ids: new Set(), samples: 0, paths: 0});
    return value as MotionScene;
  } catch (error) {
    if (error instanceof SceneError) throw new SceneError(`Scene "${value.id}": ${error.message}`);
    throw error;
  }
}

export function sceneAssets(scene: MotionScene, options?: {visibleOnly?: boolean}): string[] {
  const assets = new Set<string>();
  function visit(layers: SceneLayer[]): void {
    for (const layer of layers) {
      if (options?.visibleOnly && layer.hidden) continue;
      if (layer.type === 'group') visit(layer.layers);
      if (layer.type === 'image') assets.add(layer.src);
    }
  }
  visit(scene.layers);
  return [...assets];
}

function ease(t: number, mode?: SceneKey['easing']): number {
  switch (mode) {
    case 'in': return t * t;
    case 'out': return t * (2 - t);
    case 'inOut': return t * t * (3 - 2 * t);
    default: return t;
  }
}

// Resolve each channel independently. Omitting opacity on a position key does
// not reset a fade, and seeking never depends on having played the last frame.
export function scenePose(layer: SceneLayer, progress: number): ScenePose {
  const t = Math.min(1, Math.max(0, progress));
  const result = {...basePose};
  for (const channel of channels) {
    const samples = layer.samples?.[channel];
    if (samples) {
      const index = t * (samples.length - 1);
      const left = Math.floor(index);
      result[channel] = samples[left] + (samples[Math.ceil(index)] - samples[left]) * (index - left);
      continue;
    }
    let start = 0;
    let value = layer[channel] ?? basePose[channel];
    let easing: SceneKey['easing'];
    for (const key of layer.keys ?? []) {
      const target = key[channel];
      if (target === undefined) continue;
      if (key.at > t) {
        value += (target - value) * ease((t - start) / (key.at - start), easing);
        break;
      }
      start = key.at;
      value = target;
      easing = key.easing;
    }
    result[channel] = value;
  }
  return result;
}

export function createOrbitScene({
  id = 'orbit', from = 0, frames = 90, clip, src, width = 1920, height = 1080,
}: {id?: string; from?: number; frames?: number; clip?: string; src?: string; width?: number; height?: number} = {}): MotionScene {
  const unit = Math.min(width, height);
  const size = unit * 0.22;
  const center = {x: width / 2, y: height / 2};
  const tracks: SceneLayer[] = [0, 1, 2].map(index => {
    const radius = unit * (0.25 + 0.053 * index);
    const angle = index * 120;
    return {
      id: `track-${index}`, type: 'group', ...center, scaleY: 0.58, rotate: angle,
      layers: [
        {id: `ring-${index}`, type: 'circle', r: radius, fill: 'none', stroke: '#b3e7ff', strokeWidth: unit * 0.002, opacity: 0.62},
        {id: `orbit-${index}`, type: 'group', keys: [{at: 0, rotate: angle}, {at: 1, rotate: angle + 360}],
          layers: [{id: `dot-${index}`, type: 'circle', x: radius, r: unit * 0.014, fill: ['#ff9961', '#e3ff85', '#70e9ff'][index]}]},
      ],
    };
  });
  const mark: SceneLayer = src ? {type: 'image', src, width: size, height: size, id: 'mark'} : {type: 'logo', size, id: 'mark'};
  return validateScene({
    version: 1, id, name: 'Orbital mark', from, frames, width, height, ...(clip ? {clip} : {background: '#10142c'}),
    layers: [...tracks, {...mark, ...center, fill: '#ffffff',
      keys: [{at: 0, scale: 0.65, easing: 'out'}, {at: 0.26, scale: 1.06, easing: 'inOut'}, {at: 0.45, scale: 1}]}],
  });
}

// Move the whole curve for a layer edit. Changing only its base value would
// have no visible effect if its first frame was already keyed or sampled.
export function moveLayer(layer: SceneLayer, channel: keyof ScenePose, value: number): SceneLayer {
  const delta = value - scenePose(layer, 0)[channel];
  const samples = layer.samples?.[channel];
  if (samples) return {...layer, samples: {...layer.samples, [channel]: samples.map(sample => sample + delta)}};
  const next = {...layer, [channel]: value};
  if (layer.keys) next.keys = layer.keys.map(key => key[channel] === undefined ? key : {...key, [channel]: key[channel] + delta});
  return next;
}
