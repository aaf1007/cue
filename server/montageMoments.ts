import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import {projectPath} from './paths.ts';

const run = promisify(execFile);
const rate = 10;
const side = 96;
const stride = side * side;
export type MomentCosts = ReadonlyMap<string, readonly number[]>;

// Analyze only selected camera takes and discard the thumbnails immediately.
// Compare sharpness within each recording, so low light or a plain backdrop
// does not cost that recording its place in the story.
function costs(pixels:Buffer):number[] {
  const frames = [];
  for (let start=0; start+stride<=pixels.length; start+=stride) {
    let detail=0, motion=0, clipped=0;
    for (let y=1;y<side-1;y++) for (let x=1;x<side-1;x++) {
      const i = start+y*side+x, v = pixels[i];
      detail += Math.abs(4*v-pixels[i-1]-pixels[i+1]-pixels[i-side]-pixels[i+side]);
      if (start) motion += Math.abs(v-pixels[i-stride]);
      if (v<8 || v>246) clipped++;
    }
    const total = (side-2)**2;
    frames.push({detail:detail/total, motion:motion/total, clipped:clipped/total});
  }
  if (frames.length<3) return [];
  const median = (values:number[]) => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const clear = Math.max(1,median(frames.map(f=>f.detail)));
  const moving = Math.max(12,median(frames.map(f=>f.motion)));
  return frames.map(({detail,motion,clipped}) => {
    const blur = Math.max(0, .75-detail/clear);
    const shake = Math.max(0, motion/moving-1.5);
    return 3*blur + Math.min(2,shake) + Math.max(0,clipped-.72)*6;
  });
}

type Take = Pick<DesktopMedia,'src'|'duration'|'missing'|'unverified'|'protected'>;
export async function recordingMoments(project:string, media:readonly Take[], signal:AbortSignal):Promise<MomentCosts> {
  signal.throwIfAborted();
  const result = new Map<string, number[]>();
  // Bound the extra work for a local preview. Long takes and unreadable
  // thumbnails retain the deterministic, evenly spaced source windows.
  let budget = 300, attempts = 0;
  for (const {src,duration,missing,unverified,protected:masked} of media) {
    if (missing || unverified || masked || !(duration>=.4 && duration<=60 && duration<=budget)) continue;
    if (++attempts > 40) break;
    budget -= duration;
    const limit = Math.ceil(duration*rate);
    const args = ['-nostdin','-v','error','-xerror','-threads','2','-filter_threads','1',
      '-protocol_whitelist','file,pipe','-i',projectPath(project,src),'-map','0:v:0','-an','-sn','-dn',
      '-vf','fps='+rate+':start_time=0,scale='+side+':'+side+':flags=area,format=gray',
      '-frames:v',String(limit),'-f','rawvideo','pipe:1'];
    try {
      const {stdout} = await run('ffmpeg',args,{signal,encoding:'buffer',timeout:10000,
        killSignal:'SIGKILL',maxBuffer:(limit+1)*stride});
      const scores = costs(stdout);
      if (scores.length && scores.length>=limit-2 && Math.max(...scores)-Math.min(...scores)>.1) {
        result.set(src,scores);
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  return result;
}

type Window = {from:number; length:number; slack:number; ordinal:number; count:number; fps:number; closing:boolean};

// Adjacent shots share a boundary in the unused footage. Moving an in-point
// inside its own interval cannot overlap another shot or move a timeline cut.
export function clearStart(samples:readonly number[]|undefined, window:Window):number {
  const {from,length,slack,ordinal,count,fps,closing} = window;
  const step = slack/(count+1);
  const preferred = from + Math.floor(ordinal*slack/(count+1));
  if (!samples?.length || step*rate<fps) return preferred;
  const first = from + (ordinal===1 ? 0 : Math.round((ordinal-.5)*step));
  const last = from + (ordinal===count ? slack : Math.round((ordinal+.5)*step));
  const score = (at:number):number => {
    const a = Math.floor(at*rate/fps);
    const b = Math.min(samples.length,Math.ceil((at+length)*rate/fps));
    if (b<=a) return Infinity;
    let sum=0;
    for (let i=a; i<b; i++) sum+=samples[i];
    // Hold the closing image long enough to read it. Prefer the later
    // action if the end of the recording has settled.
    const tail = closing ? .7*samples[b-1]+.55*(last-at)/step : 0;
    return sum/(b-a) + tail + .18*Math.abs(at-preferred)/step;
  };
  let best = preferred, cost = score(preferred);
  const stride = Math.max(1,Math.round(fps/rate));
  for (let at=last;at>=first;at-=stride) {
    const next = score(at);
    if (next<cost) {best=at;cost=next;}
  }
  return best;
}
