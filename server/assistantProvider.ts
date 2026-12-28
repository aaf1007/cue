import {execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {FRAMES, type Effort, type ShotFocus, type StudioModel} from '../shared/assistant.ts';
import type {Clip, MediaInfo} from '../shared/types.ts';
import {projectPath} from './paths.ts';
import {codexArgs, runCli} from './providers.ts';
import {protectedSources} from './privacy.ts';

const run = promisify(execFile);
export type Sample = {description: string; jpeg: Buffer; alias?: string; reference?: true; cells?: number};
type Shot = {src: string; at: number; id: string};

// JPEG viewers decode full-range BT.601. Carrying the source matrix through
// the resize shifts saturated colors in HD recordings tagged BT.709.
export function jpegScale(width:number, height:number):string {
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease:out_color_matrix=bt601:out_range=full`;
}

// With nothing on the timeline yet, a first cut's moments are picked by these stills alone. Every recording gets one,
// and the longer ones get what is left, about one for every two seconds at most.
function survey(media: MediaInfo[]): Shot[] {
  const seconds = media.reduce((sum, m) => sum + m.duration, 0);
  const spare = Math.max(0, FRAMES.clips - media.length);
  return media.flatMap(({src, duration}) => {
    const count = 1 + (Math.floor(Math.min(duration / 2, spare * duration / seconds)) || 0);
    return Array.from({length: count}, (_, i) => ({src, at: duration * (i + 0.5) / count, id: src}));
  });
}

// Another use of the same recording may overlap a privacy mask. Don't send any
// copy of that recording, even when the other clip has no masks of its own.
export function frameCandidates(clips: Clip[], media: MediaInfo[], focus?: ShotFocus): Shot[] {
  if (!clips.length) return survey(media);
  const isProtected = protectedSources(clips, media);
  return clips.filter(c => !isProtected(c.src)).map(c => {
    const at = focus?.id === c.id ? focus.at : undefined;
    return {src:c.src, at:at !== undefined && at >= c.in && at < c.out ? at : (c.in + c.out) / 2, id:c.id};
  });
}

// Frames are attached only to a message sent with "Send frames" on. A few small stills stand for each recording, so
// the originals never leave this Mac.
type FrameOptions = {aliases?: ReadonlyMap<string, string>; focus?: ShotFocus; limit?: number};
export async function sampleFrames(project: string, clips: Clip[], media: MediaInfo[], signal: AbortSignal,
  {aliases, focus, limit = clips.length ? FRAMES.cut : FRAMES.clips}: FrameOptions = {}): Promise<Sample[]> {
  const candidates = frameCandidates(clips, media, focus);
  const count = Math.min(limit, candidates.length);
  const shots = Array.from({length: count}, (_, i) => candidates[Math.round(i * (candidates.length - 1) / Math.max(1, count - 1))]);
  // Trade the nearest interior sample for the selection, only after filtering
  // protected recordings. Keep the first and last shots and the same budget.
  if (focus && count > 2 && count < candidates.length) {
    const index = candidates.findIndex(shot => shot.id === focus.id);
    if (index >= 0 && !shots.includes(candidates[index])) {
      const nearest = Math.round(index * (count - 1) / (candidates.length - 1));
      shots[Math.max(1, Math.min(count - 2, nearest))] = candidates[index];
    }
  }
  return readStills(project, shots, media, signal, {aliases});
}

export function referenceFrames(project: string, media: MediaInfo, times: number[], signal: AbortSignal): Promise<Sample[]> {
  const shots = times.map(at => ({src:media.src, at, id:'Style reference'}));
  return readStills(project, shots, [media], signal, {reference:true});
}

async function readStills(project: string, shots: Shot[], media: MediaInfo[], signal: AbortSignal,
  {aliases, reference}: {aliases?: ReadonlyMap<string, string>; reference?: true}): Promise<Sample[]> {
  const bySrc = new Map(media.map(m => [m.src, m]));
  const read = async (shot: Shot): Promise<Sample[]> => {
    // The desktop preview samples the verified originals, never a stale proxy.
    const label = aliases ? aliases.get(shot.src) : shot.id;
    if (aliases && (!label || !bySrc.has(shot.src))) return [];
    const proxy = aliases || reference ? undefined : bySrc.get(shot.src)?.proxy;
    const src = proxy ?? shot.src;
    // Recordings that share a stem have hashed proxies in by-source/. Only the media list can point there, not a clip.
    const hashedProxy = /^proxies\/by-source\/[0-9a-f]{40}\.mp4$/.test(proxy ?? '');
    if (!hashedProxy && !/^(?:raw|proxies|mezz|capcut\/shots)\/[^/]+\.(mov|mp4|m4v|mkv|webm)$/i.test(src)) return [];
    try {
      const {stdout} = await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-threads', '2', '-protocol_whitelist', 'file,pipe', '-ss', String(shot.at), '-i', projectPath(project, src),
        '-frames:v', '1', '-vf', jpegScale(320,384), '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
      ], {encoding: 'buffer', timeout: 15000, signal});
      if (stdout.length) return [{
        description: label + ' at ' + shot.at.toFixed(2) + (reference ? 's' : 's in source'), jpeg: stdout,
        ...(reference && {reference}),
        ...(aliases ? {alias: label} : {}),
      }];
    } catch {
      signal.throwIfAborted();
    }
    return [];
  };
  // Six at once on two threads each: a 4K recording just imported has no preview copy yet, and one ffmpeg with every
  // core to itself is slower than several that share them.
  const samples: Sample[] = [];
  for (let i = 0; i < shots.length; i += 6) {
    signal.throwIfAborted();
    samples.push(...(await Promise.all(shots.slice(i, i + 6).map(read))).flat());
  }
  return samples;
}

type ProviderInput = {
  model: StudioModel; effort?: Effort; prompt: string; samples: Sample[]; signal: AbortSignal;
  beforeDispatch?: () => Promise<void>;
  timeoutMs?: number;
  onUsage?: (usage: {inputTokens:number; cachedTokens:number; outputTokens:number}) => void;
};

function parseOutput(model: StudioModel, text: string, onUsage?: ProviderInput['onUsage']): string {
  if (model.provider === 'Claude') {
    const result = JSON.parse(text.trim().split('\n').at(-1)!);
    if (result.is_error || !result.result) throw new Error(result.result || 'No answer from Claude.');
    return String(result.result);
  }
  const events = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const usage = events.findLast(event => event.type === 'turn.completed')?.usage;
  if (onUsage && usage && Number.isSafeInteger(usage.input_tokens) && Number.isSafeInteger(usage.output_tokens)) {
    onUsage({inputTokens:usage.input_tokens, cachedTokens:usage.cached_input_tokens ?? 0, outputTokens:usage.output_tokens});
  }
  const answer = events.findLast(e => e.type === 'item.completed' && e.item?.type === 'agent_message')?.item.text;
  if (!answer) throw new Error(events.findLast(e => e.type === 'error')?.message || 'No answer from Codex.');
  return answer;
}

// Each turn receives explicit, project-scoped history. A provider never runs in
// the user's video folder and has no direct edit tool on the live cut.
export async function runProvider({model, effort, prompt, samples, signal, beforeDispatch, timeoutMs, onUsage}: ProviderInput): Promise<string> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-agent-'));
  try {
    const claude = model.provider === 'Claude';
    const args = claude
      ? ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '', '--setting-sources', '', '--no-session-persistence', '--model', model.id,
          ...(effort ? ['--effort', effort] : [])]
      : [...codexArgs('chat'), '--model', model.id, ...(effort ? ['--effort',effort] : []), '--json'];
    let input = prompt;
    const attachments: {file: string; jpeg: Buffer}[] = [];
    if (samples.length && claude) {
      args.push('--input-format', 'stream-json');
      const images = samples.flatMap(({description, jpeg}) => [
        {type: 'text', text: description},
        {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64')}},
      ]);
      input = JSON.stringify({type: 'user', message: {role: 'user', content: [{type: 'text', text: prompt}, ...images]}});
    } else if (!claude) {
      for (const [i, sample] of samples.entries()) {
        const file = path.join(cwd, i + '.jpg');
        if (beforeDispatch) attachments.push({file, jpeg: sample.jpeg});
        else await fs.writeFile(file, sample.jpeg);
        args.push('--image', file);
      }
      args.push('-');
    }
    signal.throwIfAborted();
    return await runCli(model.provider, args, input, {
      cwd, signal, timeout: timeoutMs ?? 240000, label: model.label, answer: output => parseOutput(model, output, onUsage),
      beforeDispatch: beforeDispatch && (async () => {
        await beforeDispatch();
        signal.throwIfAborted();
        // No preview images on disk during login. Stage only the bounded,
        // approved JPEGs, without yielding again before the CLI starts.
        for (const {file, jpeg} of attachments) writeFileSync(file, jpeg, {flag: 'wx', mode: 0o600});
      }),
    });
  } finally {
    await fs.rm(cwd, {recursive: true, force: true});
  }
}
