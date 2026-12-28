import {type ReferencePattern} from '../shared/referencePattern.ts';
import {spawn} from 'node:child_process';
import type {Effect, LookType} from '../shared/types.ts';
import {validateStarts, type MeasuredReference, type Storyboard, type StoryboardShot} from '../shared/storyboard.ts';
import {referenceText, type CaptionLayout} from './referenceCaption.ts';
import {estimateCamera, motionInterval, side} from './referenceMotion.ts';
import {boundaries, spatialChange, type Frame} from './referenceCuts.ts';
import {measuredTransitions, regions} from './referenceTransitions.ts';
import {composition, trackedSubjects, type Composition} from './referenceSubjects.ts';
import {referenceAudio} from './referenceAudio.ts';

// Discard all pixels and audio samples before returning measurements.
const stride = side * side * 3;
const maxSamples = 9000;

type FileDetails = {kind:'file'; caption?:CaptionLayout; title?:CaptionLayout; textUnavailable?:true};
export type FinishedReference = FileDetails & MeasuredReference;
export type AnalyzedReference = FileDetails & Storyboard;

// A pan can move many pixels while conserving almost all of the colors.
// Compare 8 bins per channel without retaining the source histograms.
const bin = (rgb: Buffer, i: number): number =>
  ((rgb[i] >> 5) << 6) | ((rgb[i + 1] >> 5) << 3) | (rgb[i + 2] >> 5);

function contrast(rgb: Buffer, i: number, j: number): number {
  return Math.abs(.2126 * (rgb[i] - rgb[j]) + .7152 * (rgb[i + 1] - rgb[j + 1]) +
    .0722 * (rgb[i + 2] - rgb[j + 2]));
}

function measure(rgb: Buffer, previous?: Buffer, luma?: Uint8Array): Frame {
  let brightness = 0, chroma = 0, warmth = 0, change = 0, changedArea = 0;
  const histogram = new Int16Array(512);
  const quadrants = [0, 0, 0, 0];
  let stationary = 0, detail = 0;
  for (let i = 0; i < stride; i += 3) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    const pixel = .2126 * r + .7152 * g + .0722 * b;
    brightness += pixel;
    if (luma) luma[i / 3] = Math.round(pixel);
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
    warmth += r - b;
    if (i % (side * 3)) detail += contrast(rgb, i, i - 3);
    if (i >= side * 3) detail += contrast(rgb, i, i - side * 3);
    if (previous) {
      histogram[bin(rgb, i)]++;
      histogram[bin(previous, i)]--;
      const delta = Math.abs(r - previous[i]) + Math.abs(g - previous[i + 1]) + Math.abs(b - previous[i + 2]);
      change += delta / 3;
      if (delta > 36) changedArea++;
      if (delta <= 3) stationary++;
      if (delta > 96) quadrants[(i >= stride / 2 ? 2 : 0) + (i / 3 % side >= side / 2 ? 1 : 0)]++;
    }
  }
  const pixels = side * side;
  const paletteShift = histogram.reduce((sum, count) => sum + Math.abs(count), 0) / (2 * pixels);
  const metrics = {change:change / pixels, changedArea:changedArea / pixels,
    paletteShift, detail:detail / (2 * side * (side - 1))};
  return {brightness:brightness / pixels, chroma:chroma / pixels, warmth:warmth / pixels,
    distributed: stationary < .4 * pixels && Math.min(...quadrants) >= 2, regions:regions(rgb),
    ...metrics, ...spatialChange(previous,rgb,metrics)};
}

// These are approximations to the observed colour, not recovered filter settings.
// A neutral or nearly black/white shot gives too little evidence to replace a grade.
function approximateLook({brightness, chroma, warmth}: StoryboardShot): Effect<LookType> | undefined {
  if (brightness < 6 || brightness > 94) return;
  if (chroma <= 2) return {type:'mono'};
  if (Math.abs(warmth) >= 9) return {type:warmth > 0 ? 'warm' : 'cool', amount:Math.min(.85, Math.abs(warmth) / 40)};
  if (chroma >= 36) return {type:'vivid', amount:.5};
}

type Measurements = {frames:Frame[]; images:Uint8Array[]; compositions:Composition[]};
function describe({frames,images,compositions}:Measurements, from:number, to:number, confidence:number):StoryboardShot {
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
  const sampleFrame = Math.floor((from+to)/2);
  const shot:StoryboardShot = {fromFrame:from, frames:count, brightness:percent(light),
    sampleFrame,confidence,palette:compositions[sampleFrame].palette,
    subjects:trackedSubjects(compositions,from,to),typeRegions:[],
    chroma:percent(chroma), warmth:percent(warmth), motion:percent(motion)};
  const look = approximateLook(shot);
  const camera = estimateCamera(images, from, to);
  const move = camera?.move;
  if (camera) shot.camera = camera.track;
  if (look || move) shot.effects = {...(look && {look}), ...(move && {move})};
  return shot;
}

type Input = {file:string; duration:number; signal:AbortSignal; starts?:readonly number[]};

// Use the same grid for measurement and the exact images reviewed for sharing.
// Seeking to a timestamp alone can skip a held frame at a cut or at EOF.
export const referenceGrid = (fps:number):string => 'fps='+fps+':start_time=0:round=near:eof_action=pass';

export async function analyzeFinishedVideo({file,duration,signal,starts}:Input):Promise<AnalyzedReference> {
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Missing video duration.');
  if (starts !== undefined) validateStarts(starts,maxSamples);
  // Keep short-form timing precise and bound the number of samples for longer files.
  const fps = Math.min(30, maxSamples / duration);
  const child = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-threads', '2', '-filter_threads', '1',
    '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', referenceGrid(fps)+',scale=' + side + ':' + side + ':flags=area',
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
  const compositions:Composition[] = [];
  for await (const data of child.stdout) {
    const bytes = tail.length ? Buffer.concat([tail, data]) : data as Buffer;
    let offset = 0;
    while (offset + stride <= bytes.length) {
      const frame = bytes.subarray(offset, offset + stride);
      const luma = frames.length % motionInterval === 0 ? new Uint8Array(side * side) : undefined;
      if (luma) images.push(luma);
      frames.push(measure(frame, previous, luma));
      compositions.push(composition(frame));
      previous = frame;
      offset += stride;
    }
    tail = Buffer.from(bytes.subarray(offset));
  }
  const code = await finished;
  signal.throwIfAborted();
  if (code !== 0 || tail.length || !frames.length) throw new Error('Cannot analyze this video.');
  if (starts !== undefined) validateStarts(starts,frames.length);
  const confidence = new Map(boundaries(frames,fps).map(({frame,strong}) => [frame,strong ? .94 : .61]));
  const hard = [0,...confidence.keys(),frames.length];
  const transitions = measuredTransitions(frames, fps, hard);
  const cuts = starts ? [...starts,frames.length] : [...new Set([...hard, ...transitions.keys()])].sort((a,b) => a - b);
  const measured = {frames,images,compositions};
  const shots = cuts.slice(1).map((end, index) => {
    const from = cuts[index];
    const transition = transitions.get(from);
    if (!transition || from + Math.round(transition.dur * fps) >= end) {
      return describe(measured,from,end,confidence.get(from) ?? 1);
    }
    // Include the incoming blend in the shot's length, but measure the new
    // image only after the previous shot and any black/white dip have gone.
    const start = from + Math.round(transition.dur * fps);
    return {...describe(measured,start,end,.82), fromFrame:from, frames:end - from, transition};
  });
  const sound = await referenceAudio({file,fps,frames:frames.length,signal});
  return {kind:'file',fps,shots,...sound};
}

export async function analyzeReferenceStoryboard(input:Input):Promise<AnalyzedReference> {
  const reference = await analyzeFinishedVideo(input);
  const moments = reference.shots.map(shot => shot.sampleFrame/reference.fps);
  const {byTime,...text} = await referenceText(input.file,sampleTimes(reference),input.signal,moments);
  reference.shots.forEach((shot,i) => { shot.typeRegions = byTime?.get(moments[i]) ?? []; });
  return {...reference,...text};
}

// Represent the beginning, middle and end. With few cuts, take multiple
// moments within a shot to show changes to typography and composition.
export function sampleTimes({shots, fps}: FinishedReference): number[] {
  // Chat is a separate opt-in to automatic sampling, with no frame picker.
  const maxReferenceStills = 6;
  const count = Math.min(maxReferenceStills, shots.length);
  const times = new Set<number>();
  for (let i = 0; i < count; i++) {
    const shot = shots[Math.round(i * (shots.length - 1) / Math.max(1, count - 1))];
    const skip = Math.min(shot.frames - 1, Math.round((shot.transition?.dur ?? 0) * fps));
    const samples = Math.min(shot.frames - skip, Math.floor(maxReferenceStills / count));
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
