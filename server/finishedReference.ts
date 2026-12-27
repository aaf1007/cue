import {type ReferencePattern} from '../shared/referencePattern.ts';
import {spawn} from 'node:child_process';
import type {ClipEffects, Effect, LookType, Transition} from '../shared/types.ts';
import type {CaptionLayout} from './referenceCaption.ts';
import {estimateMove, motionInterval, side} from './referenceMotion.ts';
import {measuredTransitions, regions} from './referenceTransitions.ts';

// Measure the flattened video, never its metadata, soundtrack or subtitle tracks.
// Keep coarse regions and every third luminance thumbnail during analysis.
const stride = side * side * 3;
const maxSamples = 9000;

type Frame = {
  brightness: number; chroma: number; warmth: number; change: number; changedArea: number;
  regions: Uint8Array;
};
type MeasuredShot = {
  fromFrame: number; frames: number; effects?: ClipEffects; transition?: Transition;
  brightness: number; chroma: number; warmth: number; motion: number;
};
export type FinishedReference = {kind: 'file'; fps: number; shots: MeasuredShot[]; caption?: CaptionLayout; title?: CaptionLayout; textUnavailable?:true};

function measure(rgb: Buffer, previous?: Buffer, luma?: Uint8Array): Frame {
  let brightness = 0, chroma = 0, warmth = 0, change = 0, changedArea = 0;
  for (let i = 0; i < stride; i += 3) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    const pixel = .2126 * r + .7152 * g + .0722 * b;
    brightness += pixel;
    if (luma) luma[i / 3] = Math.round(pixel);
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
    warmth += r - b;
    if (previous) {
      const delta = Math.abs(r - previous[i]) + Math.abs(g - previous[i + 1]) + Math.abs(b - previous[i + 2]);
      change += delta / 3;
      if (delta > 36) changedArea++;
    }
  }
  const pixels = side * side;
  return {brightness:brightness / pixels, chroma:chroma / pixels, warmth:warmth / pixels,
    change:change / pixels, changedArea:changedArea / pixels, regions:regions(rgb)};
}

function boundaries(frames: Frame[], fps: number): number[] {
  const cuts = [0];
  const gap = Math.max(1, Math.round(.15 * fps));
  for (let i = gap; i <= frames.length - gap; i++) {
    const {change, changedArea} = frames[i];
    // Look for a spatially broad spike against nearby movement. Compare two
    // frames either side so duplicated samples of lower-FPS footage don't
    // turn steady motion into apparent jump cuts.
    const motion = Math.max(frames[i - 2]?.change ?? 0, frames[i - 1].change,
      frames[i + 1]?.change ?? 0, frames[i + 2]?.change ?? 0);
    if (changedArea < .25 || change < 17 || change < 2.25 * motion) continue;
    const last = cuts.at(-1)!;
    if (i - last >= gap) cuts.push(i);
    else {
      // A short flash that returns to the same scene is one effect, not two cuts.
      const before = frames[last - 1], after = frames[i];
      if (Math.abs(before.brightness - after.brightness) < 8 && Math.abs(before.chroma - after.chroma) < 8 &&
          Math.abs(before.warmth - after.warmth) < 12) cuts.pop();
      else if (change > frames[last].change) cuts[cuts.length - 1] = i;
    }
  }
  cuts.push(frames.length);
  return cuts;
}

// These are approximations to the observed colour, not recovered filter settings.
// A neutral or nearly black/white shot gives too little evidence to replace a grade.
function approximateLook({brightness, chroma, warmth}: MeasuredShot): Effect<LookType> | undefined {
  if (brightness < 6 || brightness > 94) return;
  if (chroma <= 2) return {type:'mono'};
  if (Math.abs(warmth) >= 9) return {type:warmth > 0 ? 'warm' : 'cool', amount:Math.min(.85, Math.abs(warmth) / 40)};
  if (chroma >= 36) return {type:'vivid', amount:.5};
}

function describe(frames: Frame[], images: Uint8Array[], from: number, to: number): MeasuredShot {
  let light = 0, chroma = 0, warmth = 0, motion = 0;
  for (let i = from; i < to; i++) {
    const frame = frames[i];
    light += frame.brightness;
    chroma += frame.chroma;
    warmth += frame.warmth;
    if (i > from) motion += frame.change;
  }
  const count = to - from;
  const percent = (sum: number) => Math.round(100 * sum / (255 * count));
  const shot: MeasuredShot = {fromFrame:from, frames:count, brightness:percent(light),
    chroma:percent(chroma), warmth:percent(warmth), motion:percent(motion)};
  const look = approximateLook(shot);
  const move = estimateMove(images, from, to);
  if (look || move) shot.effects = {...(look && {look}), ...(move && {move})};
  return shot;
}

type Input = {file: string; duration: number; signal: AbortSignal};

export async function analyzeFinishedVideo({file, duration, signal}: Input): Promise<FinishedReference> {
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Missing video duration.');
  // Keep short-form timing precise and bound the number of samples for longer files.
  const fps = Math.min(30, maxSamples / duration);
  const child = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '2', '-filter_threads', '1',
    '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', 'fps=' + fps + ':start_time=0:round=near:eof_action=pass,scale=' + side + ':' + side + ':flags=area',
    '-frames:v', String(maxSamples), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
  {stdio:['ignore','pipe','ignore'], signal, timeout:120000, killSignal:'SIGKILL'});
  const finished = new Promise<number | null>(resolve => {
    child.on('error', () => resolve(null));
    child.once('close', code => resolve(code));
  });
  let tail = Buffer.alloc(0);
  let previous: Buffer | undefined;
  const frames: Frame[] = [];
  const images: Uint8Array[] = [];
  for await (const data of child.stdout) {
    const bytes = tail.length ? Buffer.concat([tail, data]) : data as Buffer;
    let offset = 0;
    while (offset + stride <= bytes.length) {
      const frame = bytes.subarray(offset, offset + stride);
      const luma = frames.length % motionInterval === 0 ? new Uint8Array(side * side) : undefined;
      if (luma) images.push(luma);
      frames.push(measure(frame, previous, luma));
      previous = frame;
      offset += stride;
    }
    tail = Buffer.from(bytes.subarray(offset));
  }
  const code = await finished;
  signal.throwIfAborted();
  if (code !== 0 || tail.length || !frames.length) throw new Error('Cannot analyze this video.');
  const hard = boundaries(frames, fps);
  const transitions = measuredTransitions(frames, fps, hard);
  const cuts = [...new Set([...hard, ...transitions.keys()])].sort((a,b) => a - b);
  const shots = cuts.slice(1).map((end, index) => {
    const from = cuts[index];
    const transition = transitions.get(from);
    if (!transition) return describe(frames, images, from, end);
    // Include the incoming blend in the shot's length, but measure the new
    // image only after the previous shot and any black/white dip have gone.
    const start = Math.min(end - 1, from + Math.round(transition.dur * fps));
    return {...describe(frames, images, start, end), fromFrame:from, frames:end - from, transition};
  });
  return {kind:'file', fps, shots};
}

// Represent the beginning, middle and end. With few cuts, take multiple
// moments within a shot to show changes to typography and composition.
export function sampleTimes({shots, fps}: FinishedReference): number[] {
  const count = Math.min(6, shots.length);
  const times = new Set<number>();
  for (let i = 0; i < count; i++) {
    const shot = shots[Math.round(i * (shots.length - 1) / Math.max(1, count - 1))];
    const skip = Math.min(shot.frames - 1, Math.round((shot.transition?.dur ?? 0) * fps));
    const samples = Math.min(shot.frames - skip, Math.floor(6 / count));
    for (let j = 0; j < samples; j++) {
      const offset = skip + Math.floor((j + .5) * (shot.frames - skip) / samples);
      times.add((shot.fromFrame + offset) / fps);
    }
  }
  return [...times];
}

export function describeReference({fps, shots, caption, title, textUnavailable}: ReferencePattern & {textUnavailable?: true}) {
  const lengths = shots.map(shot => shot.frames).sort((a, b) => a - b);
  const seconds = (frames: number) => Number((frames / fps).toFixed(2));
  const middle = (lengths.length - 1) / 2;
  const looks = shots.flatMap(shot => shot.effects?.look ? [shot.effects.look.type] : []);
  const moves = shots.flatMap(shot => shot.effects?.move ? [shot.effects.move.type] : []);
  const transitions = shots.flatMap(shot => shot.transition ? [shot.transition.type] : []);
  return {
    ...(textUnavailable ? {textUnavailable} : {}),
    shots:shots.length, seconds:seconds(lengths.reduce((sum, length) => sum + length, 0)),
    medianSeconds:seconds((lengths[Math.floor(middle)] + lengths[Math.ceil(middle)]) / 2),
    looks:[...new Set(looks)], moves:moves.length ? [...new Set(moves)] : undefined,
    transitions:transitions.length ? [...new Set(transitions)] : undefined, captionY:caption?.y, titleY:title?.y,
  };
}
