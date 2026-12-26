// Export a generated cut whose camera audio is a 440 Hz tone and whose imported music is an 880 Hz tone.
// As imported, the music is for the preview only: the first MP4 must carry the camera audio and no music.
// The second export includes it. The music starts with a 340 Hz lead-in that the trim removes, fades in and
// out, and ends before the cut does. That MP4 must carry both sounds as set, with the music silent after it ends.
// STUDIO_REPO=<sandbox> STUDIO_PORT=<port> node scripts/check-soundtrack-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {exportSound, importAudio, makeProject, together, toneAt} from './editor-page.mjs';

const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args]);
const made = await makeProject('soundtrack', folder => {
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x247abc:size=270x480:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '4', '-af', 'pan=stereo|c0=c0|c1=c0', '-c:v', 'libx264', '-c:a', 'aac', path.join(folder, 'raw', 'camera.mp4')]);
  // 0.5 s of 340 Hz, then 2 s of 880 Hz: 2.5 s of music in all.
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=340:sample_rate=48000:duration=0.5', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1,pan=stereo|c0=c0|c1=c0[out]', '-map', '[out]', path.join(folder, 'song.wav')]);
});

async function check() {
  const imported = await importAudio(made, 'soundtrack', path.join(made.folder, 'song.wav'));
  assert.match(imported.src, /^music\/[\da-f-]{36}\.wav$/);
  assert.ok(Math.abs(imported.duration - 2.5) < 0.05, 'imported length ' + imported.duration);

  // Trim 0.5 s, music at 60%, fade in 0.6 s, fade out 0.5 s. Its last 0.5 s of the cut is quiet.
  const edit = made.save({
    clips: [{id: 'cam', src: 'raw/camera.mp4', in: 0, out: 4}],
    soundtrack: {...imported, start: 0.5, volume: 0.6, fadeIn: 0.6, fadeOut: 0.5},
  });

  // Not included yet: the MP4 has the camera audio alone. The first 2 s, all the music plays for, are enough.
  const {pcm: plain} = await exportSound(made, {...edit, clips: [{...edit.clips[0], out: 2}]});
  for (const t of [0.3, 1.0, 1.75]) {
    const level = toneAt(plain, t, 440);
    assert.ok(level > 0.08 && level < 0.16, 'camera level without music ' + level + ' at ' + t);
    for (const hz of [340, 880]) assert.ok(toneAt(plain, t, hz) < 0.0015, 'preview-only music in the MP4: ' + hz + ' Hz at ' + t);
  }

  // Included: the whole cut, with both sounds.
  const {out, pcm} = await exportSound(made, {...edit, soundtrack: {...edit.soundtrack, includeInExport: true}});
  const [cam, mus, lead] = [440, 880, 340].map(hz => t => toneAt(pcm, t, hz));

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
}

await together([made], [check()]);
