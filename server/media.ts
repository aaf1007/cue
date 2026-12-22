import {createHash, randomUUID} from 'node:crypto';
import {createWriteStream, type Stats} from 'node:fs';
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

type Probed = Omit<MediaInfo, 'proxy' | 'thumb'>;
type FileStat = Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'ino'>;
// What the last scan saw at a path. Older caches have only `size:mtime` as the key, and no sample.
// Without info, the file is probed again.
type Scanned = {key: string; sample?: string; replacedAt?: number; info?: Probed};
export type ProbeCache = Record<string, Scanned>;
// What a copy is held against. replacedAt: when this recording took another one's path (0: it never did).
export type Source = {mtimeMs: number; replacedAt: number};

async function probe(abs: string, src: string): Promise<Probed> {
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
// Stems that differ only in case or Unicode form name the same copy on a Mac.
const fold = (stem: string): string => stem.normalize('NFD').toLowerCase().toUpperCase();

// The recordings behind each stem: those in raw/ now, and those a scan has seen there, as copies outlive them.
// By exact name: a case-sensitive disk can hold take.MOV and take.mov, and elsewhere one can replace the other.
export type Claims = ReadonlyMap<string, ReadonlySet<string>>;

function claimsOf(files: string[], probes: ProbeCache): Claims {
  const claims = new Map<string, Set<string>>();
  for (const file of [...files, ...Object.keys(probes).map(src => path.basename(src))]) {
    const stem = fold(base(file));
    claims.set(stem, (claims.get(stem) ?? new Set<string>()).add(file));
  }
  return claims;
}

const listRaw = async (project: string): Promise<string[]> =>
  (await fs.readdir(projectPath(project, 'raw')).catch((): string[] => [])).filter(f => VIDEO_EXT.test(f)).sort();

// One listing of raw/: read it once per operation and pass it on.
export const readClaims = async (project: string, probes: ProbeCache): Promise<Claims> => claimsOf(await listRaw(project), probes);

// Whether others claim a recording's stem too, as take.mov and take.mp4 do: nothing in a copy with that name
// tells which one it shows.
function isContested(src: string, claims: Claims): boolean {
  const name = path.basename(src);
  const names = claims.get(fold(base(name)));
  return names !== undefined && (names.size > 1 || !names.has(name));
}

const COPY_KINDS = {proxy: ['proxies', '.mp4'], thumb: ['thumbs', '.jpg']} as const;
const BY_SOURCE = 'by-source'; // no leading dot: /media refuses dotfiles

// Where a recording's proxy or thumbnail goes. A contested one gets a name of its own, a hash, in a folder of
// its own: beside the others it could be the copy of a recording with that name, or be taken for the cover.
export function copyPath(kind: keyof typeof COPY_KINDS, src: string, claims: Claims): string {
  const [folder, ext] = COPY_KINDS[kind];
  if (!isContested(src, claims)) return `${folder}/${base(src)}${ext}`;
  return `${folder}/${BY_SOURCE}/${createHash('sha1').update(path.basename(src)).digest('hex')}${ext}`;
}

const fileRevision = (file: FileStat): string => `${file.size}:${file.mtimeMs}:${file.ctimeMs}:${file.ino}`;
const SAMPLE_BYTES = 64 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isPositive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isProbed = (info: unknown, src: string): info is Probed =>
  isObject(info) && info.src === src && [info.duration, info.width, info.height].every(isPositive) &&
  Number.isFinite(info.rotation) && typeof info.hdr === 'boolean';

// Keeps the parts of a cached row that hold up, so bad info alone doesn't lose a sample or a replacement.
const readRow = (src: string, {key, sample, replacedAt, info}: Record<string, unknown>): Scanned => ({
  key: typeof key === 'string' ? key : '',
  sample: typeof sample === 'string' && /^[\da-f]{40}$/.test(sample) ? sample : undefined,
  replacedAt: isPositive(replacedAt) ? replacedAt : undefined,
  info: isProbed(info, src) ? info : undefined,
});

// The cache is optional: a missing or malformed one is blank, and the next scan writes it again.
export async function readProbes(project: string): Promise<ProbeCache> {
  const probes: ProbeCache = {};
  try {
    const cache: unknown = JSON.parse(await fs.readFile(projectPath(project, '.studio/probe.json'), 'utf8'));
    if (!isObject(cache)) return probes;
    for (const [src, row] of Object.entries(cache)) {
      if (isObject(row)) probes[src] = readRow(src, row);
    }
  } catch {}
  return probes;
}

// A recording's size and both ends, where its container keeps the index: these differ between takes, but
// not after a Finder tag, a chmod or a trip to an archive and back, which change its ctime or inode.
async function contentSample(abs: string, size: number): Promise<string> {
  const file = await fs.open(abs);
  try {
    const hash = createHash('sha1').update(String(size));
    for (const position of [0, Math.max(0, size - SAMPLE_BYTES)]) {
      const {buffer, bytesRead} = await file.read(Buffer.alloc(SAMPLE_BYTES), 0, SAMPLE_BYTES, position);
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}

// Returns `known` itself, with nothing read, while the file's size, times and inode hold. Otherwise its
// sample tells the same recording (its probe and copies still count) from another one at the same path.
async function identify(abs: string, file: FileStat, known?: Scanned): Promise<Scanned> {
  const key = fileRevision(file);
  if (known?.sample && known.key === key) return known;
  const sample = await contentSample(abs, file.size);
  // Nothing to compare with: a new recording, or a damaged row that can only tell of an earlier replacement.
  if (!known?.key && !known?.sample) return {key, sample, replacedAt: known?.replacedAt};
  const same = known.key === key || (known.sample ? known.sample === sample : known.key === `${file.size}:${file.mtimeMs}`);
  return same ? {...known, key, sample} : {key, sample, replacedAt: file.ctimeMs};
}

// Also notices a replacement no scan has seen yet, for exports and filmstrips asked for before one.
export async function replacedAt(project: string, src: string, file: FileStat, probes: ProbeCache): Promise<number> {
  const known = probes[src];
  if (!known) return 0;
  return (await identify(projectPath(project, src), file, known)).replacedAt ?? 0;
}

// A copy is out of date when it is older than its recording, or was here before that recording took the
// path: a replacement can keep a modification time from before the old copies were made.
export const isCurrent = (copy: Pick<FileStat, 'mtimeMs' | 'ctimeMs'>, source: Source): boolean =>
  copy.mtimeMs >= source.mtimeMs && copy.ctimeMs >= source.replacedAt;

async function statCopy(project: string, rel: string): Promise<FileStat | null> {
  const file = await fs.stat(projectPath(project, rel)).catch(() => null);
  return file?.isFile() && file.size > 0 ? file : null;
}

async function fresh(project: string, rel: string, source: Source): Promise<boolean> {
  const copy = await statCopy(project, rel);
  return copy !== null && isCurrent(copy, source);
}

async function readSource(project: string, src: string, probes: ProbeCache): Promise<Source> {
  const file = await fs.stat(projectPath(project, src)).catch(() => null);
  if (!file?.isFile()) return {mtimeMs: 0, replacedAt: 0};
  return {mtimeMs: file.mtimeMs, replacedAt: await replacedAt(project, src, file, probes)};
}

// Ignore an old mezzanine if the camera file was replaced, and one that another recording also claims.
// For an archived project with no originals, the surviving mezzanine is still usable.
// Looks for the mezzanine first: the rest takes the whole probe cache and raw/, for every clip of an export.
export async function renderSource(project: string, src: string, source?: Source, claims?: Claims): Promise<string> {
  if (!/^raw\/[^/]+$/i.test(src)) return src;
  const mezz = 'mezz/' + base(src) + '.mp4';
  const copy = await statCopy(project, mezz);
  if (!copy) return src;
  if (!source || !claims) {
    const probes = await readProbes(project);
    source ??= await readSource(project, src, probes);
    claims ??= await readClaims(project, probes);
  }
  return !isContested(src, claims) && isCurrent(copy, source) ? mezz : src;
}

export async function listMedia(project: string, onUnreadable?: (src: string) => void): Promise<MediaInfo[]> {
  const files = await listRaw(project);
  const cache = await readProbes(project);
  const claims = claimsOf(files, cache);
  let dirty = false;
  const out: MediaInfo[] = [];
  for (const f of files) {
    const src = `raw/${f}`;
    const abs = projectPath(project, src);
    if (!cache[src]) {
      cache[src] = {key: ''}; // even an unreadable recording keeps its claim after it leaves
      dirty = true;
    }
    const st = await fs.stat(abs).catch(() => null);
    if (!st?.isFile() || !st.size) {
      onUnreadable?.(src);
      continue;
    }
    let info: Probed;
    let source: Source;
    try {
      const seen = await identify(abs, st, cache[src]);
      info = seen.info ?? await probe(abs, src);
      source = {mtimeMs: st.mtimeMs, replacedAt: seen.replacedAt ?? 0};
      if (seen !== cache[src] || !seen.info) {
        cache[src] = {...seen, info};
        dirty = true;
      }
    } catch {
      onUnreadable?.(src);
      continue;
    }
    const proxy = copyPath('proxy', src, claims);
    const thumb = copyPath('thumb', src, claims);
    const preview = await fresh(project, proxy, source) ? proxy : await renderSource(project, src, source, claims);
    // A copy made again keeps its path too, so the revision is that of the file that plays.
    const played = preview === src ? st : await fs.stat(projectPath(project, preview)).catch(() => st);
    out.push({
      ...info, proxy: preview === src ? null : preview, thumb: await fresh(project, thumb, source) ? thumb : null,
      revision: fileRevision(played),
    });
  }
  if (dirty) {
    // Swapped in whole: an export reading half a cache would miss that a recording was replaced.
    const cachePath = projectPath(project, '.studio/probe.json');
    const temp = cachePath + '.' + randomUUID();
    try {
      await fs.mkdir(path.dirname(cachePath), {recursive: true});
      await fs.writeFile(temp, JSON.stringify(cache, null, 2));
      await fs.rename(temp, cachePath);
    } catch (err) {
      // A read-only project still opens when an older cache needs its samples: the next scan takes them again.
      if (!['EACCES', 'EPERM', 'EROFS'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    } finally {
      await fs.rm(temp, {force: true});
    }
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

// A copy is dated by when it is published, so one read from a recording that was replaced meanwhile would
// pass for a copy of the new one. Resolves only if the recording is still the file it was at the start.
async function ffmpegFrom(abs: string, src: string, args: string[]): Promise<void> {
  const revision = (): Promise<string | null> => fs.stat(abs).then(fileRevision, () => null);
  const before = await revision();
  const failure = await ffmpeg(args).then(() => null, (err: Error) => err);
  if (!before || await revision() !== before) throw new Error(`${src} changed while it was being prepared. Rescan, then prepare it again.`);
  if (failure) throw failure;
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
      for (const file of files) if (file !== BY_SOURCE) existing.add(fold(base(file)));
    }
    for (let i = 1; i <= 10000; i++) {
      const stem = base(filename) + (i === 1 ? '' : '-' + i);
      if (existing.has(fold(stem))) continue;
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
  const claims = await readClaims(project, await readProbes(project));
  let done = 0;
  for (const m of todo) {
    onProgress(`proxy ${m.src}`, done, todo.length);
    const abs = projectPath(project, m.src);
    if (!m.thumb) {
      const thumb = projectPath(project, copyPath('thumb', m.src, claims));
      const temp = thumb + '.' + randomUUID() + '.part.jpg';
      await fs.mkdir(path.dirname(thumb), {recursive: true});
      try {
        await ffmpegFrom(abs, m.src, ['-ss', String(Math.max(0, m.duration / 2)), '-i', abs, '-frames:v', '1', '-vf', 'scale=240:-2', temp]);
        await fs.rename(temp, thumb);
      } finally {
        await fs.rm(temp, {force: true});
      }
    }
    if (!m.proxy) {
      const proxy = projectPath(project, copyPath('proxy', m.src, claims));
      const tmp = path.join(path.dirname(proxy), '.' + randomUUID() + '.part.mp4');
      await fs.mkdir(path.dirname(proxy), {recursive: true});
      try {
        // HDR sources: no zscale in this ffmpeg build, so preview colours are approximate; renders use the original.
        await ffmpegFrom(abs, m.src, ['-i', abs, '-vf', 'scale=-2:1280:flags=bicubic,format=yuv420p',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-g', '15',
          '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
          '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp]);
        await fs.rename(tmp, proxy);
      } finally {
        await fs.rm(tmp, {force: true});
      }
    }
    done++;
  }
  onProgress('proxies ready', done, todo.length);
}
