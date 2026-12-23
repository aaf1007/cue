// Text read aloud on this Mac by Kokoro (Apache 2.0, so its voices may be used in any video). The model is downloaded once,
// when the creator asks for it, and only the exact files named here are ever used.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {SPEECH, isVoice, type VoiceModel} from '../shared/voices.ts';
import {STATE} from './paths.ts';

const run = promisify(execFile);
const HOME = path.join(STATE, 'voices');
const FROM = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/';
const FILES = [
  {name: 'kokoro-v1.0.fp16.onnx', bytes: 177_464_787, sha256: 'c1610a859f3bdea01107e73e50100685af38fff88f5cd8e5c56df109ec880204'},
  {name: 'voices-v1.0.bin', bytes: 28_214_398, sha256: 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'},
];
const total = FILES.reduce((sum, {bytes}) => sum + bytes, 0);
const place = (name: string): string => path.join(HOME, name);

let download: {done: number} | null = null;
let failed = '';

export async function voiceModel(): Promise<VoiceModel> {
  if (download) return {state: 'downloading', done: download.done, total};
  const sizes = await Promise.all(FILES.map(({name}) => fs.stat(place(name)).then(({size}) => size, () => 0)));
  const ready = sizes.every((size, i) => size === FILES[i].bytes);
  return {state: ready ? 'ready' : 'missing', done: 0, total, ...(failed && !ready ? {error: failed} : {})};
}

// Each file gets its name once all of it is here and it is the one expected.
async function fetchModel(progress: {done: number}): Promise<void> {
  await fs.mkdir(HOME, {recursive: true});
  for (const {name, bytes, sha256} of FILES) {
    if ((await fs.stat(place(name)).then(({size}) => size, () => 0)) === bytes) {
      progress.done += bytes;
      continue;
    }
    const part = place(name + '.part');
    try {
      const answer = await fetch(FROM + name);
      if (!answer.ok || !answer.body) throw new Error(`the download answered ${answer.status}`);
      const hash = createHash('sha256');
      let size = 0;
      await pipeline(Readable.fromWeb(answer.body as import('node:stream/web').ReadableStream), new Transform({
        transform(chunk: Buffer, _encoding, next) {
          size += chunk.length;
          progress.done += chunk.length;
          hash.update(chunk);
          next(size > bytes ? new Error('the file is not the expected one') : null, chunk);
        },
      }), createWriteStream(part));
      if (hash.digest('hex') !== sha256) throw new Error('the file is not the expected one');
      await fs.rename(part, place(name));
    } finally {
      await fs.rm(part, {force: true});
    }
  }
}

export async function downloadVoices(): Promise<VoiceModel> {
  if (!download && (await voiceModel()).state === 'missing') {
    const progress = (download = {done: 0});
    failed = '';
    void fetchModel(progress).catch((error: Error) => {
      failed = `The voices were not downloaded: ${error.message}. Try again.`;
    }).finally(() => {
      download = null;
    });
  }
  return voiceModel();
}

// Its pronunciation data has to be under a short path, or it isn't found.
const READER = `
import json, os, shutil, sys, tempfile, wave
import espeakng_loader
import numpy as np
from kokoro_onnx import EspeakConfig, Kokoro
job = json.load(sys.stdin)
data = espeakng_loader.get_data_path()
if len(data) > 100:
    short = os.path.join(tempfile.gettempdir(), "studio-espeak")
    if not os.path.exists(os.path.join(short, "phontab")):
        shutil.rmtree(short, ignore_errors=True)
        shutil.copytree(data, short)
    data = short
kokoro = Kokoro(job["model"], job["voices"], espeak_config=EspeakConfig(lib_path=espeakng_loader.get_library_path(), data_path=data))
sound, rate = kokoro.create(job["text"], voice=job["voice"], speed=job["speed"], lang="en-gb" if job["voice"][0] == "b" else "en-us")
with wave.open(job["out"], "wb") as out:
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(rate)
    out.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())
`;
const PYTHON = ['run', '--no-project', '--isolated', '--python', '3.12', '--exclude-newer', '2026-12-20T00:00:00Z', '--with', 'kokoro-onnx==0.6.1', 'python', '-I'];

// The text as a WAV.
export async function readAloud({text, voice, speed}: {text?: unknown; voice?: unknown; speed?: unknown}): Promise<Buffer> {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words) throw new Error('Write what to say first.');
  if (words.length > SPEECH.letters) throw new Error(`That is longer than ${SPEECH.letters} letters. Make it in parts.`);
  if (!isVoice(voice)) throw new Error('No such voice.');
  if ((await voiceModel()).state !== 'ready') throw new Error('Download the voices first.');
  const pace = Math.min(SPEECH.fastest, Math.max(SPEECH.slowest, Number(speed) || 1));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-voice-'));
  try {
    const script = path.join(dir, 'read.py');
    const out = path.join(dir, 'read.wav');
    await fs.writeFile(script, READER);
    const reading = run('uv', [...PYTHON, script], {cwd: dir, timeout: 300_000, maxBuffer: 2 ** 24});
    reading.child.stdin?.on('error', () => {}); // it failed before it read the job: the exit says why
    reading.child.stdin?.end(JSON.stringify({text: words, voice, speed: pace, out, model: place(FILES[0].name), voices: place(FILES[1].name)}));
    await reading.catch((error: NodeJS.ErrnoException & {stderr?: string}) => {
      if (error.code === 'ENOENT') throw new Error('Text to speech needs uv. Install it with “brew install uv”, then try again.');
      console.error('Text to speech failed: ' + (error.stderr || error.message));
      throw new Error('The voice could not be made: ' + (error.stderr?.trim().split('\n').at(-1) || error.message));
    });
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}
