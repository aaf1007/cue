// The music track's gain and length, what edit.json may hold, and importing files. All media is generated
// in a temporary library.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test} from 'node:test';
import {audibleSoundtrack, exportAudio, exportedSoundtrack, lastMusicStart, readSoundtrack, soundtrackClip, withMusic, type MusicFile} from '../shared/soundtrack.ts';
import {normalizeEdit, orderEdit} from '../shared/texts.ts';
import {clipFrames, clipGain, emptyEdit, type Clip, type EditDoc, type Soundtrack} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-soundtrack-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {checkMusic, importAudio} = await import('../server/soundtrack.ts');
const {validate} = await import('../server/validate.ts');

const src = 'music/0a1b2c3d-0000-4000-8000-0123456789ab.mp3';
const track: Soundtrack = {src, name: 'Morning.mp3', duration: 10, start: 2, volume: 0.5, fadeIn: 1, fadeOut: 2};
const clip: Clip = {id: 'a', src: 'raw/a.mp4', in: 0, out: 8, speed: 2}; // 4 s in the cut
const cut = (soundtrack?: Soundtrack, clips: Clip[] = [clip]): EditDoc => ({...emptyEdit(), clips, ...(soundtrack ? {soundtrack} : {})});
const included = (file: MusicFile): EditDoc => cut({...file, includeInExport: true});
const near = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

const originals = path.join(root, 'originals');
const project = path.join(root, 'videos', 'cut');
await mkdir(originals);
await mkdir(path.join(project, 'music'), {recursive: true});
const generate = (name: string, ...args: string[]): string => {
  const file = path.join(originals, name);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', ...args, file]);
  return file;
};
const tone = 'sine=frequency=440:sample_rate=48000:duration=1.5';
const wav = generate('tone.wav', tone);
const m4a = generate('tone.m4a', tone, '-c:a', 'aac');
const add = (name: string, file: string): Promise<MusicFile> => importAudio('cut', 'music', name, createReadStream(file));
const imported = (): Promise<string[]> => readdir(path.join(project, 'music'));

test('music covers the cut from frame 0, with fades in output seconds', () => {
  const part = soundtrackClip(cut(track))!;
  assert.equal(clipFrames(part, 30), 120);
  assert.equal(part.in, 2);
  near(clipGain(part, 30, 0), 0.5 * (0.5 / 30));
  near(clipGain(part, 30, 45), 0.5);
  near(clipGain(part, 30, 119), 0.5 * (0.5 / 30 / 2));
  assert.equal(clipGain(part, 30, 120), 0);
});

test('short music ends once, fading to its own end, and never past the file', () => {
  const part = soundtrackClip(cut({...track, duration: 3.5}))!;
  assert.equal(clipFrames(part, 30), 45);
  near(clipGain(part, 30, 44), 0.5 * (0.5 / 30 / 2));
  assert.equal(clipGain(part, 30, 45), 0);
  assert.equal(clipFrames(soundtrackClip(cut({...track, start: lastMusicStart(10)}))!, 30), 3);
  assert.equal(soundtrackClip(cut(track, [])), null);
  assert.equal(soundtrackClip(cut()), null);
});

test('older projects and saved music read back unchanged', () => {
  for (const doc of [cut(), cut(track), cut({...track, includeInExport: true}), cut({...track, includeInExport: false})]) {
    const saved = JSON.parse(JSON.stringify(orderEdit(doc))) as EditDoc;
    assert.deepEqual(saved, doc);
    const {edit, warnings} = normalizeEdit(saved);
    assert.equal(edit, saved);
    assert.deepEqual(warnings, []);
    validate(edit);
  }
  assert.equal('soundtrack' in cut(), false);
});

test('only imported music is accepted, and hand-written values are brought into range', () => {
  for (const bad of ['raw/a.mp3', '../music/a.mp3', src + '/../../b.mp3', '/' + src, 'file:///' + src, 'https://example.com/' + src, 'music/song.mp3', src.replace('.mp3', '.aac')]) {
    const doc = cut({...track, src: bad});
    assert.throws(() => validate(doc), /soundtrack/, bad);
    const {edit, warnings} = normalizeEdit(doc);
    assert.equal(edit.soundtrack, undefined, bad);
    assert.equal(warnings.length, 1);
  }
  for (const duration of [0, -1, NaN, Infinity]) assert.equal(readSoundtrack({...track, duration}), null);
  const doc = cut({...track, start: 99, volume: 7, fadeIn: -1, fadeOut: 'soon' as unknown as number});
  assert.throws(() => validate(doc), /soundtrack/);
  const {edit, warnings} = normalizeEdit(doc);
  assert.equal(warnings.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(edit.soundtrack)), {src, name: track.name, duration: 10, start: lastMusicStart(10), volume: 2, fadeIn: 0});
  validate(edit);
});

test('music is for the preview only until it is included, and only true includes it', () => {
  const on = cut({...track, includeInExport: true});
  assert.equal(exportedSoundtrack(on), on.soundtrack);
  assert.equal(exportedSoundtrack(cut()), null);
  for (const edit of [cut(track), cut({...track, includeInExport: false})]) {
    assert.equal(audibleSoundtrack(edit), edit.soundtrack); // still heard in a preview
    assert.equal(exportedSoundtrack(edit), null);
  }
  for (const quiet of [{muted: true}, {volume: 0}]) {
    assert.equal(exportedSoundtrack(cut({...track, includeInExport: true, ...quiet})), null);
  }
  for (const bad of ['true', 1, null, {}]) {
    const doc = cut({...track, includeInExport: bad as unknown as boolean});
    assert.equal(exportedSoundtrack(doc), null);
    assert.throws(() => validate(doc), /soundtrack/);
    const {edit, warnings} = normalizeEdit(doc);
    assert.equal(warnings.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(edit.soundtrack)), track);
    validate(edit);
  }
});

test('a changed file keeps the mix but not its place in the MP4, and keeps the start only for the same music', () => {
  const file: MusicFile = {src: src.replace('0a1b', 'ffff'), name: 'Evening.mp3', duration: 60};
  assert.equal(withMusic(cut(), file).soundtrack?.name, 'Evening.mp3');
  const changed = withMusic(cut({...track, muted: true, includeInExport: true}), file);
  assert.deepEqual(JSON.parse(JSON.stringify(changed.soundtrack)), {...file, muted: true, volume: 0.5, fadeIn: 1, fadeOut: 2});
  validate(changed);
  const again = withMusic(cut({...track, start: lastMusicStart(10), includeInExport: true}), {...file, duration: 9.98});
  assert.equal(again.soundtrack?.start, lastMusicStart(9.98));
  assert.equal(exportedSoundtrack(again), null); // the same length can be another song
  validate(again);
});

test('the Export button names what the MP4 will carry', () => {
  const quiet: Clip[] = [{...clip, muted: true}, {...clip, id: 'b', volume: 0}];
  assert.deepEqual(exportAudio(cut()), {silent: false, label: 'Export MP4 with camera audio.'});
  const mixed: Soundtrack = {...track, includeInExport: true};
  assert.match(exportAudio(cut(mixed)).label, /camera audio and music/);
  assert.match(exportAudio(cut(track)).label, /camera audio\. The music is for the preview only/);
  assert.match(exportAudio(cut({...mixed, muted: true})).label, /camera audio\. The music is muted/);
  assert.equal(exportAudio(cut(mixed, quiet)).silent, false);
  assert.match(exportAudio(cut(mixed, quiet)).label, /music only/);
  for (const soundtrack of [undefined, track, {...mixed, muted: true}, {...mixed, volume: 0}]) {
    assert.equal(exportAudio(cut(soundtrack, quiet)).silent, true);
  }
  assert.match(exportAudio(cut(track, quiet)).label, /for the preview only\. This MP4 will be silent/);
  assert.equal(exportAudio(cut(track, [])).silent, false);
});

test('MP3, WAV and M4A are copied under new names and measured', async () => {
  const files = [
    await add('My song.wav', wav),
    await add('My song.wav', wav),
    await add('My song.MP3', generate('tone.mp3', tone, '-c:a', 'libmp3lame')),
    await add('My song.m4a', m4a),
  ];
  assert.equal(new Set(files.map(file => file.src)).size, files.length);
  assert.deepEqual((await imported()).map(name => 'music/' + name).sort(), files.map(file => file.src).sort());
  assert.deepEqual(files.map(file => file.name), ['My song.wav', 'My song.wav', 'My song.MP3', 'My song.m4a']);
  for (const file of files) {
    assert.ok(Math.abs(file.duration - 1.5) < 0.1, `${file.src} lasts ${file.duration} s`);
    validate(withMusic(cut(), file));
  }
  assert.deepEqual(await readFile(path.join(project, files[0].src)), await readFile(wav));
});

test('invalid and interrupted uploads leave nothing behind', async () => {
  const before = await imported();
  const text = path.join(originals, 'notes.txt');
  await writeFile(text, 'not music');
  const half = path.join(originals, 'half.m4a');
  const bytes = await readFile(m4a);
  await writeFile(half, bytes.subarray(0, bytes.length / 2));
  const picture = generate('picture.mp4', 'color=c=red:size=64x64:rate=30:duration=1');
  const lossless = generate('lossless.m4a', tone, '-c:a', 'alac'); // FFmpeg reads it, Chrome doesn't
  for (const [name, file] of [['song.mp3', text], ['song.wav', text], ['song.mp3', wav], ['song.m4a', half], ['song.m4a', picture], ['song.m4a', lossless]]) {
    await assert.rejects(add(name, file), /no music Studio can read/, name + ' from ' + path.basename(file));
  }
  for (const name of ['song.ogg', 'song.aac', 'song', '.mp3', '']) await assert.rejects(add(name, wav), /Choose an MP3/);
  const dropped = Readable.from((async function* (): AsyncGenerator<Buffer> {
    yield (await readFile(wav)).subarray(0, 4096);
    throw new Error('connection lost');
  })());
  await assert.rejects(importAudio('cut', 'music', 'song.wav', dropped), /connection lost/);
  assert.deepEqual(await imported(), before);
});

test('an import stays inside its own project', async () => {
  const elsewhere = path.join(root, 'elsewhere');
  await mkdir(elsewhere);
  await mkdir(path.join(root, 'videos', 'linked'));
  await symlink(elsewhere, path.join(root, 'videos', 'linked', 'music'), 'dir');
  await assert.rejects(importAudio('linked', 'music', 'song.wav', createReadStream(wav)), /outside this project/);
  await assert.rejects(importAudio('../elsewhere', 'music', 'song.wav', createReadStream(wav)), /bad project name/);
  assert.deepEqual(await readdir(elsewhere), []);
  const file = await add('../../escape.wav', wav);
  assert.equal(file.name, 'escape.wav');
  assert.ok(readSoundtrack(file));
});

test('an import creates nothing through a link, or for a project that is gone', async () => {
  const videos = path.join(root, 'videos');
  const target = path.join(root, 'link-target');
  await mkdir(target);
  await symlink(target, path.join(videos, 'shortcut'), 'dir');
  for (const name of ['shortcut', 'gone']) {
    await assert.rejects(importAudio(name, 'music', 'song.wav', createReadStream(wav)), /folder is missing, or is a link/, name);
  }
  assert.deepEqual(await readdir(target), []);
  await mkdir(path.join(videos, 'dangling'));
  await symlink(path.join(target, 'music'), path.join(videos, 'dangling', 'music'), 'dir');
  await assert.rejects(importAudio('dangling', 'music', 'song.wav', createReadStream(wav)), /link to a missing folder/);
  assert.deepEqual(await readdir(target), []);
  assert.equal((await readdir(videos)).includes('gone'), false);
});

test('an import creates the music folder, and can use a link inside the project', async () => {
  await mkdir(path.join(root, 'videos', 'fresh'));
  const first = await importAudio('fresh', 'music', 'song.wav', createReadStream(wav));
  assert.deepEqual(await readdir(path.join(root, 'videos', 'fresh', 'music')), [path.basename(first.src)]);
  const audio = path.join(root, 'videos', 'inner', 'audio');
  await mkdir(audio, {recursive: true});
  await symlink(audio, path.join(root, 'videos', 'inner', 'music'), 'dir');
  const second = await importAudio('inner', 'music', 'song.wav', createReadStream(wav));
  assert.deepEqual(await readdir(audio), [path.basename(second.src)]);
  const edit = included(second);
  assert.equal(await checkMusic('inner', edit), edit.soundtrack);
});

test('an export reads no music through a link out of the project', async () => {
  const file = await add('Linked.wav', wav);
  const edit = included(file);
  const copy = path.join(project, file.src);
  const moved = path.join(project, 'moved.wav');
  await rename(copy, moved);
  await symlink(moved, copy);
  assert.equal(await checkMusic('cut', edit), edit.soundtrack);
  await rm(copy);
  await symlink(wav, copy); // the same music, so only its place is wrong
  await assert.rejects(checkMusic('cut', edit), /“Linked\.wav” is a link to a file outside this project/);
  await symlink(project, path.join(root, 'videos', 'alias'), 'dir');
  await assert.rejects(checkMusic('alias', edit), /folder is missing, or is a link/);
});

test('an export stops when the music was replaced by a file of another length', async () => {
  const file = await add('Evening.wav', wav);
  const edit = included(file);
  await copyFile(generate('longer.wav', tone.replace('duration=1.5', 'duration=3')), path.join(project, file.src));
  await assert.rejects(checkMusic('cut', edit), /“Evening\.wav” was replaced: the file lasts 3\.00 s, not 1\.50 s/);
  await copyFile(wav, path.join(project, file.src));
  assert.equal(await checkMusic('cut', edit), edit.soundtrack);
});

test('an export stops only when included music is missing or damaged', async () => {
  const file = await add('Morning.wav', wav);
  const edit = included(file);
  assert.equal(await checkMusic('cut', edit), edit.soundtrack);
  assert.equal(await checkMusic('cut', cut()), null);
  assert.equal(await checkMusic('cut', withMusic(cut(), file)), null); // there, but for the preview only
  await writeFile(path.join(project, file.src), 'damaged');
  await assert.rejects(checkMusic('cut', edit), /“Morning\.wav” is missing or can’t be read/);
  await rm(path.join(project, file.src));
  await assert.rejects(checkMusic('cut', edit), /“Morning\.wav” is missing or can’t be read/);
  for (const unused of [{includeInExport: undefined}, {includeInExport: false}, {muted: true}, {volume: 0}]) {
    assert.equal(await checkMusic('cut', cut({...file, includeInExport: true, ...unused})), null); // not needed, so not missed
  }
});
