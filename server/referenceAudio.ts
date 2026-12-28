import {spawn} from 'node:child_process';
import type {Storyboard} from '../shared/storyboard.ts';

type Timing = Pick<Storyboard,'audio'|'onsets'>;
type Input = {file:string; fps:number; frames:number; signal:AbortSignal};

// Measure short attacks locally. Neither samples nor the envelope are kept
// with the storyboard. Two channels avoid losing opposite-phase transients.
export async function referenceAudio({file,fps,frames,signal}:Input):Promise<Timing> {
  signal.throwIfAborted();
  const child = spawn('ffmpeg', ['-nostdin','-v','error','-xerror','-threads','2','-filter_threads','1',
    '-protocol_whitelist','file,pipe','-i',file,'-vn','-sn','-dn','-map','0:a:0',
    '-t',String(frames/fps),'-af','aresample=8000:first_pts=0','-ac','2','-f','s16le','pipe:1'],
  {stdio:['ignore','pipe','pipe'],signal,timeout:120000,killSignal:'SIGKILL'});
  const finished = new Promise<number | null>(resolve => {
    child.once('error',() => resolve(null));
    child.once('close',code => resolve(code));
  });
  let diagnostic = '';
  child.stderr.on('data',chunk => { if (diagnostic.length < 512) diagnostic += chunk.toString().slice(0,512); });
  const onsets:number[] = [];
  const windowsPerSecond = 200;
  const windowBytes = 8000 / windowsPerSecond * 2 * 2;
  let tail = Buffer.alloc(0);
  let window = 0, baseline = 0, peak = 0, last = -Infinity;
  for await (const data of child.stdout) {
    const bytes = tail.length ? Buffer.concat([tail,data]) : data as Buffer;
    let offset = 0;
    while (offset + windowBytes <= bytes.length) {
      let energy = 0;
      for (let i = offset; i < offset + windowBytes; i += 2) energy += bytes.readInt16LE(i) ** 2;
      const rms = Math.sqrt(energy / (windowBytes / 2));
      const frame = Math.round(window * fps / windowsPerSecond);
      // An onset must rise above the local floor. Ignore ringing and AAC
      // pre-echo near a recent peak, and never emit two cues for one frame.
      if (rms >= 160 && rms > baseline * 2.5 && window-last >= .05*windowsPerSecond &&
          frame < frames && frame !== onsets.at(-1)) {
        onsets.push(frame);
        last = window;
      }
      baseline = .8*baseline + .2*rms;
      peak = Math.max(peak,rms);
      offset += windowBytes;
      window++;
    }
    tail = Buffer.from(bytes.subarray(offset));
  }
  const code = await finished;
  signal.throwIfAborted();
  if (code !== 0) return {audio:/matches no streams/i.test(diagnostic) ? 'silent' : 'unavailable',onsets:[]};
  return {audio:peak < 32 ? 'silent' : 'present',onsets};
}
