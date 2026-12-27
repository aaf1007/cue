import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {isStudioSound, playedSounds, soundName} from '../shared/sounds.ts';
import {exportedSoundtrack, sameLength, type MusicFile} from '../shared/soundtrack.ts';
import type {EditDoc, SoundName, Soundtrack} from '../shared/types.ts';
import {STATE, mediaUrl, projectPath} from './paths.ts';
import {makeSound} from './soundMaker.ts';

const run = promisify(execFile);

// What both Chrome (the preview) and FFmpeg (the export) play. Raw .aac is left out: it stores neither its
// length nor a seek index, so a trim could land in a different place in each.
const IMPORTS = ['.mp3', '.wav', '.m4a'];
const FORMATS: Record<string, {demuxer: string; codec: RegExp}> = {
  '.webm': {demuxer: 'matroska,webm', codec: /^opus$/}, // only what the browser records from the microphone
  '.flac': {demuxer: 'flac', codec: /^flac$/}, // only Studio's own copies
  '.mp3': {demuxer: 'mp3', codec: /^mp3$/},
  '.wav': {demuxer: 'wav', codec: /^pcm_(?:u8|s16le|s24le|s32le|f32le)$/},
  '.m4a': {demuxer: 'mov', codec: /^aac$/},
};

type Probe = {
  streams?: {codec_name?: string; sample_rate?: string; duration?: string; channels?: number}[];
  format?: {duration?: string};
};

// Reads the file as what its extension says, and nothing it might point to.
const only = (file: string): string[] => ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS[path.extname(file)].demuxer];

// The seconds and channels of audio in a file whose content matches its extension. Throws for anything else. A recording
// from the microphone doesn't say how long it is (0): its stereo copy does.
async function measure(file: string): Promise<{seconds: number; channels?: number}> {
  const {codec} = FORMATS[path.extname(file)];
  const {stdout} = await run('ffprobe', [
    ...only(file), '-select_streams', 'a:0',
    '-show_entries', 'format=duration:stream=codec_name,sample_rate,duration,channels', '-of', 'json', file,
  ], {timeout: 20_000});
  const {streams, format} = JSON.parse(stdout) as Probe;
  const audio = streams?.[0];
  const seconds = Number(audio?.duration) || Number(format?.duration);
  const timed = seconds > 0 && Number.isFinite(seconds);
  if (!audio || !codec.test(audio.codec_name ?? '') || !(Number(audio.sample_rate) > 0) || !(timed || path.extname(file) === '.webm')) {
    throw new Error('No supported audio track.');
  }
  return {seconds: timed ? seconds : 0, channels: audio.channels};
}

// A sound is kept as stereo FLAC, which starts at once and on the same sample in Chrome and in FFmpeg. One channel goes to
// both sides as it is: the renderer would make it 3 dB quieter than the preview plays it. The blocks are short because the
// renderer changes the volume once a block: a WAV has 85 ms of sound in each, and its fades would come out in steps.
const LONGEST_SOUND = 600; // seconds
const BLOCK = 512; // samples, about 11 ms
async function toStereo(file: string, channels: number | undefined, out: string): Promise<void> {
  await run('ffmpeg', [
    '-nostdin', ...only(file), '-i', file, '-map', '0:a:0', '-af', channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo',
    '-ar', '48000', '-c:a', 'flac', '-sample_fmt', 's16', '-frame_size', String(BLOCK), '-fflags', '+bitexact', '-map_metadata', '-1', out,
  ], {timeout: 60_000});
}

// What a microphone the Mac keeps from the browser sends: samples, all of them nothing.
async function isSilent(file: string): Promise<boolean> {
  const {stderr} = await run('ffmpeg', ['-nostdin', '-protocol_whitelist', 'file,pipe', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], {timeout: 60_000});
  return Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? 0) < -80;
}

// The project's real folder. The library itself can be anywhere, also behind a link. A project that is a
// link is refused: the picker doesn't list it, and its files would land outside the library.
async function projectRoot(project: string): Promise<string> {
  const dir = projectPath(project);
  const folder = await fs.lstat(dir).catch(() => null);
  if (!folder?.isDirectory()) throw new Error('This project’s folder is missing, or is a link to another folder.');
  return fs.realpath(dir);
}

// Stream into a private temporary file and measure it before it gets its name in music/ or sounds/. The name is
// generated, so an import never replaces a file that an earlier cut or an undo still needs.
const FOLDERS = {music: 'music', sound: 'sounds', voice: 'sounds'} as const; // voice: recorded or made here, not a file of the creator's
export async function importAudio(project: string, kind: keyof typeof FOLDERS, filename: string, stream: Readable): Promise<MusicFile> {
  const extension = path.extname(filename).toLowerCase();
  if (!(kind === 'voice' ? ['.webm', '.wav'] : IMPORTS).includes(extension)) throw new Error(`Choose an MP3, WAV or M4A ${kind} file.`);
  const root = await projectRoot(project);
  const folder = FOLDERS[kind];
  const dir = path.join(root, folder);
  await fs.mkdir(dir).catch((error: NodeJS.ErrnoException): void => {
    if (error.code !== 'EEXIST') throw error; // a link counts as existing, so nothing is made at its target
  });
  const real = await fs.realpath(dir).catch(() => '');
  if (!real.startsWith(root + path.sep)) throw new Error(`The ${folder} folder is a link to a missing folder, or to one outside this project.`);
  const id = randomUUID();
  const temp = path.join(dir, '.import-' + id + extension);
  const stereo = path.join(dir, '.stereo-' + id + '.flac');
  const unreadable = (): never => {
    throw new Error(kind === 'voice' ? 'The recording is empty. Check the microphone and record again.' : `This file has no ${kind} Studio can read. Choose an MP3, a PCM WAV or an AAC M4A.`);
  };
  try {
    await pipeline(stream, createWriteStream(temp, {flags: 'wx'}));
    let [ready, {seconds: duration, channels}] = [temp, await measure(temp).catch(unreadable)];
    if (kind !== 'music') {
      const tooLong = (): void => {
        if (duration > LONGEST_SOUND) throw new Error(`This ${kind === 'voice' ? 'recording' : 'sound'} is longer than ${LONGEST_SOUND / 60} minutes. ${kind === 'voice' ? 'Record it in parts.' : 'Import it as music, or a shorter part of it.'}`);
      };
      tooLong();
      ready = stereo;
      await toStereo(temp, channels, stereo).catch(unreadable);
      ({seconds: duration} = await measure(stereo).catch(unreadable));
      tooLong();
      if (kind === 'voice' && await isSilent(stereo)) throw new Error('The recording is silent. In System Settings, under Privacy & Security, let your browser use the microphone, and check which one is picked.');
    }
    const src = folder + '/' + id + path.extname(ready);
    await fs.rename(ready, path.join(root, src));
    return {src, name: path.basename(filename, kind === 'voice' ? extension : '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200), duration};
  } finally {
    await Promise.all([temp, stereo].map(file => fs.rm(file, {force: true})));
  }
}

// What stops an export from mixing in an imported file, or '' when nothing does.
async function fileProblem(project: string, src: string, duration: number): Promise<string> {
  const root = await projectRoot(project);
  const file = path.join(root, src);
  const real = await fs.realpath(file).catch(() => null);
  if (real && !real.startsWith(root + path.sep)) return 'is a link to a file outside this project.';
  const seconds = await measure(file).then(found => found.seconds, () => null);
  if (seconds === null) return 'is missing or can’t be read.';
  if (sameLength(seconds, duration)) return '';
  return 'was replaced: the file lasts ' + seconds.toFixed(2) + ' s, not ' + duration.toFixed(2) + ' s as in this cut.';
}

// Before an export: the music it has to mix in, or null when there is none. Music for the preview only is never
// looked at, so a missing file can't stop the export. Included music that can't be read, or is no longer the
// file the cut was made with, stops it rather than leave the MP4 wrong.
export async function checkMusic(project: string, edit: EditDoc): Promise<Soundtrack | null> {
  const track = exportedSoundtrack(edit);
  const problem = track && await fileProblem(project, track.src, track.duration);
  if (problem) {
    throw new Error('The music “' + track.name + '” ' + problem + ' In Sounds, under Music, choose the file again and include it, or turn off “Include music in exports”, then export.');
  }
  return track;
}

// The same for the sounds it plays: where to find each one. Studio's own can't be missing.
export async function checkSounds(project: string, edit: EditDoc): Promise<string[]> {
  const files = new Map(playedSounds(edit).map(({sound}) => [sound.src, sound]));
  for (const [src, sound] of files) {
    const problem = isStudioSound(src) ? '' : await fileProblem(project, src, sound.duration!);
    if (problem) throw new Error('The sound “' + soundName(sound) + '” ' + problem + ' Take it off the timeline, then export. You can import it again in Sounds.');
  }
  return [...files.keys()];
}

export const soundUrl = (project: string, src: string, origin: string): string =>
  isStudioSound(src) ? `${origin}/api/sounds/${src}.flac` : mediaUrl(project, src, origin);

// The file of one of Studio's own sounds, made when it is first asked for.
const SOUNDS = path.join(STATE, 'sounds');
const made = new Map<SoundName, Promise<void>>();
export async function studioSound(name: string): Promise<{root: string; file: string}> {
  if (!isStudioSound(name)) throw new Error('No such sound: ' + name);
  const file = name + '.flac';
  if (!made.has(name)) {
    const making = (async () => {
      const [wav, flac] = ['.wav', '.flac'].map(end => path.join(SOUNDS, '.' + randomUUID() + end));
      await fs.mkdir(SOUNDS, {recursive: true});
      try {
        await fs.writeFile(wav, makeSound(name));
        await toStereo(wav, 2, flac);
        await fs.rename(flac, path.join(SOUNDS, file));
      } finally {
        await Promise.all([wav, flac].map(one => fs.rm(one, {force: true})));
      }
    })();
    made.set(name, making);
    making.catch(() => made.delete(name)); // tried again next time
  }
  await made.get(name);
  return {root: SOUNDS, file};
}
