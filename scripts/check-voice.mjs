// Talking to Studio, with a made-up voice for a microphone. Auto captions say what the shots and voiceovers say, each when
// it is said, and draw the same in the preview and the export. A voiceover is recorded over the cut and starts where the
// cut did. The chat writes down what it hears. Needs macOS 26.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-voice.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {textSpan} from '../shared/texts.ts';
import {base, inEditor, makeProject, previewLikeExport, together} from './editor-page.mjs';

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args]);
const SAID = 'First I get a coffee, and then I walk to the office.';
// The words from 1 s on, over a plain picture; and the same as a microphone would hear them, over and over.
const record = (folder) => {
  const said = path.join(folder, 'said.aiff');
  execFileSync('say', ['-o', said, SAID]);
  ffmpeg('-f', 'lavfi', '-i', 'color=c=0x31506e:size=270x480:rate=30', '-i', said, '-af', 'adelay=1000:all=1,apad', '-t', '6', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', path.join(folder, 'raw', 'talk.mp4'));
  ffmpeg('-i', said, '-ar', '48000', '-ac', '1', path.join(folder, 'mic.wav'));
};
const plain = (text) => text.toLowerCase().replace(/[^a-z ]/g, '');
const autos = 'window.__studio.edit.texts.filter(t => t.auto)';

async function checkCaptions(made) {
  made.save({clips: [{id: 'one', src: 'raw/talk.mp4', in: 0.5, out: 6}, {id: 'two', src: 'raw/talk.mp4', in: 0, out: 2, muted: true}]});
  let edit;
  await inEditor(made, 'captions', async ({page, click}) => {
    await click('.auto-ways .preset:nth-child(3)');
    await page.waitFor(`${autos}.length > 1`, {timeout: 60000, what: 'the captions'});
    edit = await page.evaluate('window.__studio.edit');
    const said = edit.texts.map((t) => t.text).join(' ');
    assert.equal(plain(said), plain(SAID), said);
    assert.ok(edit.texts.every((t) => t.clip === 'one' && t.follow.at.length === t.text.split(' ').length));
    const first = textSpan(edit, edit.texts[0]);
    assert.ok(Math.abs(first.from - 15) < 9, `the first starts on frame ${first.from}, not about 15`);
    await click('.auto-ways .preset:nth-child(5)');
    await page.waitFor(`${autos}.length > 9`, {what: 'one word at a time'});
    assert.equal(await page.evaluate('window.__studio.undoDepth'), 2, 'each way is one step');
    await click('.auto-ways .preset:nth-child(1)');
    await page.waitFor(`${autos}.length === 0`, {what: 'no captions'});
  });
  const [line] = edit.texts;
  const {from} = textSpan(edit, line);
  const word = (i) => from + Math.round(line.follow.at[i] * edit.fps) + 9;
  const build = {...edit, texts: edit.texts.map((t) => ({...t, follow: {...t.follow, type: 'build'}}))};
  made.save(edit);
  const highlight = await previewLikeExport(made, edit, [{frame: word(1), name: 'its second word'}, {frame: word(3), name: 'its fourth word'}], 0.002);
  made.save(build);
  return `${highlight}; built: ${await previewLikeExport(made, build, [{frame: word(1), name: 'two words of it'}], 0.002)}`;
}

async function checkVoiceover(made) {
  made.save({clips: [{id: 'one', src: 'raw/talk.mp4', in: 0, out: 6, muted: true}]});
  // Without its sandbox Chrome's audio process may read the file.
  const mic = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + path.join(made.folder, 'mic.wav')];
  await inEditor(made, 'sounds', async ({page, q, click, seek}) => {
    await seek(30);
    await click('.big-add[title*="while you talk"]');
    await page.waitFor(`${q('[data-voice="recording"]')} && window.__studio.player.isPlaying()`, {timeout: 20000, what: 'the recording to start with the cut'});
    assert.equal(await page.evaluate('window.__studio.player.isMuted()'), true, 'the cut is heard while it is recorded');
    await page.waitFor('window.__studio.frame > 110', {what: 'some of the cut'});
    const stopped = await page.evaluate('window.__studio.frame');
    await click('.voice-take .primary');
    await page.waitFor('window.__studio.edit.sounds?.length === 1', {timeout: 20000, what: 'the voiceover in the cut'});
    const {edit, muted} = await page.evaluate('({edit: window.__studio.edit, muted: window.__studio.player.isMuted()})');
    const [voice] = edit.sounds;
    assert.equal(muted, false, 'the preview stays silent');
    assert.equal(voice.name, 'Voiceover 1');
    assert.ok(Math.abs(voice.start - 1) < 0.1, 'it starts at ' + voice.start);
    assert.ok(Math.abs(voice.duration - (stopped - 30) / 30) < 0.6, `${voice.duration} s for ${stopped - 30} frames`);
    assert.ok(fs.existsSync(path.join(made.folder, voice.src)));

    // What was said into it can be captioned too.
    await page.evaluate(`[...document.querySelectorAll('.asset-tab')].find(b => b.textContent === 'Captions').click()`);
    await click('.auto-ways .preset:nth-child(2)');
    await page.waitFor(`${autos}.length > 0`, {timeout: 60000, what: 'captions of the voiceover'});

    // The chat's own microphone.
    await page.key('Escape');
    await click('.chat-dictate');
    await page.waitFor(`!!${q('.chat-dictate.on')}`, {what: 'it to listen'});
    await new Promise((resolve) => setTimeout(resolve, 3500));
    await click('.chat-dictate');
    await page.waitFor(`${q('.chat-input textarea')}.value.length > 5`, {timeout: 60000, what: 'the words'});
    const words = await page.evaluate(`${q('.chat-input textarea')}.value`);
    assert.match(words, /coffee|office|walk/i, words);
    assert.equal(await page.evaluate(`!!${q('.chat-dictate.on')}`), false);
  }, {args: mic});
}

// Text read aloud, when this library's Studio has the voices. Without them it asks before it downloads anything.
async function checkReading(made) {
  made.save({clips: [{id: 'one', src: 'raw/talk.mp4', in: 0, out: 6, muted: true}]});
  const {state} = await fetch(base + '/api/voices').then((r) => r.json());
  await inEditor(made, 'sounds', async ({page, q, click, seek}) => {
    await seek(45);
    await click('.big-add[aria-expanded]');
    await page.waitFor(`${q('.read-aloud')}.dataset.readAloud === ${JSON.stringify(state)}`, {what: 'the voices to be ' + state});
    if (state !== 'ready') return assert.match(await page.evaluate(`${q('.read-aloud')}.textContent`), /206 MB.*Download voices/);
    await click('.read-aloud textarea');
    await page.type('This is my desk, and that is/was lunch.');
    await click('.read-aloud .insp-btns button:first-child');
    await page.waitFor(`${q('.read-aloud .insp-btns button:first-child')}.textContent === 'Stop'`, {timeout: 90000, what: 'the voice'});
    await click('.read-aloud .primary');
    await page.waitFor('window.__studio.edit.sounds?.length === 1', {timeout: 20000, what: 'the voice in the cut'});
    const [sound] = await page.evaluate('window.__studio.edit.sounds');
    assert.deepEqual([sound.name, sound.clip, sound.start], ['This is my desk, and that is was lunch.', 'one', 1.5]);
    assert.ok(sound.duration > 1.5 && sound.duration < 5, sound.duration + ' s');
    const {words} = await fetch(`${made.api}/speech?src=${sound.src}`).then((r) => r.json());
    assert.match(plain(words.map((w) => w.text).join(' ')), /my desk.*lunch/);
  });
  return state === 'ready' ? 'text read aloud' : 'text to speech asks before its download (not here, so nothing was read)';
}

const [captions, voice, reading] = await Promise.all([makeProject('captions', record), makeProject('voice', record), makeProject('reading', record)]);
await together([captions, voice, reading], [
  checkCaptions(captions).then((said) => console.log('ok  auto captions: ' + said)),
  checkVoiceover(voice).then(() => console.log('ok  voiceover and dictation')),
  checkReading(reading).then((what) => console.log('ok  ' + what)),
]);
