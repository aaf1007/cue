import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {exportedSoundtrack, sameLength, type MusicFile} from '../shared/soundtrack.ts';
import type {EditDoc, Soundtrack} from '../shared/types.ts';
import {projectPath} from './paths.ts';

const run = promisify(execFile);

// What both Chrome (the preview) and FFmpeg (the export) play. Raw .aac is left out: it stores neither its
// length nor a seek index, so a trim could land in a different place in each.
const FORMATS: Record<string, {demuxer: string; codec: RegExp}> = {
  '.mp3': {demuxer: 'mp3', codec: /^mp3$/},
  '.wav': {demuxer: 'wav', codec: /^pcm_(?:u8|s16le|s24le|s32le|f32le)$/},
  '.m4a': {demuxer: 'mov', codec: /^aac$/},
};

type Probe = {
  streams?: {codec_name?: string; sample_rate?: string; duration?: string}[];
  format?: {duration?: string};
};

// The seconds of audio in a file whose content matches its extension. Throws for anything else.
async function musicSeconds(file: string): Promise<number> {
  const {demuxer, codec} = FORMATS[path.extname(file)];
  const {stdout} = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', demuxer, '-select_streams', 'a:0',
    '-show_entries', 'format=duration:stream=codec_name,sample_rate,duration', '-of', 'json', file,
  ], {timeout: 20_000});
  const {streams, format} = JSON.parse(stdout) as Probe;
  const audio = streams?.[0];
  const seconds = Number(audio?.duration) || Number(format?.duration);
  if (!audio || !codec.test(audio.codec_name ?? '') || !(Number(audio.sample_rate) > 0) || !(seconds > 0 && Number.isFinite(seconds))) {
    throw new Error('No supported audio track.');
  }
  return seconds;
}

// The project's real folder. The library itself can be anywhere, also behind a link. A project that is a
// link is refused: the picker doesn't list it, and its music would land outside the library.
async function projectRoot(project: string): Promise<string> {
  const dir = projectPath(project);
  const folder = await fs.lstat(dir).catch(() => null);
  if (!folder?.isDirectory()) throw new Error('This project’s folder is missing, or is a link to another folder.');
  return fs.realpath(dir);
}

// Stream into a private temporary file and measure it before it gets its name in music/. The name is
// generated, so an import never replaces a file that an earlier cut or an undo still needs.
export async function importMusic(project: string, filename: string, stream: Readable): Promise<MusicFile> {
  const extension = path.extname(filename).toLowerCase();
  if (!Object.hasOwn(FORMATS, extension)) throw new Error('Choose an MP3, WAV or M4A music file.');
  const root = await projectRoot(project);
  const dir = path.join(root, 'music');
  await fs.mkdir(dir).catch((error: NodeJS.ErrnoException): void => {
    if (error.code !== 'EEXIST') throw error; // a link counts as existing, so nothing is made at its target
  });
  const real = await fs.realpath(dir).catch(() => '');
  if (!real.startsWith(root + path.sep)) throw new Error('The music folder is a link to a missing folder, or to one outside this project.');
  const file = randomUUID() + extension;
  const temp = path.join(dir, '.import-' + file);
  try {
    await pipeline(stream, createWriteStream(temp, {flags: 'wx'}));
    const duration = await musicSeconds(temp).catch(() => {
      throw new Error('This file has no music Studio can read. Choose an MP3, a PCM WAV or an AAC M4A.');
    });
    await fs.rename(temp, path.join(dir, file));
    return {src: 'music/' + file, name: path.basename(filename).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200), duration};
  } finally {
    await fs.rm(temp, {force: true});
  }
}

// Before an export: the music it has to mix in, or null when there is none. Music for the preview only is never
// looked at, so a missing file can't stop the export. Included music that can't be read, or is no longer the
// file the cut was made with, stops it rather than leave the MP4 wrong.
export async function checkMusic(project: string, edit: EditDoc): Promise<Soundtrack | null> {
  const track = exportedSoundtrack(edit);
  if (!track) return null;
  const problem = (text: string): Error =>
    new Error('The music “' + track.name + '” ' + text + ' In Soundtrack, choose the file again and include it, or turn off “Include music in MP4”, then export.');
  const root = await projectRoot(project);
  const file = path.join(root, track.src);
  const real = await fs.realpath(file).catch(() => null);
  if (real && !real.startsWith(root + path.sep)) throw problem('is a link to a file outside this project.');
  const seconds = await musicSeconds(file).catch(() => null);
  if (seconds === null) throw problem('is missing or can’t be read.');
  if (!sameLength(seconds, track.duration)) {
    throw problem('was replaced: the file lasts ' + seconds.toFixed(2) + ' s, not ' + track.duration.toFixed(2) + ' s as in this cut.');
  }
  return track;
}
