// Export a generated cut whose camera audio is a 440 Hz tone and whose imported music is an 880 Hz tone.
// As imported, the music is for the preview only: the first MP4 must carry the camera audio and no music.
// The second export includes it. The music starts with a 340 Hz lead-in that the trim removes, fades in and
// out, and ends before the cut does. That MP4 must carry both sounds as set, with the music silent after it ends.
// STUDIO_REPO=<sandbox> STUDIO_PORT=<port> node scripts/check-soundtrack-render.mjs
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
const project = 'zz-soundtrack-' + randomUUID().slice(0, 8);
const folder = path.join(VIDEOS, project);
const api = base + '/api/project/' + project;
const timeout = AbortSignal.timeout(240000); // both exports
const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args]);

// Amplitude of one tone at time t: a projection over 0.1 s, so the other tones contribute almost nothing.
function amplitude(pcm, t, hz) {
  const begin = Math.round(t * 24000) - 1200;
  let sin = 0, cos = 0;
  for (let i = 0; i < 2400; i++) {
    const v = pcm.readFloatLE((begin + i) * 4);
    sin += v * Math.sin(2 * Math.PI * hz * (begin + i) / 24000);
    cos += v * Math.cos(2 * Math.PI * hz * (begin + i) / 24000);
  }
  return Math.hypot(sin, cos) / 1200;
}

// Save a cut and export it through the endpoints the editor uses, then decode the MP4's audio.
async function exportCut(edit, frames) {
  const saved = await fetch(api + '/edit', {
    method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(edit), signal: timeout,
  });
  assert.ok(saved.ok, 'edit was not saved');
  const started = await fetch(api + '/render', {method: 'POST', signal: timeout}).then(r => r.json());
  assert.equal(started.started, true);
  let job;
  for (let i = 0; i < 900; i++) {
    job = await fetch(api + '/render', {signal: timeout}).then(r => r.json());
    if (['error', 'done'].includes(job?.stage)) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(job.stage, 'done', job.error);
  const out = path.join(folder, job.out);
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,nb_frames', '-of', 'json', out]));
  assert.equal(Number(info.streams.find(s => s.codec_name === 'h264')?.nb_frames), frames);
  assert.ok(info.streams.some(s => s.codec_name === 'aac'));
  const pcm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-vn', '-ac', '1', '-ar', '24000', '-f', 'f32le', '-'], {maxBuffer: 2 ** 22});
  return {out, pcm};
}

try {
  fs.mkdirSync(path.join(folder, 'raw'), {recursive: true});
  const camera = path.join(folder, 'raw', 'camera.mp4');
  const song = path.join(folder, 'raw', 'song.wav');
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x247abc:size=270x480:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', camera]);
  // 0.5 s of 340 Hz, then 2 s of 880 Hz: 2.5 s of music in all.
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=340:sample_rate=48000:duration=0.5', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[out]', '-map', '[out]', song]);

  // Import through the endpoint the editor uses.
  const imported = await fetch(api + '/soundtrack?name=Song.wav', {
    method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: fs.readFileSync(song), signal: timeout,
  }).then(r => r.json());
  assert.match(imported.src, /^music\/[\da-f-]{36}\.wav$/);
  assert.ok(Math.abs(imported.duration - 2.5) < 0.05, 'imported length ' + imported.duration);

  // Trim 0.5 s, music at 60%, fade in 0.6 s, fade out 0.5 s. Its last 0.5 s of the cut is quiet.
  const edit = {
    ...emptyEdit(),
    notes: project,
    texts: [],
    clips: [{id: 'cam', src: 'raw/camera.mp4', in: 0, out: 4}],
    soundtrack: {...imported, start: 0.5, volume: 0.6, fadeIn: 0.6, fadeOut: 0.5},
  };

  // Not included yet: the MP4 has the camera audio alone. The first 2 s, all the music plays for, are enough.
  const {pcm: plain} = await exportCut({...edit, clips: [{...edit.clips[0], out: 2}]}, 60);
  for (const t of [0.3, 1.0, 1.75]) {
    const level = amplitude(plain, t, 440);
    assert.ok(level > 0.08 && level < 0.16, 'camera level without music ' + level + ' at ' + t);
    for (const hz of [340, 880]) assert.ok(amplitude(plain, t, hz) < 0.0015, 'preview-only music in the MP4: ' + hz + ' Hz at ' + t);
  }

  // Included: the whole cut, with both sounds.
  const {out, pcm} = await exportCut({...edit, soundtrack: {...edit.soundtrack, includeInExport: true}}, 120);
  const cam = t => amplitude(pcm, t, 440);
  const mus = t => amplitude(pcm, t, 880);
  const lead = t => amplitude(pcm, t, 340);

  // Camera audio runs the whole cut, unaffected by the music.
  const camRef = cam(1.0);
  assert.ok(camRef > 0.08 && camRef < 0.16, 'camera level ' + camRef);
  for (const t of [0.3, 2.0, 3.0, 3.8]) assert.ok(Math.abs(cam(t) / camRef - 1) < 0.1, 'camera at ' + t);

  // Music is mixed at 60%: full level in the middle, about 0.075 = 0.6 × 0.125 of the tone.
  const musRef = mus(1.0);
  assert.ok(Math.abs(musRef - 0.075) < 0.012, 'music level ' + musRef);
  // Fades in and out: the gain relative to the full level at each point.
  assert.ok(Math.abs(mus(0.3) / musRef - 0.5) < 0.1, 'fade in');
  assert.ok(Math.abs(mus(1.75) / musRef - 0.5) < 0.12, 'fade out');
  // Music ends at 2.0 s of the cut: silent for the rest, while the camera keeps playing.
  for (const t of [2.6, 3.2, 3.8]) assert.ok(mus(t) < musRef * 0.02, 'music after its end at ' + t);
  assert.ok(cam(3.2) > camRef * 0.9, 'camera during the quiet window');
  // The trimmed lead-in is not in the cut.
  for (const t of [0.1, 0.25, 0.4]) assert.ok(lead(t) < musRef * 0.02, 'lead-in at ' + t);

  console.log('Soundtrack export passed · camera audio only by default · included: camera 440 Hz and music 880 Hz mixed, trim, both fades, quiet tail after 2.0 s, 120 frames');
  if (process.argv.includes('--keep')) console.log(out);
} finally {
  if (!process.argv.includes('--keep')) fs.rmSync(folder, {recursive: true, force: true});
}
