import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {execFile, spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import type {MediaInfo} from '../shared/types.ts';
import {VIDEOS, projectPath} from './paths.ts';

const run = promisify(execFile);
export const VIDEO_EXT = /\.(mov|mp4|m4v|mkv|webm)$/i;

type ProbeCache = Record<string, {key: string; info: Omit<MediaInfo, 'proxy' | 'thumb'>}>;

async function probe(abs: string, src: string): Promise<Omit<MediaInfo, 'proxy' | 'thumb'>> {
  const {stdout} = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-show_entries', 'format=duration:stream=codec_type,width,height,color_transfer:stream_side_data=rotation',
    '-of', 'json', abs,
  ]);
  const j = JSON.parse(stdout);
  const v = (j.streams || []).find((s: {codec_type: string}) => s.codec_type === 'video');
  if (!v?.width || !v.height || !(Number(j.format?.duration) > 0)) throw new Error('No playable video track.');
  const rotation = Number((v.side_data_list || []).find((d: any) => d.rotation !== undefined)?.rotation || 0);
  const swap = Math.abs(rotation) === 90 || Math.abs(rotation) === 270;
  return {
    src,
    duration: Number(j.format?.duration || 0),
    width: swap ? v.height : v.width,
    height: swap ? v.width : v.height,
    rotation,
    hdr: ['arib-std-b67', 'smpte2084'].includes(v.color_transfer),
  };
}

const base = (src: string) => path.basename(src).replace(/\.[^.]+$/, '');
const fileRevision = (file: {size: number; mtimeMs: number}): string => `${file.size}:${file.mtimeMs}`;

async function fresh(project: string, rel: string, sourceModified: number): Promise<boolean> {
  return fs.stat(projectPath(project, rel)).then(file =>
    file.isFile() && file.size > 0 && file.mtimeMs >= sourceModified, () => false);
}

// Ignore an old mezzanine if the camera file was replaced. For an archived
// project with no originals, the surviving mezzanine is still usable.
export async function renderSource(project: string, src: string, modified?: number): Promise<string> {
  if (!/^raw\/[^/]+$/i.test(src)) return src;
  const mtime = modified ?? await fs.stat(projectPath(project, src)).then(file => file.mtimeMs, () => 0);
  const mezz = 'mezz/' + base(src) + '.mp4';
  return await fresh(project, mezz, mtime) ? mezz : src;
}

export async function listMedia(project: string, onUnreadable?: (src: string) => void): Promise<MediaInfo[]> {
  const rawDir = projectPath(project, 'raw');
  let files: string[] = [];
  try {
    files = (await fs.readdir(rawDir)).filter((f) => VIDEO_EXT.test(f)).sort();
  } catch {
    return [];
  }
  const cachePath = projectPath(project, '.studio/probe.json');
  let cache: ProbeCache = {};
  try {
    cache = JSON.parse(await fs.readFile(cachePath, 'utf8'));
  } catch {}
  let dirty = false;
  const out: MediaInfo[] = [];
  for (const f of files) {
    const src = `raw/${f}`;
    const abs = projectPath(project, src);
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isFile() || !st.size) {
      onUnreadable?.(src);
      continue;
    }
    const key = fileRevision(st);
    let info = cache[src]?.key === key ? cache[src].info : null;
    if (!info) {
      try {
        info = await probe(abs, src);
      } catch {
        onUnreadable?.(src);
        continue;
      }
      cache[src] = {key, info};
      dirty = true;
    }
    const proxy = `proxies/${base(f)}.mp4`;
    const thumb = `thumbs/${base(f)}.jpg`;
    const preview = await fresh(project, proxy, st.mtimeMs) ? proxy : await renderSource(project, src, st.mtimeMs);
    // A copy made again keeps its path too, so the revision is that of the file that plays.
    const played = preview === src ? st : await fs.stat(projectPath(project, preview)).catch(() => st);
    out.push({
      ...info, proxy: preview === src ? null : preview, thumb: await fresh(project, thumb, st.mtimeMs) ? thumb : null,
      revision: fileRevision(played),
    });
  }
  if (dirty) {
    await fs.mkdir(path.dirname(cachePath), {recursive: true});
    await fs.writeFile(cachePath, JSON.stringify(cache, null, 2));
  }
  return out;
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file,pipe', ...args], {stdio: ['ignore', 'ignore', 'pipe']});
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(err.slice(-500) || `ffmpeg exit ${c}`))));
  });
}

const queues = new Map<string, Promise<void>>();
type Report = (msg: string, done: number, total: number) => void;

// Stream into a private temporary file and probe it before publishing in raw/.
// Reserve the stem as well as the extension, since proxy and mezzanine paths share it.
export async function importMedia(project: string, filename: string, stream: Readable): Promise<string> {
  if (!VIDEO_EXT.test(filename) || /[\\/\x00-\x1f]/.test(filename) || filename.startsWith('.') || !base(filename).trim() || Buffer.byteLength(filename) > 220) {
    throw new Error('Choose a MOV, MP4, M4V, MKV or WebM video with a valid filename.');
  }
  const dir = projectPath(project, 'raw');
  await fs.mkdir(dir, {recursive: true});
  const root = await fs.realpath(VIDEOS);
  if (!(await fs.realpath(dir)).startsWith(root + path.sep)) throw new Error('Import destination is outside the videos folder.');
  const tmp = path.join(dir, '.import-' + randomUUID());
  try {
    await pipeline(stream, createWriteStream(tmp, {flags: 'wx'}));
    await probe(tmp, filename).catch(() => {throw new Error('This file has no readable video track.');});
    const existing = new Set<string>();
    for (const folder of ['raw', 'mezz', 'proxies', 'thumbs']) {
      const files = await fs.readdir(projectPath(project, folder)).catch(() => []);
      for (const file of files) existing.add(base(file).toLowerCase());
    }
    for (let i = 1; i <= 10000; i++) {
      const stem = base(filename) + (i === 1 ? '' : '-' + i);
      if (existing.has(stem.toLowerCase())) continue;
      const candidate = stem + path.extname(filename);
      try {
        await fs.link(tmp, path.join(dir, candidate));
        return 'raw/' + candidate;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    throw new Error('Too many files with the same name.');
  } finally {
    await fs.rm(tmp, {force: true});
  }
}

export async function makeProxies(project: string, onProgress: Report, only?: string): Promise<void> {
  const previous = queues.get(project) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => prepare(project, onProgress, only));
  queues.set(project, next);
  try {await next;} finally {if (queues.get(project) === next) queues.delete(project);}
}


// Make 720p H.264 SDR proxies (fast scrubbing in the browser) and thumbnails for every raw clip.
async function prepare(project: string, onProgress: Report, only?: string): Promise<void> {
  const media = await listMedia(project);
  const todo = media.filter(m => (!only || m.src === only) && (!m.proxy || !m.thumb));
  await fs.mkdir(projectPath(project, 'proxies'), {recursive: true});
  await fs.mkdir(projectPath(project, 'thumbs'), {recursive: true});
  let done = 0;
  for (const m of todo) {
    onProgress(`proxy ${m.src}`, done, todo.length);
    const abs = projectPath(project, m.src);
    if (!m.thumb) {
      const thumb = projectPath(project, 'thumbs/' + base(m.src) + '.jpg');
      const temp = thumb + '.' + randomUUID() + '.part.jpg';
      try {
        await ffmpeg(['-ss', String(Math.max(0, m.duration / 2)), '-i', abs, '-frames:v', '1', '-vf', 'scale=240:-2', temp]);
        await fs.rename(temp, thumb);
      } finally {
        await fs.rm(temp, {force: true});
      }
    }
    if (!m.proxy) {
      const tmp = projectPath(project, 'proxies/.' + randomUUID() + '.part.mp4');
      try {
        // HDR sources: no zscale in this ffmpeg build, so preview colours are approximate; renders use the original.
        await ffmpeg(['-i', abs, '-vf', 'scale=-2:1280:flags=bicubic,format=yuv420p',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-g', '15',
          '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
          '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp]);
        await fs.rename(tmp, projectPath(project, `proxies/${base(m.src)}.mp4`));
      } finally {
        await fs.rm(tmp, {force: true});
      }
    }
    done++;
  }
  onProgress('proxies ready', done, todo.length);
}
