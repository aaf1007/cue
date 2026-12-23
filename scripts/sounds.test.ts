// Sound effects: when they play, what edit.json may say about them, the edits that carry them, and the files behind them
// (shared/sounds.ts, server/soundMaker.ts). Run: node --test scripts/sounds.test.ts
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {mkdir, mkdtemp, readdir, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {after} from 'node:test';
import {SOUNDS, addSound, anchorSound, duplicateSound, findSound, framesLeft, patchSound, playedSounds, readSound, removeSound, retimeSound, skippedFrames, soundSpan} from '../shared/sounds.ts';
import {exportAudio} from '../shared/soundtrack.ts';
import {checkEdit, deleteClip, duplicateClip, normalizeEdit, orderEdit, splitClip} from '../shared/texts.ts';
import {SOUND_NAMES, emptyEdit, type EditDoc, type Sound} from '../shared/types.ts';
import {contextLine} from '../src/context.ts';
import {PEAKS, peaksOf} from '../src/soundPeaks.ts';
import {editChanges} from '../src/util.ts';
import {makeSound} from '../server/soundMaker.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-sounds-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {checkSounds, importAudio} = await import('../server/soundtrack.ts');
const {validate} = await import('../server/validate.ts');

// Three clips: frames 0–60, 60–105 and 105–135.
const cut = (...sounds: Sound[]): EditDoc => ({
  ...emptyEdit(),
  clips: [
    {id: 'walk', src: 'raw/walk.mp4', in: 0, out: 4, speed: 2},
    {id: 'desk', src: 'raw/desk.mp4', in: 1, out: 2.5},
    {id: 'food', src: 'raw/food.mp4', in: 0, out: 1},
  ],
  texts: [],
  ...(sounds.length ? {sounds} : {}),
});
const file = (extra: Partial<Sound> = {}): Sound => ({id: 'mine', src: 'sounds/0a1b2c3d-0000-4000-8000-0123456789ab.flac', name: 'kettle.wav', duration: 3, ...extra});
const spanOf = (edit: EditDoc, id: string): [number, number] => {
  const {from, len} = soundSpan(edit, findSound(edit, id)!)!;
  return [from, from + len];
};
const heard = (edit: EditDoc): [string, number, number, number][] =>
  playedSounds(edit).map(({sound, from, part}) => [sound.id, from, Math.round(part.in * 30), Math.round((part.out - part.in) * 30)]);

test('a sound plays from its place to its own end, and stops with the video', () => {
  const edit = cut(
    {id: 'free', src: 'whoosh', start: 1},
    {id: 'stuck', src: 'whoosh', clip: 'desk', start: 0.5},
    {id: 'before', src: 'whoosh', clip: 'desk', start: -0.5},
    {id: 'short', src: 'boom', clip: 'desk', dur: 0.5, in: 0.2},
    {id: 'late', src: 'boom', clip: 'food'},
    {id: 'blink', src: 'pop', start: 1, dur: 0.01},
  );
  assert.deepEqual(['free', 'stuck', 'before', 'short', 'late', 'blink'].map((id) => spanOf(edit, id)), [[30, 51], [75, 96], [45, 66], [60, 75], [105, 159], [30, 31]]);
  assert.deepEqual(heard(edit), [['free', 30, 0, 21], ['stuck', 75, 0, 21], ['before', 45, 0, 21], ['short', 60, 6, 15], ['late', 105, 0, 30], ['blink', 30, 0, 1]]);
});

test('one that starts before 0:00 is under way there, and only what is heard is played', () => {
  assert.deepEqual(heard(cut({id: 'a', src: 'whoosh', start: -0.2})), [['a', 0, 6, 15]]);
  const quiet = cut(
    {id: 'muted', src: 'whoosh', muted: true}, {id: 'zero', src: 'whoosh', volume: 0}, {id: 'over', src: 'whoosh', start: 4.5},
    {id: 'gone', src: 'whoosh', start: -3}, {id: 'lost', src: 'whoosh', clip: 'deleted'},
  );
  assert.deepEqual(heard(quiet), []);
  assert.deepEqual(checkEdit(quiet).map(({soundId, fix}) => [soundId, fix]), [['over', undefined], ['gone', undefined], ['lost', 'missing-clip']]);
});

test('a cut without sounds, or with good ones, reads back as the same document', () => {
  for (const edit of [cut(), cut({id: 'a', src: 'pop', clip: 'walk'}, file({start: -1, in: 0.5, volume: 2, fadeIn: 0.2, muted: false, note: 'the kettle'}))]) {
    const read = normalizeEdit(edit);
    assert.equal(read.edit, edit);
    assert.deepEqual(read.warnings, []);
    assert.deepEqual(orderEdit(edit), edit);
    assert.doesNotThrow(() => validate(edit));
  }
  assert.ok(!('sounds' in orderEdit(cut())));
});

test('hand-written sounds are corrected, named and numbered, each with a warning', () => {
  const written = (...sounds: unknown[]) => normalizeEdit({...cut(), sounds});
  const {edit, warnings} = written(
    {src: 'Deep Whoosh', start: '0.5', volume: 9}, {id: 'a', src: 'pop'}, {id: 'a', src: 'pop'}, {id: 'b', src: 'boom', in: 99, dur: -1},
    {id: 'c', src: 'https://example.com/a.wav', duration: 3}, {id: 'd', src: '../outside.wav', duration: 3}, 'whoosh', {id: 'e', src: file().src},
  );
  assert.deepEqual(edit.sounds, [
    {id: 'sound-1', src: 'deep-whoosh', start: 0.5, volume: 2}, {id: 'a', src: 'pop'}, {id: 'a-2', src: 'pop'}, {id: 'b', src: 'boom', in: SOUNDS.boom.seconds - 0.05},
  ]);
  assert.equal(warnings.length, 8);
  assert.doesNotThrow(() => validate(edit));
  assert.equal(written({src: 'nothing'}).edit.sounds, undefined);
  assert.equal(normalizeEdit({...cut(), sounds: 'whoosh'}).edit.sounds, undefined);
  // A clip numbered by hand keeps the sounds stuck to it.
  const numbered = normalizeEdit({...cut(), clips: [{id: 7, src: 'raw/a.mp4', in: 0, out: 2}], sounds: [{id: 'a', src: 'pop', clip: 7}]}).edit;
  assert.deepEqual([numbered.clips[0].id, numbered.sounds![0].clip], ['7', '7']);
});

test('sounds go with their clip', () => {
  const edit = cut({id: 'early', src: 'pop', clip: 'desk', start: 0.2}, {id: 'late', src: 'pop', clip: 'desk', start: 1}, {id: 'free', src: 'pop', start: 3});
  let n = 0;
  const newId = () => 'new-' + ++n;
  const split = splitClip(edit, 'desk', 15, 'right', newId);
  assert.deepEqual(split.sounds, [edit.sounds![0], {id: 'late', src: 'pop', clip: 'right', start: 0.5}, edit.sounds![2]]);
  assert.deepEqual(heard(split), heard(edit), 'a split changes nothing heard');
  assert.deepEqual(splitClip(edit, 'desk', 30, 'right', newId).sounds![1], {id: 'late', src: 'pop', clip: 'right'}, 'on the first frame of the new half');
  const doubled = duplicateClip(edit, 'desk', 'copy', newId);
  assert.deepEqual(doubled.sounds!.map(({id, clip}) => [id, clip]), [['early', 'desk'], ['new-1', 'copy'], ['late', 'desk'], ['new-2', 'copy'], ['free', undefined]]);
  assert.deepEqual(deleteClip(edit, 'desk').sounds, [edit.sounds![2]]);
  assert.ok(!('sounds' in deleteClip(cut({id: 'a', src: 'pop', clip: 'desk'}), 'desk')), 'the last one takes the list with it');
  assert.equal(deleteClip(edit, 'walk').sounds, edit.sounds);
});

test('a new sound sticks to the clip under the playhead', () => {
  const at = (frame: number): Sound => addSound(cut(), 'a', {src: 'whoosh'}, frame).sounds![0];
  assert.deepEqual([0, 75, 134].map(at), [
    {id: 'a', src: 'whoosh', clip: 'walk'}, {id: 'a', src: 'whoosh', clip: 'desk', start: 0.5}, {id: 'a', src: 'whoosh', clip: 'food', start: 0.97},
  ]);
  const {id: _, ...kettle} = file();
  assert.deepEqual(addSound(cut(), 'mine', kettle, 60).sounds![0], file({clip: 'desk'}));
});

test('a drag puts a sound on exactly those frames, sticks it to the clip there, and can be saved', () => {
  for (const fps of [24, 29.97, 30, 60]) {
    for (const start of [{id: 'mine', clip: 'desk'}, {id: 'mine'}] as Partial<Sound>[]) {
      const edit = {...cut(file(start)), fps};
      const whole = framesLeft(edit.sounds![0], fps);
      for (const [from, len, skip] of [[0, whole], [10, 20], [61, 7, 12], [-9, 30, 0], [40, 1, 5000], [100, 9999, 3]] as [number, number, number?][]) {
        const next = retimeSound(edit, 'mine', from, len, skip);
        const sound = findSound(next, 'mine')!;
        const at = `${fps} fps, ${from} +${len}, from frame ${skip}`;
        assert.equal(readSound(sound), sound, at);
        assert.deepEqual(spanOf(next, 'mine'), [from, from + Math.min(len, framesLeft(sound, fps))], at);
        if (skip !== undefined && skip < whole) assert.equal(skippedFrames(sound, fps), skip, at);
        assert.equal(!!sound.clip, !!start.clip, 'a free one stays free, ' + at);
      }
    }
  }
  const moved = retimeSound(cut(file({clip: 'walk', dur: 1})), 'mine', 105, 30);
  assert.deepEqual(moved.sounds, [file({clip: 'food', dur: 1})]);
  assert.deepEqual(retimeSound(moved, 'mine', 105, 90).sounds, [file({clip: 'food'})], 'dragged out to its end again');
});

test('sticking and freeing a sound leaves it where it plays', () => {
  const edit = cut({id: 'a', src: 'whoosh', clip: 'desk', start: 0.5});
  const free = anchorSound(edit, 'a', undefined);
  assert.deepEqual(free.sounds, [{id: 'a', src: 'whoosh', start: 2.5}]);
  assert.deepEqual(anchorSound(free, 'a', 'food').sounds, [{id: 'a', src: 'whoosh', clip: 'food', start: -1}]);
  assert.equal(anchorSound(edit, 'a', 'deleted'), edit);
});

test('a copy follows its original, or starts with it at the end of the video', () => {
  const edit = cut({id: 'a', src: 'whoosh', clip: 'walk', start: 1.5}, {id: 'z', src: 'boom', clip: 'food', volume: 0.5});
  assert.deepEqual(duplicateSound(edit, 'a', 'b').sounds!.slice(0, 2), [edit.sounds![0], {id: 'b', src: 'whoosh', clip: 'desk', start: 0.2}]);
  assert.deepEqual(duplicateSound(edit, 'z', 'y').sounds![2], {id: 'y', src: 'boom', clip: 'food', volume: 0.5});
});

test('changes are by id, and an unset field leaves the file', () => {
  const edit = cut({id: 'a', src: 'whoosh', volume: 0.5}, {id: 'b', src: 'pop'});
  assert.deepEqual(patchSound(edit, 'a', {volume: undefined}).sounds, [{id: 'a', src: 'whoosh'}, edit.sounds![1]]);
  assert.deepEqual(editChanges(edit, patchSound(edit, 'a', {volume: 1.2})), ['a']);
  assert.deepEqual(editChanges(edit, {...edit, sounds: [...edit.sounds!].reverse()}), []);
  assert.ok(!('sounds' in removeSound(removeSound(edit, 'a'), 'b')));
});

test('the Export button counts the sounds that are heard', () => {
  const muted = (edit: EditDoc): EditDoc => ({...edit, clips: edit.clips.map((clip) => ({...clip, muted: true}))});
  const whoosh: Sound = {id: 'a', src: 'whoosh'};
  assert.deepEqual(exportAudio(cut(whoosh)), {silent: false, label: 'Export MP4 with camera audio and sound effects.'});
  assert.deepEqual(exportAudio(muted(cut(whoosh))), {silent: false, label: 'Export MP4 with sound effects only. All camera audio is muted.'});
  assert.equal(exportAudio(muted(cut({...whoosh, muted: true}))).silent, true);
});

test('Claude is told which sound is selected', () => {
  const edit = cut({id: 'a', src: 'deep-whoosh', clip: 'desk', start: -0.5, muted: true});
  assert.match(contextLine(edit, 'demo', 0, {kind: 'sound', id: 'a'}), /selected=sound a \("Deep whoosh", on desk, 1\.50s–2\.80s, muted\)/);
  assert.match(contextLine(edit, 'demo', 0, {kind: 'clip', id: 'desk'}), /sounds: a\)/);
});

test('Studio’s own sounds are as long as they say, loud enough, and begin and end in silence', () => {
  for (const name of SOUND_NAMES) {
    const wav = makeSound(name);
    const samples = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
    const peak = samples.reduce((top, x) => Math.max(top, Math.abs(x)), 0) / 32768;
    assert.equal(samples.length / 2, Math.round(SOUNDS[name].seconds * 48_000), name);
    assert.ok(peak > 0.3 && peak < 0.75, `${name} peaks at ${peak}`);
    assert.ok([0, 1, -2, -1].every((i) => Math.abs(samples.at(i)!) < 40), name + ' clicks');
    assert.ok(makeSound(name).equals(wav), name + ' is the same every time');
    // What the timeline draws: a column per 1/1000 s, as high as its loudest sample.
    const columns = peaksOf([0, 1].map((side) => Float32Array.from({length: samples.length / 2}, (_, i) => samples[i * 2 + side] / 32768)), 48_000);
    assert.equal(columns.length, Math.round(SOUNDS[name].seconds * PEAKS.rate), name);
    assert.equal(columns.reduce((top, x) => Math.max(top, x), 0), Math.round((1 - (20 * Math.log10(peak)) / PEAKS.floorDb) * 255), name);
  }
});

const generate = async (name: string, ...args: string[]): Promise<string> => {
  const out = path.join(root, name);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', ...args, out]);
  return out;
};
// Its codec, samples a second, channels, and the samples in its first block: an export changes the volume once a block.
const probe = (at: string): string => ['stream=codec_name,sample_rate,channels', 'packet=duration'].map((entries) =>
  execFileSync('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'csv=p=0', at], {encoding: 'utf8'}).split('\n')[0]).join(',');

test('an imported sound becomes a stereo copy of its own in short blocks, and an export stops when that file is gone', async () => {
  const folder = path.join(root, 'videos', 'cut');
  await mkdir(folder, {recursive: true});
  const mono = await generate('tick.mp3', 'sine=frequency=440:sample_rate=44100:duration=0.8', '-ac', '1');
  const sound = await importAudio('cut', 'sound', 'tick.mp3', createReadStream(mono));
  assert.match(sound.src, /^sounds\/[\da-f-]{36}\.flac$/);
  assert.deepEqual([sound.name, probe(path.join(folder, sound.src))], ['tick.mp3', 'flac,48000,2,512']);
  assert.ok(Math.abs(sound.duration - 0.8) < 0.06);
  const edit = cut({id: 'a', ...sound}, {id: 'b', src: 'pop'});
  assert.doesNotThrow(() => validate(edit));
  assert.deepEqual(await checkSounds('cut', edit), [sound.src, 'pop']);
  await assert.rejects(importAudio('cut', 'sound', 'tick.ogg', createReadStream(mono)), /MP3, WAV or M4A sound file/);
  await assert.rejects(importAudio('cut', 'sound', 'tick.wav', createReadStream(mono)), /no sound Studio can read/);
  const long = await generate('long.wav', 'anullsrc=r=8000:cl=mono:d=601');
  await assert.rejects(importAudio('cut', 'sound', 'long.wav', createReadStream(long)), /longer than 10 minutes/);
  assert.deepEqual(await readdir(path.join(folder, 'sounds')), [path.basename(sound.src)], 'nothing else is left behind');
  await rm(path.join(folder, sound.src));
  await assert.rejects(checkSounds('cut', edit), /“tick\.mp3” is missing/);
  assert.deepEqual(await checkSounds('cut', patchSound(edit, 'a', {muted: true})), ['pop'], 'a muted one isn’t needed');
});
