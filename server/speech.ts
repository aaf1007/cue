// The words spoken in a recording or a sound, with the time of each: read on this Mac by Apple's own speech recognition, so
// nothing is uploaded. Desktop shares recording transcripts but keeps sound transcripts in the video.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createWriteStream} from 'node:fs';
import {promisify} from 'node:util';
import type {SpokenWord} from '../shared/captions.ts';
import {macTool, type MacTool} from './macTool.ts';
import {renderSource} from './media.ts';
import {DESKTOP, projectPath} from './paths.ts';

const run = promisify(execFile);

// Prints the words as JSON. The model for a language is Apple's own and is fetched by the system if this Mac lacks it.
export const LISTEN: MacTool = {
  name: 'listen',
  needs: 'macOS 26 or later',
  source: process.env.CUE_PREBUILT_TOOLS === '1' ? '' : `
import AVFoundation
import Speech

struct Word: Encodable { let from: Double; let to: Double; let text: String }

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\\n").utf8))
  exit(1)
}

@main struct Main {
  static func main() async {
    guard #available(macOS 26.0, *), SpeechTranscriber.isAvailable else { fail("Speech can’t be read on this Mac: it needs macOS 26 and Apple silicon.") }
    do {
      let speech = SpeechTranscriber(locale: Locale(identifier: CommandLine.arguments[2]), transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
      if let model = try await AssetInventory.assetInstallationRequest(supporting: [speech]) { try await model.downloadAndInstall() }
      let analyzer = SpeechAnalyzer(modules: [speech])
      let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
      async let heard: [Word] = {
        var words: [Word] = []
        for try await result in speech.results {
          for run in result.text.runs {
            guard let time = run.audioTimeRange else { continue }
            words.append(Word(from: time.start.seconds, to: time.end.seconds, text: String(result.text[run.range].characters)))
          }
        }
        return words
      }()
      if let end = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: end) } else { await analyzer.cancelAndFinishNow() }
      print(String(decoding: try JSONEncoder().encode(try await heard), as: UTF8.self))
    } catch { fail("The speech could not be read: \\(error.localizedDescription)") }
  }
}
`,
};

// One entry a word. The Mac gives some as two pieces ("don", "'t") and some two at a time, each piece with its spaces.
export function asWords(pieces: SpokenWord[]): SpokenWord[] {
  const words: SpokenWord[] = [];
  let open = false; // the last word goes on in the next piece
  const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;
  for (const {from, to, text} of pieces) {
    const parts = text.match(/\S+/g) ?? [];
    const each = (to - from) / Math.max(1, parts.join('').length);
    let at = from;
    parts.forEach((part, i) => {
      const end = at + each * part.length;
      const last = words.at(-1);
      if (i === 0 && open && !/^\s/.test(text) && last) words[words.length - 1] = {from: last.from, to: round(end), text: last.text + part};
      else words.push({from: round(at), to: round(end), text: part});
      at = end;
    });
    if (text) open = !/\s$/.test(text) && (parts.length > 0 || open);
  }
  return words;
}

async function listen(file: string): Promise<SpokenWord[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-speech-'));
  const wav = path.join(dir, 'speech.wav');
  try {
    const {stdout} = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], {timeout: 20_000});
    if (!stdout.trim()) return []; // it has no sound
    // Sound that starts after the picture keeps its place: the times are the recording's own.
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '16000', wav], {timeout: 300_000});
    if ((await fs.stat(wav)).size < 4000) return []; // under a tenth of a second
    return asWords(JSON.parse(await macTool(LISTEN, [wav, 'en-US'])) as SpokenWord[]);
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}

type Kept = Record<string, {key: string; words: SpokenWord[]}>;
let turn: Promise<unknown> = Promise.resolve(); // one file at a time, whatever asks

type Recording = {file: string; key: string; store: string; kept: Kept; cached?: SpokenWord[]};

async function recording(project: string, src: string): Promise<Recording> {
  if (!/^(raw|sounds)\/(?!\.{1,2}$)[^/\\\0]+$/i.test(src)) throw new Error('That is not a recording or a sound of this project.');
  const file = projectPath(project, await renderSource(project, src));
  const stat = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`${path.basename(src)} is missing.`);
  });
  if (!stat.isFile()) throw new Error(`${path.basename(src)} is missing.`);
  const key = `${path.basename(path.dirname(file))}:${stat.size}:${stat.mtimeMs}`;
  const store = projectPath(project, DESKTOP && /^sounds\//i.test(src) ? '.studio/sound-speech.json' : '.studio/speech.json');
  const json = await fs.readFile(store, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const kept = JSON.parse(json) as Kept;
  const entry = kept[src];
  const data = {file, key, store, kept};
  if (entry?.key !== key || !Array.isArray(entry.words)) return data;
  if (entry.words.some(word => !word || typeof word.text !== 'string' || !Number.isFinite(word.from) ||
      !Number.isFinite(word.to) || word.from < 0 || word.to < word.from)) return data;
  return {...data, cached: entry.words.map(({text, from, to}) => ({text, from, to}))};
}

// Search and the consent screen must never trigger an Apple model download.
export async function cachedSpeech(project: string, src: string): Promise<SpokenWord[]> {
  return (await recording(project, src)).cached ?? [];
}

export function speechIn(project: string, src: string): Promise<SpokenWord[]> {
  const next = turn.then(async () => {
    const {file, key, store, kept, cached} = await recording(project, src);
    if (cached) return cached;
    const words = await listen(file);
    await fs.mkdir(path.dirname(store), {recursive: true});
    const temporary = store + '.' + randomUUID();
    try {
      await fs.writeFile(temporary, JSON.stringify({...kept, [src]: {key, words}}), {flag: 'wx'});
      await fs.rename(temporary, store);
    } finally {
      await fs.rm(temporary, {force: true});
    }
    return words;
  });
  turn = next.catch(() => {});
  return next;
}

// What was said into the message box. The recording is gone once it is read.
export async function dictated(stream: Readable): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-dictation-'));
  try {
    const file = path.join(dir, 'said.webm');
    await pipeline(stream, createWriteStream(file));
    return (await listen(file)).map((word) => word.text).join(' ');
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}
