import {spawn, execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {FRAMES, type Effort, type StudioModel} from '../shared/assistant.ts';
import type {Clip, MediaInfo} from '../shared/types.ts';
import {projectPath} from './paths.ts';
import {protectedSources} from './privacy.ts';

const run = promisify(execFile);
export type Sample = {description: string; jpeg: Buffer};
type Shot = {src: string; at: number; id: string};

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
export function frameCandidates(clips: Clip[], media: MediaInfo[]): Shot[] {
  if (!clips.length) return survey(media);
  const isProtected = protectedSources(clips, media);
  return clips.filter(c => !isProtected(c.src)).map(c => ({src: c.src, at: (c.in + c.out) / 2, id: c.id}));
}

// Frames are attached only to a message sent with "Send frames" on. A few small stills stand for each recording, so
// the originals never leave this Mac.
export async function sampleFrames(project: string, clips: Clip[], media: MediaInfo[], signal: AbortSignal): Promise<Sample[]> {
  const bySrc = new Map(media.map(m => [m.src, m]));
  const candidates = frameCandidates(clips, media);
  const count = Math.min(clips.length ? FRAMES.cut : FRAMES.clips, candidates.length);
  const shots = Array.from({length: count}, (_, i) => candidates[Math.round(i * (candidates.length - 1) / Math.max(1, count - 1))]);
  const read = async (shot: Shot): Promise<Sample[]> => {
    const proxy = bySrc.get(shot.src)?.proxy;
    const src = proxy ?? shot.src;
    // Recordings that share a stem have hashed proxies in by-source/. Only the media list can point there, not a clip.
    const hashedProxy = /^proxies\/by-source\/[0-9a-f]{40}\.mp4$/.test(proxy ?? '');
    if (!hashedProxy && !/^(?:raw|proxies|mezz|capcut\/shots)\/[^/]+\.(mov|mp4|m4v|mkv|webm)$/i.test(src)) return [];
    try {
      const {stdout} = await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-threads', '2', '-protocol_whitelist', 'file,pipe', '-ss', String(shot.at), '-i', projectPath(project, src),
        '-frames:v', '1', '-vf', 'scale=320:384:force_original_aspect_ratio=decrease', '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
      ], {encoding: 'buffer', timeout: 15000, signal});
      if (stdout.length) return [{description: shot.id + ' at ' + shot.at.toFixed(2) + 's in source', jpeg: stdout}];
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

type ProviderInput = {model: StudioModel; effort?: Effort; prompt: string; samples: Sample[]; signal: AbortSignal};

function parseOutput(model: StudioModel, text: string): string {
  if (model.provider === 'Claude') {
    const result = JSON.parse(text.trim().split('\n').at(-1)!);
    if (result.is_error || !result.result) throw new Error(result.result || 'No answer from Claude.');
    return String(result.result);
  }
  const events = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const answer = events.findLast(e => e.type === 'item.completed' && e.item?.type === 'agent_message')?.item.text;
  if (!answer) throw new Error(events.findLast(e => e.type === 'error')?.message || 'No answer from Codex.');
  return answer;
}

// Runs a provider's CLI and gives back what it printed. `answer` reads that, and throws what went wrong.
export function runCli(command: string, args: string[], input: string, {cwd, signal, timeout, label, answer}: {cwd: string; signal: AbortSignal; timeout: number; label: string; answer: (output: string) => unknown}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {cwd, signal, timeout, stdio: 'pipe'});
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data;
      if (output.length > 4_000_000) child.kill();
    });
    child.stderr.setEncoding('utf8').on('data', (data: string) => { errors = (errors + data).slice(-500); });
    child.stdin.on('error', () => {}); // an early CLI exit is reported by close
    child.once('error', reject);
    child.once('close', (code, term) => {
      if (code === 0) return resolve(output);
      let reason = errors.trim();
      try { answer(output); } catch (error) {
        if (error instanceof Error && !(error instanceof SyntaxError)) reason = error.message;
      }
      reject(new Error(label + ' stopped. ' + (reason || term || 'Check that the CLI is signed in.').slice(-400)));
    });
    child.stdin.end(input + '\n');
  });
}

// Each turn receives explicit, project-scoped history. A provider never runs in
// the user's video folder and has no direct edit tool on the live cut.
export async function runProvider({model, effort, prompt, samples, signal}: ProviderInput): Promise<string> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-agent-'));
  try {
    const claude = model.provider === 'Claude';
    const args = claude
      ? ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--tools', '', '--setting-sources', '', '--no-session-persistence', '--model', model.id,
          ...(effort ? ['--effort', effort] : [])]
      : ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--no-subagents',
          '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'memories',
          '--disable', 'plugins', '--disable', 'browser_use', '--disable', 'image_generation', '-c', 'web_search="disabled"',
          '--model', model.id, '--json'];
    let input = prompt;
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
        await fs.writeFile(file, sample.jpeg);
        args.push('--image', file);
      }
      args.push('-');
    }
    signal.throwIfAborted();
    const stdout = await runCli(claude ? 'claude' : 'codex', args, input, {cwd, signal, timeout: 240000, label: model.label, answer: (output) => parseOutput(model, output)});
    return parseOutput(model, stdout);
  } finally {
    await fs.rm(cwd, {recursive: true, force: true});
  }
}
