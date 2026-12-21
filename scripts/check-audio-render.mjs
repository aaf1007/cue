// Encode a short test cut with a constant input tone. Assert the gain and ramps on
// the decoded MP4, independent of the React waveform or the audio math it uses.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-audio-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {emptyEdit} from '../shared/types.ts';

checkStub();
assert.notEqual(PORT, 4317);
const base = 'http://' + HOST + ':' + PORT;
const project = 'zz-audio-' + randomUUID().slice(0, 8);
const folder = path.join(VIDEOS, project);
const api = base + '/api/project/' + project;
const file = path.join(folder, 'raw', 'tone.mp4');
const timeout = AbortSignal.timeout(180000);
const doc = {
  ...emptyEdit(),
  notes: project,
  texts: [],
  clips: [
    {id:'normal',src:'raw/tone.mp4',in:0,out:1},
    {id:'half',src:'raw/tone.mp4',in:0,out:1,volume:0.5},
    {id:'up',src:'raw/tone.mp4',in:0,out:1,volume:1.5},
    {id:'silent',src:'raw/tone.mp4',in:0,out:1,muted:true},
    {id:'ramps',src:'raw/tone.mp4',in:0,out:3,fadeIn:1,fadeOut:1},
  ],
};
async function render() {
  const events = await fetch(base + '/api/events', {signal: timeout});
  const response = await fetch(api + '/render', {method: 'POST', signal: timeout});
  assert.ok(response.ok, 'could not start export');
  let stream = '';
  for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
    stream += chunk;
    const lines = stream.split('\n');
    stream = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const event = JSON.parse(line.slice(6));
      if (event.type !== 'render' || event.project !== project) continue;
      if (event.stage === 'error') throw new Error(event.error);
      if (event.out) return path.join(folder, event.out);
    }
  }
  throw new Error('Missing render event');
}

fs.mkdirSync(folder);
try {
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(doc));
  assert.equal((await fetch(api, {signal: timeout}).then(r => r.json())).edit.notes, project, 'Sandbox mismatch');
  execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=c=0x247abc:size=270x480:rate=30',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','3.5','-c:v','libx264','-c:a','aac',file]);
  const out = await render();
  const info = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,nb_frames','-of','json',out]));
  const video = info.streams.find(s=>s.codec_name==='h264');
  assert.deepEqual([video?.width,video?.height,Number(video?.nb_frames)],[1080,1920,210]);
  assert.ok(info.streams.some(s=>s.codec_name==='aac'));
  const samples = execFileSync('ffmpeg',['-nostdin','-v','error','-i',out,'-vn','-ac','1','-ar','24000','-f','f32le','-'], {maxBuffer:4*1024*1024});
  const rms = (t) => {
    const begin = Math.round((t-0.08)*24000);
    const end = Math.round((t+0.08)*24000);
    let sum = 0;
    for (let i=begin;i<end;i++) sum += samples.readFloatLE(i*4)**2;
    return Math.sqrt(sum/(end-begin));
  };
  const normal = rms(0.5);
  assert.ok(normal>0.01);
  const ratios = [0.5,1.5,2.5,3.5,4.2,4.5,5.5,6.5,6.8].map(t=>Number((rms(t)/normal).toFixed(3)));
  console.log('Measured RMS relative to the original shot', ratios);
  const expected = [1,0.5,1.5,0,0.2,0.5,1,0.5,0.2];
  expected.forEach((value,i)=>assert.ok(Math.abs(ratios[i]-value)<(value===0 ? 0.01 : 0.09), 'Expected ' + value + ', got ' + ratios[i] + ' in window ' + i));
  console.log('Export passed · H.264, 1080×1920, 210 frames, AAC, mute, 50% and 150% volume, both fades');
  if (process.argv.includes('--keep')) console.log(out);
} finally {
  if (!process.argv.includes('--keep')) fs.rmSync(folder,{recursive:true,force:true});
}
