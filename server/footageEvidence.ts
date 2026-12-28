import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import {promisify} from 'node:util';
import type {FootageEvidence} from '../shared/footageEvidence.ts';
import type {MediaInfo} from '../shared/types.ts';
import {macTool} from './macTool.ts';
import {projectPath} from './paths.ts';
import {CAPTION_LAYOUT} from './referenceCaption.ts';

const run = promisify(execFile);
type Recording = MediaInfo & {unverified?: boolean};
type Scene = {at: number; labels?: string[]; score?: number};

// Kept for this session only. Changing a recording changes its key.
const remembered = new Map<string, FootageEvidence>();
const LIMIT = 1000;

// The middles of equal parts: one frame of a blink, a few of a short take and up to twelve of a long one.
export function sampleTimes(duration: number): number[] {
  const count = duration < 1 ? 1 : Math.min(12, Math.max(3, Math.ceil(duration / 10)));
  return Array.from({length: count}, (_, i) => Number(((i + 0.5) * duration / count).toFixed(3)));
}

async function identity(file: string): Promise<string | undefined> {
  const info = await fs.stat(file, {bigint: true}).catch(() => undefined);
  if (!info?.isFile() || !info.size) return;
  return [file, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

// Something Vision can't open may still play in Cue. A damaged file does not.
async function playable(file: string, signal: AbortSignal): Promise<boolean> {
  try {
    const {stdout} = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], {signal, timeout: 10_000});
    return stdout.includes('video');
  } catch (error) {
    signal.throwIfAborted();
    return (error as NodeJS.ErrnoException).code === 'ENOENT'; // no ffprobe, so there is no reason to doubt the scan
  }
}

function evidence(scenes: Scene[]): FootageEvidence {
  const samples = scenes.flatMap(({at, labels}) => labels ? [{at: Number(at.toFixed(3)), labels: labels.map(label => label.replaceAll('_', ' '))}] : []);
  const result: FootageEvidence = {status: samples.some(s => s.labels.length) ? 'visual' : 'timing', samples};
  const ranked = scenes.flatMap(({at, score}) => score === undefined ? [] : [{at, score}]).sort((a, b) => b.score - a.score);
  if (ranked.length > 1 && ranked[0].score - ranked.at(-1)!.score > 0.03) result.suggestedAt = Number(ranked[0].at.toFixed(3));
  return result;
}

async function inspect(project: string, media: Recording, vision: () => Promise<boolean>, signal: AbortSignal): Promise<FootageEvidence> {
  const unavailable: FootageEvidence = {status: 'unavailable', samples: []};
  if (media.missing || media.protected || media.unverified || !(media.duration > 0 && Number.isFinite(media.duration))) return unavailable;
  let file: string;
  try {
    file = projectPath(project, media.src);
  } catch {
    return unavailable; // a linked file, or one outside the library
  }
  const before = await identity(file);
  if (!before) return unavailable;
  const key = before + ':' + media.duration;
  const known = remembered.get(key);
  if (known) return structuredClone(known);

  let scenes: Scene[] = [];
  // macOS can't open every format Cue takes (.webm, .mkv). The preview copy keeps the recording's own times.
  for (const rel of [media.src, media.proxy]) {
    if (!rel || scenes.length || !await vision()) continue;
    try {
      const args = [projectPath(project, rel), '--scenes', ...sampleTimes(media.duration).map(String)];
      scenes = JSON.parse(await macTool(CAPTION_LAYOUT, args, {signal, timeout: 20_000}));
    } catch {
      signal.throwIfAborted();
    }
  }
  if (!scenes.length) return await playable(file, signal) ? {status: 'timing', samples: []} : unavailable;
  const result = evidence(scenes);
  // A failure is tried again next time, and so is a recording replaced while it was read.
  if (scenes.every(scene => scene.labels) && await identity(file) === before) {
    if (remembered.size >= LIMIT) remembered.delete(remembered.keys().next().value!);
    remembered.set(key, structuredClone(result));
  }
  return result;
}

// Looks at every recording on this Mac and gives each one a result, in the order given. No frame, label or
// name leaves the Mac from here. Callers pass only what they may use: a protected recording is never opened.
export async function inspectFootage(project: string, media: readonly Recording[], signal: AbortSignal): Promise<Map<string, FootageEvidence>> {
  signal.throwIfAborted();
  const found = new Map<string, FootageEvidence>(media.map(({src}) => [src, {status: 'unavailable', samples: []}]));
  // Asked once, so a Mac that can't build or run the helper isn't asked again for each recording.
  let ready: Promise<boolean> | undefined;
  const vision = () => ready ??= process.platform !== 'darwin' ? Promise.resolve(false)
    : macTool(CAPTION_LAYOUT, ['/dev/null', '--scenes'], {signal, timeout: 20_000}).then(() => true, () => false);
  const queue = media.values();
  const worker = async (): Promise<void> => {
    for (const item of queue) {
      signal.throwIfAborted();
      found.set(item.src, await inspect(project, item, vision, signal));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  signal.throwIfAborted();
  return found;
}
