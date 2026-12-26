// Sound effects, heard. An export has each one at its time, from its place in the file, at its level, and none that is
// muted or out of the cut. The editor's preview, started with a real click, plays the same as the export: also eight at one
// moment, and from the middle of one. And in the editor: listen to them, add, move, trim, set, copy, delete and import them.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-sounds.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {playedSounds} from '../shared/sounds.ts';
import {clipFrames} from '../shared/types.ts';
import {sleep} from './cdp.mjs';
import {RATE, base, exportSound, importAudio, inEditor, makeProject, together, toneAt} from './editor-page.mjs';

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args]);
const sine = (hz, seconds) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=${RATE}:duration=${seconds}`];
const record = (folder) => {
  ffmpeg('-f', 'lavfi', '-i', 'color=c=0x31506e:size=270x480:rate=30', ...sine(440, 6), '-t', '6', '-pix_fmt', 'yuv420p', '-af', 'pan=stereo|c0=c0|c1=c0', '-c:v', 'libx264', '-c:a', 'aac', path.join(folder, 'raw', 'tone.mp4'));
  // A quarter of a second of 340 Hz, then 880 Hz.
  ffmpeg(...sine(340, 0.25), ...sine(880, 1.25), '-filter_complex', 'concat=n=2:v=0:a=1', path.join(folder, 'Bell.wav'));
};

const level = (pcm, from, to) => {
  let sum = 0;
  for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) sum += (pcm[i] ?? 0) ** 2;
  return Math.sqrt(sum / ((to - from) * RATE));
};
const near = (value, wanted, what) => assert.ok(Math.abs(value - wanted) < 0.012, `${what}: ${value.toFixed(4)}, not ${wanted}`);

// Everything that reaches the page's audio output, kept with its time.
const RECORDER = `(() => {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode && !window.__heard) {
      const [from, audio] = [this, this.context];
      window.__heard = [];
      const code = \`registerProcessor('tap', class extends AudioWorkletProcessor {
        process([input]) { this.port.postMessage([currentFrame, input[0]?.slice() ?? new Float32Array(128)]); return true; }
      })\`;
      audio.audioWorklet.addModule(URL.createObjectURL(new Blob([code], {type: 'text/javascript'}))).then(() => {
        const tap = new AudioWorkletNode(audio, 'tap');
        tap.port.onmessage = ({data}) => window.__heard.push(data);
        connect.call(from, tap);
        connect.call(tap, audio.destination);
      });
      window.__clock = [];
      const tick = () => {
        const player = window.__studio?.player;
        if (player?.isPlaying()) window.__clock.push(audio.currentTime - player.getCurrentFrame() / 30);
        requestAnimationFrame(tick);
      };
      tick();
    }
    return connect.call(this, to, ...rest);
  };
})()`;

// The preview's sound from \`frame\` on, in the cut's own time, like an export's.
async function hear({page, at, seek}, frame, seconds) {
  await seek(frame);
  await page.evaluate('window.__heard.length = window.__clock.length = 0');
  const play = await at('[aria-label="Play"]');
  await page.click(play.x, play.y);
  await page.waitFor('window.__studio.player.isPlaying()', {what: 'the preview to play'});
  await page.waitFor(`window.__studio.player.getCurrentFrame() >= ${frame + seconds * 30 - 2} || !window.__studio.player.isPlaying()`, {what: 'the preview to get there'});
  await page.evaluate('window.__studio.player.pause()');
  await sleep(100);
  const {start, first, samples} = await page.evaluate(`(() => {
    const clock = window.__clock.sort((a, b) => a - b);
    const heard = window.__heard;
    const all = new Int16Array(heard.length * 128);
    heard.forEach(([, block], i) => block.forEach((x, k) => { all[i * 128 + k] = Math.max(-1, Math.min(1, x)) * 32767; }));
    let text = '';
    const bytes = new Uint8Array(all.buffer);
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return {start: clock[clock.length >> 1], first: heard[0][0], samples: btoa(text)};
  })()`);
  const raw = Buffer.from(samples, 'base64');
  const pcm = new Float32Array(Math.round((frame / 30 + seconds + 1) * RATE));
  const shift = first - Math.round(start * RATE);
  for (let i = 0; i < raw.length / 2; i++) if (shift + i >= 0 && shift + i < pcm.length) pcm[shift + i] = raw.readInt16LE(i * 2) / 32767;
  return pcm;
}

async function checkHeard(made) {
  const bell = await importAudio(made, 'sounds', path.join(made.folder, 'Bell.wav'));
  assert.match(bell.src, /^sounds\/[\da-f-]{36}\.flac$/);
  assert.equal(bell.name, 'Bell.wav');
  const ring = {...bell, in: 0.25};
  const eight = ['whoosh', 'swipe', 'deep-whoosh', 'riser', 'boom', 'ding', 'chime', 'sparkle'];
  const edit = made.save({
    clips: [{id: 'one', src: 'raw/tone.mp4', in: 0, out: 2, muted: true}, {id: 'two', src: 'raw/tone.mp4', in: 0, out: 2.5}, {id: 'three', src: 'raw/tone.mp4', in: 0, out: 1.5, muted: true}],
    sounds: [
      {id: 'early', ...ring, clip: 'one', start: -0.5, dur: 0.9},
      {id: 'half', ...ring, clip: 'one', start: 0.6, dur: 0.6, volume: 0.5, fadeOut: 0.2},
      {id: 'pop', src: 'pop', clip: 'one', start: 1.5},
      {id: 'muted', ...ring, clip: 'one', start: 1.2, muted: true},
      {id: 'nowhere', ...ring, clip: 'gone', start: 1.2},
      {id: 'twice', ...ring, clip: 'two', start: 0.3, dur: 0.5}, {id: 'again', ...ring, clip: 'two', start: 0.3, dur: 0.5},
      ...eight.map((src) => ({id: src, src, clip: 'three', start: 0.2})),
      {id: 'late', ...ring, start: 5.7},
    ],
  });
  const {pcm} = await exportSound(made, edit);
  const ringing = (t) => toneAt(pcm, t, 880);
  near(ringing(0.2), 0.125, 'one that starts before the video');
  assert.ok(level(pcm, 0.43, 0.58) < 0.001, 'silence between two sounds');
  near(ringing(0.75), 0.0625, 'one at half its volume');
  near(ringing(1.1), 0.031, 'halfway through its fade');
  for (const [t, share] of [[1.03, 0.85], [1.1, 0.5], [1.17, 0.15]]) assert.ok(Math.abs(level(pcm, t - 0.017, t + 0.017) / level(pcm, 0.7, 0.9) - share) < 0.12, 'the fade comes out in steps, at ' + t);
  assert.ok(level(pcm, 1.23, 1.49) < 0.001, 'a muted sound, or one on a missing clip, is heard');
  const popped = pcm.findIndex((x, i) => i > 1.3 * RATE && Math.abs(x) > 0.02) / RATE;
  assert.ok(Math.abs(popped - 1.5) < 0.034, 'the pop is at ' + popped);
  assert.ok(level(pcm, 1.5, 1.55) > 0.08, 'the pop is quiet');
  near(ringing(2.55), 0.25, 'two of the same at the same moment');
  near(toneAt(pcm, 2.55, 440), 0.125, 'the camera under them');
  assert.ok(ringing(2.95) < 0.002, 'they stop');
  for (const t of [0.1, 0.65, 2.35, 5.75]) assert.ok(toneAt(pcm, t, 340) < 0.003, 'what is trimmed off a sound is heard at ' + t);
  near(ringing(5.85), 0.125, 'one up to the end of the video');

  await inEditor(made, 'sounds', async (page) => {
    const preview = await hear(page, 0, 5.9);
    for (const [t, wanted] of [[0.2, 0.125], [0.75, 0.0625], [2.55, 0.25]]) near(toneAt(preview, t, 880), wanted, 'the preview at ' + t);
    // As loud as the export all along. Not where a sound starts, dies away or stops: there the two may be a frame apart.
    const played = playedSounds(edit).map(({from, part}) => [from / 30, (from + clipFrames(part, 30)) / 30]);
    const steady = Array.from({length: 114}, (_, i) => 0.05 * (i + 1)).filter((t) => [[2, 4.5], ...played].every(([from, to]) => Math.abs(t - from) > 0.09 && (t < to - 0.2 || t > to + 0.09)));
    const apart = steady.map((t) => [pcm, preview].map((heard) => level(heard, t - 0.05, t + 0.05))).filter((both) => Math.max(...both) > 0.01).map(([a, b]) => Math.abs(20 * Math.log10(b / a))).sort((a, b) => a - b);
    const [usual, most] = [apart[apart.length >> 1], apart.at(-1)];
    assert.ok(apart.length > 40 && usual < 0.1 && most < 2, `the preview is ${usual.toFixed(2)} dB from the export, and up to ${most.toFixed(1)} dB, at ${apart.length} moments`);
    const middle = await hear(page, 80, 0.6); // from a third of a second into the pair, which stops 0.13 s later
    assert.ok(toneAt(middle, 2.75, 880) > 0.1 && toneAt(middle, 2.95, 880) < 0.002, 'played from the middle of a sound');
    console.log(`Heard passed · ${edit.sounds.length} sounds, the preview ${usual.toFixed(2)} dB from the export and at most ${most.toFixed(2)} dB, at ${apart.length} moments`);
  }, {autoplay: false, script: RECORDER});
}

async function checkEditor(made) {
  const [start, end] = [60, 120]; // shot 2, in frames
  made.save({clips: [1, 2, 3].map((n) => ({id: 'shot' + n, src: 'raw/tone.mp4', in: 0, out: 2, muted: true}))});
  await inEditor(made, 'sounds', async ({page, q, at, click, playsOnce, seek}) => {
    const sounds = () => page.evaluate('window.__studio.edit.sounds ?? []');
    const selected = async () => (await sounds()).find(({id}) => id === page.picked) ?? {};
    const pick = async () => { page.picked = await page.evaluate('window.__studio.selection?.kind === "sound" ? window.__studio.selection.id : null'); };
    const now = async () => {
      await pick();
      const {id: _, ...sound} = await selected();
      return sound;
    };
    const tile = (src, part = '.cut-tile') => `[data-sound="${src}"] ${part}`;
    const name = (src) => page.evaluate(q(tile(src)) + '.ariaLabel');
    for (let i = 0; i < 3; i++) await click('[aria-label="Zoom in"]');
    const shot = await at('[data-clip-id="shot2"]');
    const px = (shot.right - shot.left) / 60; // a frame
    const drag = async (selector, frames, near = 0) => {
      const {x, y, covered} = await at(selector);
      assert.ok(!covered, selector + ' is covered');
      await page.drag(x, y, x + frames * px + near, y, {modifiers: near ? 0 : 1}); // held at the end of a snap, or free of any
      await sleep(80);
    };
    const type = async (field, value) => {
      await click(`input[type="number"][data-field="${field}"]`);
      await page.key('a', 4, ['selectAll']);
      await page.type(value);
      await page.key('Enter');
      await page.evaluate('document.activeElement.blur()');
      await sleep(80);
    };

    // Listening to them, one at a time.
    assert.equal(await page.evaluate(q('.sound-lane')), null, 'a cut without sounds has no row for them');
    await click(tile('boom'));
    assert.equal(await name('boom'), 'Stop Boom');
    await click(tile('pop'));
    assert.deepEqual([await name('boom'), await name('pop')], ['Play Boom', 'Stop Pop']);
    await page.waitFor(`${q(tile('pop'))}.ariaLabel === 'Play Pop'`, {what: 'the pop to end'});
    assert.deepEqual(await sounds(), []);

    // One goes to the playhead, and is dragged onto the cut before it.
    await seek(75);
    await click(tile('whoosh', '.sound-add'));
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', start: 0.5});
    assert.equal(await page.evaluate(q('.tl-heads-sound') + '.innerText.trim()'), 'Sounds');
    assert.equal(await page.evaluate(q('[data-panel="sound"]') + '.ariaLabel'), 'Sound: Whoosh');
    await click('[aria-label="Snap texts and sounds"]');
    await drag('.sound-block', -15, 4);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2'}, 'it snaps to the cut');
    await drag('.sound-block', -10);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot1', start: 1.67}, 'and sticks to the shot it starts on');
    await page.key('z', 4);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2'});

    // Trimmed by its edges, and with the keys. What it plays stays where it was.
    await drag('.sound-block .lane-edge.r', -6);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', dur: 0.5});
    await drag('.sound-block .lane-edge.l', 5);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', start: 0.17, dur: 0.33, in: 0.17});
    await drag('.sound-block .lane-edge.l', -40);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', dur: 0.5}, 'no further than its file goes');
    await seek(start + 9);
    await page.key(']');
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', dur: 0.33});
    await seek(start + 3);
    await page.key('[');
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', start: 0.1, dur: 0.23, in: 0.1});

    // Its settings.
    await type('soundVolume', '50');
    await type('soundStart', '-0.2');
    await type('soundLength', '');
    await type('soundIn', '0');
    await type('sound-fadeOut', '0.3');
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', start: -0.2, volume: 0.5, fadeOut: 0.3});
    assert.match(await page.evaluate(q('[data-sound-when]') + '.innerText'), /^Plays 1\.80–2\.50 s$/);
    await click('[aria-label="Play it in the video"]');
    await playsOnce(start - 6);
    await click('[data-panel="sound"] .switch');
    assert.equal((await now()).muted, true);
    assert.ok(await page.evaluate(q('.sound-block') + '.classList.contains("quiet")'));
    assert.equal(await page.evaluate(q('[data-sound-when]') + '.innerText'), 'Muted.');
    await click('[data-panel="sound"] .switch');

    // A copy comes after it, Delete takes only that one, and a shot takes the sounds stuck to it.
    await page.key('d', 4);
    assert.deepEqual(await now(), {src: 'whoosh', clip: 'shot2', start: 0.5, volume: 0.5, fadeOut: 0.3});
    await page.key('Delete');
    assert.equal((await sounds()).length, 1);
    await page.key('z', 4);
    assert.equal((await sounds()).length, 2);
    await click('[data-clip-id="shot2"]');
    await page.key('Delete');
    assert.deepEqual(await sounds(), []);
    assert.equal(await page.evaluate(q('.sound-lane')), null);
    await page.key('z', 4);
    assert.equal((await sounds()).length, 2);

    // A small change asked for in the chat goes to the one that is selected, at once (the test stub halves its volume).
    await click('.sound-block');
    await click('.strip-back');
    assert.match(await page.evaluate(q('.chat-input') + '.innerText'), /Whoosh/);
    await click('.chat-input textarea');
    await page.type('Make it quieter');
    await page.key('Enter');
    await page.waitFor('window.__studio.edit.sounds[0].volume === 0.25', {what: 'the quieter sound'});
    assert.equal((await sounds())[1].volume, 0.5);

    // A file of the creator's own.
    await seek(end);
    const {root} = await page.send('DOM.getDocument');
    const {nodeId} = await page.send('DOM.querySelector', {nodeId: root.nodeId, selector: '.asset-body input[type="file"][accept*="wav"]'});
    await page.send('DOM.setFileInputFiles', {files: [path.join(made.folder, 'Bell.wav')], nodeId});
    await page.waitFor('window.__studio.edit.sounds.length === 3', {what: 'the imported sound'});
    const bell = await now();
    assert.deepEqual([bell.name, bell.clip, bell.start], ['Bell.wav', 'shot3', undefined]);
    assert.equal(await name(bell.src), 'Play Bell.wav');
    await click(tile(bell.src, '.sound-add'));
    assert.equal((await sounds()).length, 4);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-sound^="sounds/"]').length`), 1, 'one tile for a file used twice');

    // Sounds at one moment get a row each, and a new one's row comes into view.
    for (const src of ['ding', 'chime', 'boom']) await click(tile(src, '.sound-add'));
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.tl-heads-sound .tl-head')].map((head) => head.innerText.trim())`), [1, 2, 3, 4, 5].map((n) => 'Sounds ' + n));
    const under = await page.evaluate(`(() => { const box = ${q('.tl-scroll')}; return ${q('.sound-block.sel')}.getBoundingClientRect().bottom - box.getBoundingClientRect().top - box.clientHeight; })()`);
    assert.ok(under <= 0, `the new sound is ${under} px under the edge of the timeline`);

    // The file is gone: the editor says so.
    await page.waitFor('!window.__studio.dirty', {what: 'the cut to be saved'});
    fs.rmSync(path.join(made.folder, bell.src));
    await page.goto(base);
    await page.waitFor(q('[data-sounds-missing]') + '?.innerText.includes("Bell.wav")', {what: 'the missing file'});
  });
  console.log('Editor passed · sounds listened to, added, dragged, trimmed, set, copied, deleted and imported');
}

const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
const projects = await Promise.all(['heard', 'editor'].map((part) => makeProject('sounds-' + part, record)));
const [toHear, toEdit] = projects;
await together(projects, [only === 'editor' || checkHeard(toHear), only === 'heard' || checkEditor(toEdit)]);
