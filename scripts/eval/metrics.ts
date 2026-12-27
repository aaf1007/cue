import {execFileSync} from 'node:child_process';
import {analyzeFinishedVideo} from '../../server/finishedReference.ts';
import {StudyError, type Brief} from './protocol.ts';

type Match = {
  hits: number;
  missed: number;
  extra: number;
  precision: number;
  recall: number;
  maxError: number | null;
  meanError: number | null;
};

// Maximize one-to-one matches before minimizing their timing error.
// One more match is worth more than all possible one-frame errors.
export function matchFrames(expected: readonly number[], actual: readonly number[]): Match {
  const reward = expected.length + actual.length + 1;
  const scores = new Float64Array(actual.length + 1);
  for (const target of expected) {
    let previous = 0;
    for (let i = 1; i < scores.length; i++) {
      const error = Math.abs(target - actual[i - 1]);
      const skip = scores[i];
      scores[i] = Math.max(skip, scores[i - 1], error <= 1 ? previous + reward - error : 0);
      previous = skip;
    }
  }
  const score = scores[actual.length];
  const hits = Math.ceil(score / reward);
  const error = hits * reward - score;
  return {hits, missed:expected.length - hits, extra:actual.length - hits,
    precision:actual.length ? hits / actual.length : Number(!expected.length),
    recall:expected.length ? hits / expected.length : 1,
    maxError:hits ? Number(error > 0) : null, meanError:hits ? error / hits : null};
}

type Tone = {brightness: number; chroma: number; warmth: number};
type Analysis = Awaited<ReturnType<typeof analyzeFinishedVideo>>;
function tone({shots}: Analysis): Tone {
  const n = shots.reduce((sum, s) => sum + s.frames,0);
  const average = (k: keyof Tone): number => shots.reduce((sum,s) => sum + s[k] * s.frames,0) / n;
  return {brightness:average('brightness'), chroma:average('chroma'), warmth:average('warmth')};
}

export async function referenceTone(file: string, duration: number): Promise<Tone> {
  return tone(await analyzeFinishedVideo({file,duration,signal:AbortSignal.timeout(120_000)}));
}

// Measure a unique, known brand color in normalized screen space. Reject tiny
// detections and broad background matches instead of counting missing logos as centered.
const side = 96;
const stride = side * side * 3;
function markTrack(pixels: Buffer, hex: string, frames: number) {
  const color = Buffer.from(hex.slice(1),'hex');
  let first: {x:number; y:number} | undefined;
  let drift = 0, centerError = 0, tracked = 0;
  for (let frame = 0; frame < frames; frame++) {
    let x = 0, y = 0, n = 0;
    for (let index = 0; index < side * side; index++) {
      const i = frame * stride + index * 3;
      if (Math.max(Math.abs(pixels[i] - color[0]),Math.abs(pixels[i+1] - color[1]),Math.abs(pixels[i+2] - color[2])) > 32) continue;
      x += (index % side + .5) / side;
      y += (Math.floor(index / side) + .5) / side;
      n++;
    }
    if (n < 4 || n > side * side / 4) continue;
    tracked++;
    x /= n;
    y /= n;
    first ??= {x,y};
    drift = Math.max(drift,Math.hypot(x - first.x,y - first.y));
    centerError = Math.max(centerError,Math.hypot(x - .5,y - .5));
  }
  return {tracked, missing:frames - tracked, maxDrift:tracked ? drift : null, maxCenterError:tracked ? centerError : null};
}

const decode = ['-nostdin','-v','error','-xerror','-threads','2','-protocol_whitelist','file,pipe','-f','mov','-i'];
const limits = {timeout:120_000, maxBuffer:8 * 1024 * 1024};
function decodeExport(file: string, brief: Brief) {
  const probe = execFileSync('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-f','mov','-select_streams','v:0',
    '-show_entries','stream=codec_name,width,height,avg_frame_rate,nb_frames','-of','json',file],limits);
  const stream = JSON.parse(probe.toString()).streams[0];
  const [num,den] = String(stream?.avg_frame_rate).split('/').map(Number);
  const frames = Math.round(brief.fps * brief.duration);
  if (!stream || stream.codec_name !== 'h264' || stream.width !== brief.width || stream.height !== brief.height ||
      Number(stream.nb_frames) !== frames || num / den !== brief.fps) {
    throw new StudyError('Expected H.264 ' + brief.width + '×' + brief.height + ', ' + frames + ' frames at ' + brief.fps + ' fps.');
  }
  const input = [...decode,file,'-t',String(brief.duration + 1)];
  const lines = execFileSync('ffmpeg',[...input,'-map','0:v:0','-map','0:a:0?','-c:v','rawvideo','-fps_mode','passthrough',
    '-c:a','pcm_s16le','-f','framehash','pipe:1'],limits).toString().split('\n');
  const video = lines.filter(l => l.startsWith('0,'));
  const audio = lines.filter(l => /^(1,|#\w+ 1:)/.test(l)).join('\n');
  if (video.length !== frames || video.some((line,i) => Number(line.split(',')[2]) !== i)) {
    throw new StudyError('Missing frames or irregular presentation times.');
  }
  const pixels = execFileSync('ffmpeg',[...input,'-map','0:v:0','-vf','scale=96:96:flags=area','-fps_mode','passthrough',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{...limits,maxBuffer:(frames + 1)*stride});
  if (pixels.length !== frames * stride) throw new StudyError('Could not decode all the output frames.');
  return {video,audio,pixels};
}

export async function measureExport(file: string, brief: Brief, reference?: Tone) {
  const decoded = decodeExport(file,brief);
  const result = await analyzeFinishedVideo({file,duration:brief.duration,signal:AbortSignal.timeout(120_000)});
  const {shots,fps} = result;
  const expected = brief.expected ?? {};
  const end = expected.throughFrame ?? decoded.video.length;
  const scale = (frame: number): number => Math.round(frame * brief.fps / fps);
  const cuts = shots.slice(1).filter(s => !s.transition).map(s => scale(s.fromFrame));
  const inWindow = (frame: number): boolean => frame < end;
  const hardCuts = cuts.filter(inWindow);
  const ticks = result.onsets.map(scale).filter(inWindow);
  const colors = tone(result);
  const metrics = {
    frames:decoded.video.length, cuts, ticks, audio:result.audio,
    cutTiming:expected.cuts && matchFrames(expected.cuts,hardCuts),
    tickTiming:expected.ticks && matchFrames(expected.ticks,ticks),
    ticksOnCuts:matchFrames(hardCuts,ticks),
    finalHoldFrames:decoded.video.length - scale(shots.at(-1)!.fromFrame),
    logo:expected.logoColor ? markTrack(decoded.pixels,expected.logoColor,end) : undefined,
    tone:colors,
    toneDelta:reference && {brightness:colors.brightness - reference.brightness, chroma:colors.chroma - reference.chroma,
      warmth:colors.warmth - reference.warmth},
  };
  return {metrics,decoded};
}

export type Measurement = Awaited<ReturnType<typeof measureExport>>;
export function compareEdits(before: Measurement, after: Measurement, expected: Brief['expected']) {
  const {video, pixels, audio} = before.decoded;
  const allowed = expected?.editableFrames;
  const changed: number[] = [], outside: number[] = [], visibleOutside: number[] = [];
  for (let frame = 0; frame < video.length; frame++) {
    if (video[frame] === after.decoded.video[frame]) continue;
    changed.push(frame);
    if (!allowed || (frame >= allowed[0] && frame < allowed[1])) continue;
    outside.push(frame);
    // Inter-frame encoding can change decoded pixels outside the edit.
    // Report exact mismatches as well as a thumbnail-based visual check.
    let difference = 0;
    for (let i = frame * stride; i < (frame + 1) * stride; i++) {
      difference += Math.abs(pixels[i] - after.decoded.pixels[i]);
    }
    if (difference / stride > 1) visibleOutside.push(frame);
  }
  return {changed, outside:allowed && outside, visibleOutside:allowed && visibleOutside,
    audioUnchanged:audio === after.decoded.audio,
    cutsUnchanged:JSON.stringify(before.metrics.cuts) === JSON.stringify(after.metrics.cuts)};
}
