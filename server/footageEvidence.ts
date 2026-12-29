import {execFile} from 'node:child_process';
import {statSync} from 'node:fs';
import {promisify} from 'node:util';
import type {FootageEvidence} from '../shared/footageEvidence.ts';
import type {MediaInfo} from '../shared/types.ts';
import {macTool} from './macTool.ts';
import {projectPath} from './paths.ts';
import {CAPTION_LAYOUT} from './referenceCaption.ts';

const run = promisify(execFile);
type Recording = MediaInfo & {unverified?: boolean};
export type SampledPreviews = Map<string, string>;
type Scene = {at: number; labels?: string[]; score?: number};

// Kept for this session only. Changing a recording changes its key.
const remembered = new Map<string, FootageEvidence>();
const LIMIT = 1000;

// Include a possible opening and ending even on a long take. Stay a few frames away from the edges.
export function sampleTimes(duration: number): number[] {
  const count = duration < 1 ? 1 : Math.min(12, Math.max(3, Math.ceil(duration / 10)));
  if (count === 1) return [duration / 2];
  const inset = Math.min(0.75, duration / (2 * count));
  const step = (duration - inset * 2) / (count - 1);
  return Array.from({length: count}, (_, i) => Number((inset + i * step).toFixed(3)));
}

function identity(file: string): string | undefined {
  try {
    const info = statSync(file, {bigint: true, throwIfNoEntry: false});
    if (!info?.isFile() || !info.size) return;
    return [file, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  } catch {
    return;
  }
}

// Keep these dependencies server-side. Only a recording's alias and
// explicitly shared labels may appear in a prompt.
export function previewsCurrent(project: string, media: readonly Recording[], sampled: SampledPreviews): boolean {
  if (!sampled.size) return true;
  const available = new Set(media.map(item => item.proxy));
  for (const [rel, stamp] of sampled) {
    if (!available.has(rel) || identity(projectPath(project, rel)) !== stamp) return false;
  }
  return true;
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

async function inspect(project: string, media: Recording, vision: () => Promise<boolean>, signal: AbortSignal, sampled?: SampledPreviews): Promise<FootageEvidence> {
  const unavailable: FootageEvidence = {status: 'unavailable', samples: []};
  if (media.missing || media.protected || media.unverified || !(media.duration > 0 && Number.isFinite(media.duration))) return unavailable;
  let file: string;
  try {
    file = projectPath(project, media.src);
  } catch {
    return unavailable; // a linked file, or one outside the library
  }
  const before = identity(file);
  if (!before) return unavailable;
  // Only bind a preview when Vision actually needed it. A new playback
  // copy cannot invalidate observations made from the original.
  for (const rel of [media.src, media.proxy]) {
    if (!rel) continue;
    const preview = rel !== media.src;
    try {
      const input = preview ? projectPath(project, rel) : file;
      const stamp = preview ? identity(input) : before;
      if (!stamp) continue;
      const key = JSON.stringify([before, media.duration, stamp]);
      const known = remembered.get(key);
      if (known) {
        if (preview) sampled?.set(rel, stamp);
        return structuredClone(known);
      }
      if (!await vision()) break;
      const args = [input, '--scenes', ...sampleTimes(media.duration).map(String)];
      const scenes: Scene[] = JSON.parse(await macTool(CAPTION_LAYOUT, args, {signal, timeout: 20_000}));
      if (!scenes.length) continue;
      if (preview) sampled?.set(rel, stamp);
      if (identity(file) !== before || (preview && identity(input) !== stamp)) return unavailable;
      const result = evidence(scenes);
      if (scenes.every(scene => scene.labels)) {
        if (remembered.size >= LIMIT) remembered.delete(remembered.keys().next().value!);
        remembered.set(key, structuredClone(result));
      }
      return result;
    } catch {
      signal.throwIfAborted();
    }
  }
  return await playable(file, signal) ? {status: 'timing', samples: []} : unavailable;
}

// Looks at every recording on this Mac and gives each one a result, in the order given. No frame, label or
// name leaves the Mac from here. Callers pass only what they may use: a protected recording is never opened.
export async function inspectFootage(project: string, media: readonly Recording[], signal: AbortSignal, sampled?: SampledPreviews): Promise<Map<string, FootageEvidence>> {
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
      found.set(item.src, await inspect(project, item, vision, signal, sampled));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  signal.throwIfAborted();
  return found;
}
