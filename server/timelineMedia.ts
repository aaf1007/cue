// Timeline media: for each source video a clip uses, a filmstrip sprite (frames at a fixed interval,
// each with its exact time) and its camera audio's peaks, made once with ffmpeg from local files and
// kept in a small disk cache. Trims, speed, zoom and reorders are then drawn by the editor from these
// two files alone (src/components/TimelineMedia.tsx), with no request per change.
//
//   POST /api/timeline/:project/status  {items: [{src, film?, peaks?}]}
//        What is ready for each source, answered at once (within ~250 ms). Missing work is queued and
//        reported as pending: the editor asks again (no request waits on ffmpeg, so the Player's media
//        requests never queue behind it).
//   GET  /api/timeline/file/:name       A cached sprite or peaks file. Desktop URLs are revocable per video.
//   GET  /api/timeline/stats            Counters: jobs, probes, cache size (for checks and debugging).
//
// Sources: any video file in the project (raw/, capcut/shots/, ...). Frames come from the cheapest copy
// with the same timings: its proxy (for raw/ files: copyPath in media.ts), then mezz/<name>.mp4, then the
// original; a copy is used only when it is current (isCurrent in media.ts) and no other recording claims
// it, and its length and shape match. Audio comes
// from the file a render reads: an up-to-date mezzanine for a raw clip, else the original, first audio stream
// (as Remotion's audioStreamIndex 0). Each cache file is named by a fingerprint of the original and the
// copy it was made from (path, size, change time, inode), so a changed file is made again and the old
// files are deleted. Bounds: 2 ffmpeg jobs at a time (STUDIO_TIMELINE_JOBS), each at low priority with 2
// threads and a time limit; nothing new is made while the disk has less than STUDIO_TIMELINE_MIN_FREE_MB
// free (default 512, twice the cache's cap); the cache (STUDIO_TIMELINE_CACHE, default
// <state>/timeline-media) keeps at most STUDIO_TIMELINE_CACHE_MB (default 256), least recently used
// files first out. ffmpeg and ffprobe only read local files (-protocol_whitelist file).
import {spawn, type ChildProcess} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {constants, lstatSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type {Express, Request, Response} from 'express';
import {requireDesktopSource, requireDesktopVideo} from './desktopLibrary.ts';
import {protectedSourceFor} from './sourcePrivacy.ts';
import {DESKTOP, STATE, mediaOwner, projectPath} from './paths.ts';
import {copyPath, isCurrent, readClaims, readProbes, renderSource, asSource, VIDEO_EXT, type Claims, type ProbeCache, type Source} from './media.ts';

const VERSION = 1; // part of every fingerprint: bump when what the files hold or how they are made changes
const MB = 1024 * 1024;

// The filmstrip: at most FILM_CELLS frames per source, no closer than FILM_STEP_MIN seconds apart, each
// cell about FILM_CELL_AREA pixels in the source's shape (72x128 for 9:16), FILM_PAD pixels between cells.
const FILM_CELLS = 120;
const FILM_STEP_MIN = 0.1;
const FILM_CELL_AREA = 72 * 128;
const FILM_PAD = 2;
// Peaks: the loudest sample of each 1/100 s, in dB over FLOOR_DB..0 dBFS as 0..255 (0 = at or below
// the floor), from mono 8 kHz. Very long sources get fewer per second, so a file holds at most MAX_PEAKS.
const PEAK_RATE = 100;
const PEAK_SR = 8000;
const FLOOR_DB = -60;
const MAX_PEAKS = 2_000_000;

const SETTLE_MS = 250; // how long a status request waits for work that finishes quickly (probes, cache hits)
const RETRY_MS = 30_000; // a failed source or job is tried again after this
const MAX_ITEMS = 500;
const MAX_ENTRIES = 1000;

type Kind = 'film' | 'peaks';
type FileId = {abs: string; size: number; mtimeMs: number; ctimeMs: number; ino: number} & Source; // Source: see media.ts
type Probe = {
  duration: number;
  video: {index: number; codec: string; width: number; height: number} | null; // display size (rotation applied)
  audio: {index: number; codec: string; channels: number} | null; // the first audio stream
};
type From = 'proxy' | 'mezz' | 'original';
type Pick = {id: FileId; from: From; probe: Probe};
type Resolved = {duration: number; film: Pick | null; audio: Pick | null; noAudio: string; filmFp: string | null; peaksFp: string | null};
export type FilmMeta = {v: number; kind: 'film'; from: From; duration: number; step: number; cols: number; rows: number; cellW: number; cellH: number; pad: number; times: number[]};
export type PeaksMeta = {v: number; kind: 'peaks'; from: From; duration: number; rate: number; count: number; floorDb: number};
type KindState =
  | {status: 'ready'; file: string; meta: FilmMeta | PeaksMeta}
  | {status: 'none'; reason: string}
  | {status: 'error'; error: string; at: number}
  | {status: 'pending'};
type Entry = {
  key: string; // the files it depends on, as they are now
  abs: string;
  desktop?: {owner: string; src: string; orig: FileId; urls: Map<string, {video: string; kind: Kind}>};
  resolving?: Promise<void>;
  resolved?: Resolved;
  error?: {error: string; at: number};
  kinds: Partial<Record<Kind, KindState>>;
  running: Partial<Record<Kind, Promise<void>>>;
  touched: number;
};
export type KindStatus =
  | ({status: 'ready'; url: string} & Record<string, unknown>)
  | {status: 'pending' | 'skipped'}
  | {status: 'none'; reason: string}
  | {status: 'error'; error: string};
export type SourceStatus = {src: string; status: 'ready' | 'pending' | 'missing' | 'error'; duration?: number; error?: string; film: KindStatus; peaks: KindStatus};

class Busy extends Error {}

const envMB = (name: string, dflt: number) => {
  const n = Number(process.env[name]);
  return (Number.isFinite(n) && n >= 0 ? n : dflt) * MB;
};
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 24);
// replacedAt only when set, so the files already cached for other sources keep their names.
const idKey = (f: FileId): string => (DESKTOP ? f.ctimeMs + ':' : '') + `${f.abs}:${f.size}:${f.mtimeMs}:${f.ino}${f.replacedAt ? `:${f.replacedAt}` : ''}`;
const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
const msg = (e: unknown) => String((e as Error)?.message || e);
const ms = (n: number) => Math.round(n * 1000) / 1000;

// ---------- processes ----------
const children = new Set<ChildProcess>();
process.once('exit', () => {
  for (const c of children) c.kill('SIGKILL');
});
const counters = {ffmpeg: 0, ffprobe: 0};

type RunOpts = {timeoutMs: number; onStdout?: (b: Buffer) => void; onStderrLine?: (line: string) => void; maxStdout?: number};

// Runs a command at low priority. Resolves with its stdout (unless streamed) when it exits 0; rejects
// with the end of its stderr otherwise, or when it runs out of time (it is killed).
function run(cmd: 'ffmpeg' | 'ffprobe', args: string[], o: RunOpts): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    counters[cmd]++;
    const p = spawn(cmd, args, {stdio: ['ignore', 'pipe', 'pipe']});
    children.add(p);
    try {
      if (p.pid) os.setPriority(p.pid, 10);
    } catch {}
    const out: Buffer[] = [];
    let outBytes = 0;
    let tail = '';
    let line = '';
    let failed: Error | null = null;
    const timer = setTimeout(() => {
      failed = new Error(`${cmd} took longer than ${Math.round(o.timeoutMs / 1000)} s`);
      p.kill('SIGKILL');
    }, o.timeoutMs);
    p.stdout.on('data', (b: Buffer) => {
      if (o.onStdout) return o.onStdout(b);
      outBytes += b.length;
      if (outBytes > (o.maxStdout ?? 4 * MB)) {
        failed ??= new Error(`${cmd} wrote more than expected`);
        p.kill('SIGKILL');
      } else out.push(b);
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (s: string) => {
      tail = (tail + s).slice(-2000);
      if (!o.onStderrLine) return;
      line += s;
      let i: number;
      while ((i = line.indexOf('\n')) >= 0) {
        o.onStderrLine(line.slice(0, i));
        line = line.slice(i + 1);
      }
      if (line.length > 65536) line = line.slice(-65536);
    });
    p.on('error', (e: NodeJS.ErrnoException) => {
      failed ??= e.code === 'ENOENT' ? new Error(`${cmd} is not installed (brew install ffmpeg)`) : e;
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      children.delete(p);
      if (line && o.onStderrLine) o.onStderrLine(line);
      if (failed) reject(failed);
      else if (code !== 0) reject(new Error(tail.trim().split('\n').slice(-3).join(' ') || `${cmd} exited with ${code}`));
      else resolve(Buffer.concat(out));
    });
  });
}

// At most size() tasks at a time; at most maxQueue waiting (more is Busy: the caller asks again later).
function makePool(size: () => number, maxQueue: number) {
  let active = 0;
  let maxActive = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    while (active < size() && queue.length) {
      active++;
      maxActive = Math.max(maxActive, active);
      queue.shift()!();
    }
  };
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      if (queue.length >= maxQueue) return Promise.reject(new Busy('busy'));
      return new Promise<T>((resolve, reject) => {
        queue.push(() => {
          fn().then(resolve, reject).finally(() => {
            active--;
            next();
          });
        });
        next();
      });
    },
    stats: () => ({active, queued: queue.length, maxActive}),
  };
}

const jobs = makePool(() => Math.max(1, Math.min(8, Math.floor(Number(process.env.STUDIO_TIMELINE_JOBS) || 2))), 200);
const probes = makePool(() => 3, 2000);

// ---------- files ----------
async function fileId(abs: string): Promise<FileId | null> {
  try {
    const s = await fs.stat(abs);
    return s.isFile() ? {abs, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, replacedAt: 0} : null;
  } catch {
    return null;
  }
}

const probeCache = new Map<string, Promise<Probe>>();

function probe(id: FileId): Promise<Probe> {
  const key = idKey(id);
  let p = probeCache.get(key);
  if (p) return p;
  p = probes.run(async () => {
    const out = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration:stream=index,codec_type,codec_name,width,height,channels,duration:stream_side_data=rotation:stream_disposition=attached_pic', '-of', 'json', id.abs], {timeoutMs: 20_000});
    return readProbe(JSON.parse(out.toString('utf8')));
  });
  probeCache.set(key, p);
  p.catch(() => probeCache.delete(key));
  if (probeCache.size > MAX_ENTRIES) probeCache.delete(probeCache.keys().next().value!);
  return p;
}

type RawStream = {index: number; codec_type?: string; codec_name?: string; width?: number; height?: number; channels?: number; duration?: string; side_data_list?: {rotation?: number}[]; disposition?: {attached_pic?: number}};

function readProbe(j: {format?: {duration?: string}; streams?: RawStream[]}): Probe {
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic && Number(s.width) > 0 && Number(s.height) > 0);
  const a = streams.find((s) => s.codec_type === 'audio');
  const duration = [j.format?.duration, v?.duration, a?.duration].map(Number).find((n) => Number.isFinite(n) && n > 0);
  if (!duration) throw new Error('ffprobe found no duration');
  const rot = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0)) % 180 === 90;
  return {
    duration,
    video: v ? {index: v.index, codec: String(v.codec_name), width: Number(rot ? v.height : v.width), height: Number(rot ? v.width : v.height)} : null,
    audio: a ? {index: a.index, codec: String(a.codec_name), channels: Number(a.channels) || 0} : null,
  };
}

// ---------- the cache ----------
const dir = !DESKTOP && process.env.STUDIO_TIMELINE_CACHE ? path.resolve(process.env.STUDIO_TIMELINE_CACHE) : path.join(STATE, 'timeline-media');
const desktopFile = /^cue-([0-9a-f]{24})-([0-9a-f]{24})-[0-9a-f]{24}\.(film\.(jpg|json)|peaks\.json)$/;

function checkCacheDirectory(): void {
  if (!DESKTOP) return;
  for (const folder of [STATE, dir]) {
    const entry = lstatSync(folder, {throwIfNoEntry: false});
    if (entry && !entry.isDirectory()) throw new Error('Timeline cache unavailable.');
  }
}

function fileStamp(file: string): string | undefined {
  const stat = lstatSync(file, {bigint: true, throwIfNoEntry: false});
  if (!stat?.isFile() || stat.nlink !== 1n) return;
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':');
}

// A fingerprint identifies the inputs, not the file now occupying the cache slot.
// Only re-adopt a desktop file on restart if it is still the exact one Cue published.
function cacheStamp(file: string): string | undefined {
  checkCacheDirectory();
  return fileStamp(file);
}

function markerFor(name: string, stamp: string): string {
  return path.join(dir, 'cue-' + sha(name + ':' + stamp) + '.owned');
}

function available(name: string): boolean {
  const entry = index.get(name);
  return !!entry && (!DESKTOP || (!!entry.stamp && entry.stamp === cacheStamp(path.join(dir, name))));
}

const index = new Map<string, {size: number; used: number; stamp?: string}>(); // file name -> bytes, last used (ms)
let total = 0;
let evicted = 0;
let lastFree: number | null = null;
let ready: Promise<void> | null = null;
const writing = new Set<string>(); // never evicted while being written and reported

const cacheReady = () =>
  (ready ??= (async () => {
    checkCacheDirectory();
    await fs.mkdir(dir, {recursive: true});
    checkCacheDirectory();
    for (const name of await fs.readdir(dir)) {
      if (DESKTOP && !desktopFile.test(name)) continue;
      const f = path.join(dir, name);
      const stamp = DESKTOP ? cacheStamp(f) : undefined;
      if (DESKTOP && (!stamp || !cacheStamp(markerFor(name, stamp)))) continue;
      const s = await fs.stat(f).catch(() => null);
      if (!s?.isFile()) continue;
      // Leftovers of a job that died: removed once an hour old (a running job's are younger).
      if (name.includes('.tmp')) {
        if (Date.now() - s.mtimeMs > 3600_000) await fs.rm(f, {force: true});
        continue;
      }
      index.set(name, {size: s.size, used: s.mtimeMs, stamp});
      total += s.size;
    }
    // Half a filmstrip (the process stopped between its two files) is no use.
    for (const name of [...index.keys()]) {
      const m = /^((?:cue-[0-9a-f]{24}-[0-9a-f]{24}-)?[0-9a-f]{24})\.film\.(jpg|json)$/.exec(name);
      if (m && !index.has(`${m[1]}.film.${m[2] === 'jpg' ? 'json' : 'jpg'}`)) await remove(name);
    }
    await evict();
  })());

function touch(name: string) {
  const e = index.get(name);
  if (e) e.used = Date.now();
}

async function remove(name: string) {
  const e = index.get(name);
  if (!e) return;
  const owned = available(name);
  index.delete(name);
  total -= e.size;
  if (DESKTOP) {
    if (owned) unlinkSync(path.join(dir, name));
    if (e.stamp) {
      const marker = markerFor(name, e.stamp);
      if (cacheStamp(marker)) unlinkSync(marker);
    }
    return;
  }
  await fs.rm(path.join(dir, name), {force: true}).catch(() => {});
}

// Least recently used out until the cache is under 80% of its cap (never the files just made, in `keep`).
// A fingerprint's files go together (a sprite is no use without its meta).
async function evict(keep: ReadonlySet<string> = new Set()) {
  const cap = envMB('STUDIO_TIMELINE_CACHE_MB', 256);
  if (total <= cap) return;
  const groups = new Map<string, {names: string[]; used: number}>();
  for (const [name, e] of index) {
    if (writing.has(name) || keep.has(name)) continue;
    const g = groups.get(name.split('.')[0]) ?? {names: [], used: 0};
    g.names.push(name);
    g.used = Math.max(g.used, e.used);
    groups.set(name.split('.')[0], g);
  }
  for (const g of [...groups.values()].sort((a, b) => a.used - b.used)) {
    if (total <= cap * 0.8) break;
    for (const name of g.names) await remove(name);
    evicted += g.names.length;
  }
}

type PublicationCheck = () => Promise<() => boolean>;
class PreviewUnavailable extends Error {}

// Writes a cache file whole (temp file, then rename) and counts it.
async function put(name: string, data: string | Buffer, check?: PublicationCheck) {
  const allowed = await check?.();
  if (DESKTOP && !allowed?.()) throw new PreviewUnavailable();
  checkCacheDirectory();
  const tmp = path.join(dir, `${name}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, data, {flag: 'wx'});
  try {
    await adopt(tmp, name, allowed);
  } catch (error) {
    if (!DESKTOP || cacheStamp(tmp)) await fs.rm(tmp, {force: true});
    throw error;
  }
}

async function adopt(tmp: string, name: string, allowed?: () => boolean) {
  const s = await fs.stat(tmp);
  const dest = path.join(dir, name);
  let stamp: string | undefined;
  if (DESKTOP) {
    // No event-loop turn between the live privacy check and publication.
    if (!allowed?.() || !cacheStamp(tmp)) throw new PreviewUnavailable();
    if (lstatSync(dest, {throwIfNoEntry: false}) && !available(name)) throw new Error('Preview cache file changed.');
    renameSync(tmp, dest);
    stamp = cacheStamp(dest);
    if (!stamp) throw new PreviewUnavailable();
    try {
      writeFileSync(markerFor(name, stamp), '', {flag: 'wx', mode: 0o600});
    } catch (error) {
      if (stamp === cacheStamp(dest)) unlinkSync(dest);
      throw error;
    }
  } else await fs.rename(tmp, dest);
  const old = index.get(name);
  if (old) total -= old.size;
  index.set(name, {size: s.size, used: Date.now(), stamp});
  total += s.size;
}

// A reason not to make anything new: too little free disk.
async function lowDisk(): Promise<string | null> {
  const need = envMB('STUDIO_TIMELINE_MIN_FREE_MB', 512);
  try {
    const s = await fs.statfs(dir);
    lastFree = s.bavail * s.bsize;
  } catch {
    return null;
  }
  const gb = (n: number) => `${(n / 1024 / MB).toFixed(1)} GB`;
  return lastFree < need ? `low disk space (${gb(lastFree)} free; timeline media needs ${gb(need)})` : null;
}

// ---------- sources ----------
const files = (fp: string, kind: Kind) => (kind === 'film' ? [`${fp}.film.jpg`, `${fp}.film.json`] : [`${fp}.peaks.json`]);
const metaName = (fp: string, kind: Kind) => (kind === 'film' ? `${fp}.film.json` : `${fp}.peaks.json`);

function fingerprint(kind: Kind, orig: FileId, from: FileId): string {
  const params = kind === 'film' ? [FILM_CELLS, FILM_STEP_MIN, FILM_CELL_AREA, FILM_PAD] : [PEAK_RATE, PEAK_SR, FLOOR_DB, MAX_PEAKS];
  const fp = sha(JSON.stringify([VERSION, kind, params, idKey(orig), idKey(from)]));
  if (!DESKTOP) return fp;
  // The disk index can be purged by project and recording even before the first status after a restart.
  const owner = path.basename(path.dirname(path.dirname(orig.abs)));
  return `cue-${sha(owner)}-${sha('raw/' + path.basename(orig.abs))}-${fp}`;
}

// A copy the frames can come from: not out of date,
// a picture, the same length within a frame or so, and the same shape.
async function sameTimings(orig: FileId, op: Probe, copy: FileId, cp: Probe): Promise<boolean> {
  if (!cp.video || !op.video || !await isCurrent(copy.abs, copy, orig)) return false;
  if (Math.abs(cp.duration - op.duration) > Math.max(0.15, op.duration * 0.01)) return false;
  const shape = (p: Probe) => p.video!.width / p.video!.height;
  return Math.abs(shape(cp) - shape(op)) / shape(op) < 0.03;
}

async function resolve(orig: FileId, op: Probe, proxy: FileId | null, mezz: FileId | null): Promise<Resolved> {
  let film: Pick | null = null;
  if (op.video) {
    for (const [from, id] of [['proxy', proxy], ['mezz', mezz]] as const) {
      if (!id) continue;
      const p = await probe(id).catch(() => null);
      if (p && await sameTimings(orig, op, id, p)) {
        film = {id, from, probe: p};
        break;
      }
    }
    film ??= {id: orig, from: 'original', probe: op};
  }
  // Only the same fresh copy that renderSource chose can supply the audio.
  let audio: Pick | null = null;
  let noAudio = 'no audio stream';
  if (mezz) {
    const p = await probe(mezz);
    if (p.audio) audio = {id: mezz, from: 'mezz', probe: p};
    else noAudio = `no audio in ${path.basename(mezz.abs)} (mezz/), which renders read`;
  } else if (op.audio) audio = {id: orig, from: 'original', probe: op};
  return {
    duration: op.duration,
    film,
    audio,
    noAudio,
    filmFp: film ? fingerprint('film', orig, film.id) : null,
    peaksFp: audio ? fingerprint('peaks', orig, audio.id) : null,
  };
}

// The cached meta of a fingerprint, when all its files are there.
async function cached(fp: string, kind: Kind): Promise<FilmMeta | PeaksMeta | null> {
  await cacheReady();
  if (!files(fp, kind).every(available)) return null;
  try {
    const meta = JSON.parse(await fs.readFile(path.join(dir, metaName(fp, kind)), 'utf8'));
    if (meta?.v !== VERSION || meta.kind !== kind) return null;
    if (kind === 'peaks') delete meta.data;
    for (const n of files(fp, kind)) touch(n);
    return meta;
  } catch {
    return null;
  }
}

async function makeFilm(pick: Pick, fp: string, check?: PublicationCheck): Promise<FilmMeta> {
  const v = pick.probe.video!;
  const duration = pick.probe.duration;
  const step = Math.ceil(Math.max(FILM_STEP_MIN, duration / FILM_CELLS) * 1000) / 1000;
  const expected = Math.ceil(duration / step) + 1;
  const shape = Math.min(5, Math.max(0.2, v.width / v.height));
  const cellH = Math.min(512, even(Math.sqrt(FILM_CELL_AREA / shape)));
  const cellW = Math.min(512, even(cellH * shape));
  const cols = Math.max(1, Math.min(expected, Math.ceil(Math.sqrt((expected * cellH) / cellW))));
  const rows = Math.ceil(expected / cols);
  const name = `${fp}.film.jpg`;
  const tmp = path.join(dir, `${name}.${process.pid}-${randomBytes(4).toString('hex')}.tmp.jpg`);
  // Frame k is the first one at or after k * step (select; 1 ms of slack, so a frame on the tick isn't lost
  // to float error), and showinfo reports its exact time, so the editor never assumes a frame's time.
  const times: number[] = [];
  const vf = [
    `select='gte(t,selected_n*${step}-0.001)'`,
    'showinfo',
    `scale=${cellW}:${cellH}:force_original_aspect_ratio=increase:flags=bilinear`,
    `crop=${cellW}:${cellH}`,
    'setsar=1',
    `tile=${cols}x${rows}:padding=${FILM_PAD}:color=black`,
  ].join(',');
  const perSecond = pick.from === 'original' ? 2 : 0.5;
  writing.add(name).add(`${fp}.film.json`);
  try {
    const image = await run('ffmpeg', [
      '-hide_banner', '-nostats', '-nostdin', '-v', 'info', '-threads', '2', '-protocol_whitelist', 'file', '-i', pick.id.abs,
      '-map', `0:${v.index}`, '-an', '-sn', '-dn', '-vf', vf, '-frames:v', '1', '-fps_mode', 'passthrough', '-q:v', '5',
      ...(DESKTOP ? ['-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1'] : ['-f', 'image2', '-update', '1', '-y', tmp]),
    ], {
      timeoutMs: Math.min(900_000, Math.max(60_000, (30 + duration * perSecond) * 1000)),
      onStderrLine: (l) => {
        const m = /Parsed_showinfo.*\] n:\s*\d+\s+pts:\s*\S+\s+pts_time:\s*([-+\d.e]+)/.exec(l);
        if (m) times.push(ms(Number(m[1])));
      },
    });
    const count = Math.min(times.length, cols * rows);
    if (!count) throw new Error('ffmpeg decoded no frames');
    const meta: FilmMeta = {v: VERSION, kind: 'film', from: pick.from, duration: ms(duration), step, cols, rows, cellW, cellH, pad: FILM_PAD, times: times.slice(0, count)};
    if (DESKTOP) await put(name, image, check);
    else await adopt(tmp, name);
    await put(`${fp}.film.json`, JSON.stringify(meta), check);
    return meta;
  } finally {
    if (!DESKTOP) await fs.rm(tmp, {force: true}).catch(() => {});
    writing.delete(name);
    writing.delete(`${fp}.film.json`);
  }
}

async function makePeaks(pick: Pick, fp: string, check?: PublicationCheck): Promise<PeaksMeta> {
  const a = pick.probe.audio!;
  const duration = pick.probe.duration;
  const per = duration * PEAK_RATE > MAX_PEAKS ? Math.ceil((PEAK_SR * duration) / MAX_PEAKS) : PEAK_SR / PEAK_RATE; // samples per peak
  const peaks = new Uint8Array(Math.min(MAX_PEAKS, Math.ceil(((duration + 1) * PEAK_SR) / per)));
  let n = 0;
  let inWin = 0;
  let max = 0;
  let carry: number | null = null;
  const push = () => {
    if (n < peaks.length) peaks[n++] = max <= 0 ? 0 : Math.max(0, Math.min(255, Math.round(((20 * Math.log10(max / 32768) - FLOOR_DB) / -FLOOR_DB) * 255)));
    inWin = 0;
    max = 0;
  };
  const sample = (s: number) => {
    const m = s < 0 ? -s : s;
    if (m > max) max = m;
    if (++inWin === per) push();
  };
  const name = `${fp}.peaks.json`;
  writing.add(name);
  try {
    await run('ffmpeg', [
      '-hide_banner', '-nostats', '-nostdin', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file', '-i', pick.id.abs,
      // aresample async/first_pts: silence where the audio starts after 0 or has gaps, so peak i is at i/rate
      // seconds of the file, as the video plays it.
      '-map', `0:${a.index}`, '-vn', '-sn', '-dn', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', String(PEAK_SR), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
    ], {
      timeoutMs: Math.min(600_000, Math.max(30_000, (20 + duration * 0.25) * 1000)),
      onStdout: (b) => {
        let i = 0;
        if (carry !== null && b.length) {
          sample(((b[0] << 8) | carry) << 16 >> 16);
          carry = null;
          i = 1;
        }
        for (; i + 1 < b.length; i += 2) sample(b.readInt16LE(i));
        if (i < b.length) carry = b[i];
      },
    });
    if (inWin) push();
    const rate = PEAK_SR / per;
    const meta: PeaksMeta = {v: VERSION, kind: 'peaks', from: pick.from, duration: ms(duration), rate, count: n, floorDb: FLOOR_DB};
    await put(name, JSON.stringify({...meta, data: Buffer.from(peaks.subarray(0, n)).toString('base64')}), check);
    return meta;
  } finally {
    writing.delete(name);
  }
}

// ---------- state per source ----------
const entries = new Map<string, Entry>(); // by key
const byAbs = new Map<string, string>(); // a source's path -> its current key
const lastFp = new Map<string, string>(); // `${kind}|${abs}` -> the fingerprint last made for it
const inflight = new Map<string, Promise<FilmMeta | PeaksMeta>>(); // `${kind}:${fp}`

function remember(key: string, abs: string): Entry {
  let e = entries.get(key);
  if (!e) {
    e = {key, abs, kinds: {}, running: {}, touched: Date.now()};
    entries.set(key, e);
    // The same file changed: its entry for the old version goes (unless still working).
    const old = byAbs.get(abs);
    if (old && old !== key && !entries.get(old)?.resolving && !Object.keys(entries.get(old)?.running ?? {}).length) entries.delete(old);
    byAbs.set(abs, key);
    if (entries.size > MAX_ENTRIES) {
      const idle = [...entries.values()].filter((x) => !x.resolving && !Object.keys(x.running).length).sort((a, b) => a.touched - b.touched);
      for (const x of idle.slice(0, entries.size - MAX_ENTRIES)) entries.delete(x.key);
    }
  }
  e.touched = Date.now();
  return e;
}

function startResolve(e: Entry, orig: FileId, proxy: FileId | null, mezz: FileId | null) {
  if (e.resolved || e.resolving || (e.error && Date.now() - e.error.at < RETRY_MS)) return;
  e.error = undefined;
  e.resolving = (async () => {
    try {
      e.resolved = await resolve(orig, await probe(orig), proxy, mezz);
    } catch (err) {
      e.error = {error: msg(err), at: Date.now()};
    } finally {
      e.resolving = undefined;
    }
  })();
}

function startKind(e: Entry, kind: Kind, video: string) {
  const r = e.resolved;
  if (!r || e.running[kind]) return;
  const st = e.kinds[kind];
  // A ready file can have been evicted since: then it is made again.
  if (st?.status === 'ready' && st.meta && files(st.file.split('.')[0], kind).every(available)) return;
  if (st?.status === 'none') return;
  if (st?.status === 'error' && Date.now() - st.at < RETRY_MS) return;
  const pick = kind === 'film' ? r.film : r.audio;
  const fp = kind === 'film' ? r.filmFp : r.peaksFp;
  if (!pick || !fp) {
    e.kinds[kind] = {status: 'none', reason: kind === 'film' ? 'no video stream' : r.noAudio};
    return;
  }
  e.kinds[kind] = {status: 'pending'};
  e.running[kind] = (async () => {
    try {
      let meta = await cached(fp, kind);
      if (!meta) {
        const low = await lowDisk();
        if (low) {
          e.kinds[kind] = {status: 'error', error: low, at: 0}; // checked again on the next request
          return;
        }
        const job = `${kind}:${fp}`;
        let p = inflight.get(job);
        if (!p) {
          // Evict before reporting a ready file to keep the cache within its cap.
          const check = DESKTOP ? () => authorize(e, video, [kind]) : undefined;
          p = jobs.run<FilmMeta | PeaksMeta>(async () => {
            const allowed = await check?.();
            if (allowed && !allowed()) throw new PreviewUnavailable();
            return kind === 'film' ? makeFilm(pick, fp, check) : makePeaks(pick, fp, check);
          }).then(async (made) => {
            await evict(new Set(files(fp, kind)));
            return made;
          });
          inflight.set(job, p);
          p.catch(() => {}).finally(() => inflight.delete(job));
        }
        meta = await p;
      }
      if (DESKTOP && entries.get(e.key) !== e) return;
      e.kinds[kind] = {status: 'ready', file: files(fp, kind)[0], meta};
      // The files made for this source's previous version are no use now.
      const prev = lastFp.get(`${kind}|${e.abs}`);
      lastFp.set(`${kind}|${e.abs}`, fp);
      if (prev && prev !== fp) for (const n of files(prev, kind)) await remove(n);
    } catch (err) {
      if (err instanceof Busy || err instanceof PreviewUnavailable) delete e.kinds[kind]; // queue full: asked again on the next request
      else e.kinds[kind] = {status: 'error', error: msg(err), at: Date.now()};
    } finally {
      delete e.running[kind];
    }
  })();
}

const until = (p: Promise<unknown> | undefined, deadline: number) =>
  p ? Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now())))]) : Promise.resolve();

// A cached fingerprint is shared across videos. A URL is issued only to one video, and
// cannot outlive its entry. Recheck both the original and the actual decoding input.
async function authorize(e: Entry, video: string, kinds: readonly Kind[], protection?: DesktopBatch['hidden']): Promise<() => boolean> {
  const scope = e.desktop!;
  requireDesktopVideo(video);
  const inputs = new Map([[scope.src, scope.orig]]);
  for (const kind of kinds) {
    const pick = kind === 'film' ? e.resolved?.film : e.resolved?.audio;
    if (pick) inputs.set(path.relative(projectPath(scope.owner), pick.id.abs), pick.id);
  }
  const hidden = protection ?? await protectedSourceFor(video);
  // Selection can change while another item in a status batch is waiting for FFmpeg.
  const selection = () => [
    fileStamp(projectPath(scope.owner, '.studio/library.json')),
    fileStamp(projectPath(video, 'edit.json')),
    fileStamp(projectPath(scope.owner, '.studio/protection.json')),
  ].join('|');
  const before = selection();
  for (const src of inputs.keys()) {
    if (hidden(src)) throw new PreviewUnavailable();
    await requireDesktopSource(video, src);
  }
  return () => {
    try {
      if (entries.get(e.key) !== e || mediaOwner(video) !== scope.owner || before !== selection()) return false;
      for (const [src, file] of inputs) {
        if (hidden(src)) return false;
        const current = lstatSync(projectPath(video, src), {throwIfNoEntry: false});
        if (!current?.isFile() || current.ino !== file.ino || current.ctimeMs !== file.ctimeMs ||
            current.mtimeMs !== file.mtimeMs || current.size !== file.size) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
}

function desktopUrl(e: Entry, video: string, kind: Kind): string {
  const urls = e.desktop!.urls;
  for (const [name, grant] of urls) if (grant.video === video && grant.kind === kind) return name;
  const name = randomBytes(16).toString('hex') + (kind === 'film' ? '.film.jpg' : '.peaks.json');
  urls.set(name, {video, kind});
  return name;
}

async function sendDesktopFile(name: string, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  try {
    for (const e of entries.values()) {
      const grant = e.desktop?.urls.get(name);
      if (!grant) continue;
      const state = e.kinds[grant.kind];
      if (state?.status !== 'ready' || !available(state.file)) break;
      const file = path.join(dir, state.file);
      const data = await fs.readFile(file, {flag: constants.O_RDONLY | constants.O_NOFOLLOW});
      const allowed = await authorize(e, grant.video, [grant.kind]);
      if (!allowed() || !available(state.file) || state !== e.kinds[grant.kind]) break;
      touch(state.file);
      res.type(grant.kind === 'film' ? 'image/jpeg' : 'application/json').end(data);
      return;
    }
  } catch {
    // An unreadable file, missing membership or unverifiable ledger all revoke access.
  }
  res.status(404).end();
}

export async function desktopTimelineBytes(): Promise<number> {
  if (!DESKTOP) return 0;
  await cacheReady();
  let bytes = 0;
  for (const [name, entry] of index) if (available(name)) bytes += entry.size;
  return bytes;
}

type RetainedSources = {owner: string; visible: ReadonlySet<string>};
export async function clearDesktopTimeline(retain?: RetainedSources): Promise<void> {
  if (!DESKTOP) return;
  await cacheReady();
  checkCacheDirectory();
  for (const [key, e] of entries) {
    if (retain && (retain.owner !== e.desktop?.owner || retain.visible.has(e.desktop.src))) continue;
    entries.delete(key);
    if (e.desktop) probeCache.delete(idKey(e.desktop.orig));
    for (const input of [e.resolved?.audio, e.resolved?.film]) if (input) probeCache.delete(idKey(input.id));
    byAbs.delete(e.abs);
    lastFp.delete('film|' + e.abs);
    lastFp.delete('peaks|' + e.abs);
  }
  if (!retain) {
    byAbs.clear();
    lastFp.clear();
    probeCache.clear();
  }
  const owner = retain && sha(retain.owner);
  const visible = new Set(retain && [...retain.visible].map(sha));
  for (const name of [...index.keys()]) {
    const match = desktopFile.exec(name);
    if (!match || (retain && (match[1] !== owner || visible.has(match[2])))) continue;
    await remove(name);
  }
}

function kindStatus(e: Entry, kind: Kind, video: string): KindStatus {
  const st = e.kinds[kind];
  if (!st || st.status === 'pending') return {status: 'pending'};
  if (st.status === 'ready') return {...st.meta, status: 'ready', url: `/api/timeline/file/${DESKTOP ? desktopUrl(e, video, kind) : st.file}`};
  if (st.status === 'none') return {status: 'none', reason: st.reason};
  return {status: 'error', error: st.error};
}

type Item = {src: string; film: boolean; peaks: boolean};

// 'missing' clears already loaded media in TimelineMedia.tsx. 'skipped' alone keeps it.
function withheld(src: string): SourceStatus {
  return {src, status: 'missing', film: {status: 'skipped'}, peaks: {status: 'skipped'}};
}

type DesktopBatch = {hidden: (src: unknown) => boolean; entries: Map<string, Entry>};

async function statusOf(project: string, it: Item, deadline: number, scanned: ProbeCache, claims: Claims, batch?: DesktopBatch): Promise<SourceStatus> {
  const skipped = {status: 'skipped'} as const;
  const fail = (error: string): SourceStatus => ({src: it.src, status: 'error', error, film: skipped, peaks: skipped});
  if (batch) {
    if (!it.src.startsWith('raw/') || batch.hidden(it.src)) return withheld(it.src);
    await requireDesktopSource(project, it.src);
  }
  let abs: string;
  try {
    abs = projectPath(project, it.src);
  } catch (e) {
    return fail(msg(e));
  }
  if (!VIDEO_EXT.test(abs)) return fail('not a video file (.mov, .mp4, .m4v, .mkv or .webm)');
  const orig = await fileId(abs);
  if (!orig) return {src: it.src, status: 'missing', error: 'file not found', film: skipped, peaks: skipped};
  Object.assign(orig, await asSource(project, it.src, orig, scanned));
  const rel = path.relative(projectPath(mediaOwner(project)), abs).split(path.sep);
  const [proxy, render] = await Promise.all([
    rel[0] === 'raw' && rel.length === 2 ? fileId(projectPath(project, copyPath('proxy', abs, claims))) : null,
    renderSource(project, it.src, orig, claims),
  ]);
  const mezz = render === it.src ? null : await fileId(projectPath(project, render));
  if (batch?.hidden(it.src)) return withheld(it.src);
  const e = remember([idKey(orig), proxy ? idKey(proxy) : '-', mezz ? idKey(mezz) : '-'].join('|'), abs);
  if (batch) {
    e.desktop ??= {owner: mediaOwner(project), src: it.src, orig, urls: new Map()};
    batch.entries.set(it.src, e);
  }
  startResolve(e, orig, proxy, mezz);
  await until(e.resolving, deadline);
  if (e.resolved) {
    const want = (['film', 'peaks'] as const).filter((k) => it[k]);
    if (batch && (batch.hidden(it.src) || entries.get(e.key) !== e)) return withheld(it.src);
    for (const k of want) startKind(e, k, project);
    await until(Promise.all(want.map((k) => e.running[k])), deadline);
  }
  if (!e.resolved) return e.error ? fail(e.error.error) : {src: it.src, status: 'pending', film: it.film ? {status: 'pending'} : skipped, peaks: it.peaks ? {status: 'pending'} : skipped};
  const film = it.film ? kindStatus(e, 'film', project) : skipped;
  const peaks = it.peaks ? kindStatus(e, 'peaks', project) : skipped;
  const pending = film.status === 'pending' || peaks.status === 'pending';
  return {src: it.src, status: pending ? 'pending' : 'ready', duration: ms(e.resolved.duration), film, peaks};
}

function readItems(body: unknown): Item[] {
  const items = (body as {items?: unknown})?.items;
  if (!Array.isArray(items) || items.length > MAX_ITEMS) throw new Error(`items: a list of at most ${MAX_ITEMS} {src, film, peaks}`);
  return items.map((x) => {
    const src = (x as {src?: unknown})?.src;
    if (typeof src !== 'string' || !src || src.length > 1024) throw new Error('each item needs a src (a path in the project)');
    return {src, film: !!(x as Item).film, peaks: !!(x as Item).peaks};
  });
}

export function timelineMediaStats() {
  return {
    ffmpeg: {...jobs.stats(), spawned: counters.ffmpeg},
    ffprobe: {...probes.stats(), spawned: counters.ffprobe},
    cache: {dir, files: index.size, bytes: total, capBytes: envMB('STUDIO_TIMELINE_CACHE_MB', 256), evicted},
    minFreeBytes: envMB('STUDIO_TIMELINE_MIN_FREE_MB', 512),
    freeBytes: lastFree,
    sources: entries.size,
  };
}

// Mount before the server's catch-all for unknown /api routes.
export function registerTimelineMedia(app: Express): void {
  app.post('/api/timeline/:project/status', express.json({limit: '1mb'}), async (req: Request, res: Response) => {
    const project = String(req.params.project);
    let items: Item[];
    try {
      if (DESKTOP) {
        res.set('Cache-Control', 'no-store');
        requireDesktopVideo(project);
      }
      projectPath(project);
      items = readItems(req.body);
      await cacheReady();
    } catch (e) {
      res.status(400).json({error: msg(e)});
      return;
    }
    const deadline = Date.now() + SETTLE_MS;
    const scanned = await readProbes(project);
    const claims = await readClaims(project, scanned);
    const batch: DesktopBatch | undefined = DESKTOP
      ? {hidden: await protectedSourceFor(project).catch(() => () => true), entries: new Map()}
      : undefined;
    const out = await Promise.all(items.map(async (it): Promise<SourceStatus> => {
      try {
        return await statusOf(project, it, deadline, scanned, claims, batch);
      } catch (e) {
        if (DESKTOP) return withheld(it.src);
        return {src: it.src, status: 'error', error: msg(e), film: {status: 'skipped'}, peaks: {status: 'skipped'}};
      }
    }));
    if (batch) {
      // Recheck every source after the slowest item finishes, using one fresh ledger for the batch.
      const hidden = await protectedSourceFor(project).catch(() => () => true);
      const checks = await Promise.all(out.map(result => {
        const entry = batch.entries.get(result.src);
        if (!entry) return;
        const kinds = (['film', 'peaks'] as const).filter(k => result[k].status === 'ready');
        return authorize(entry, project, kinds, hidden).catch(() => () => false);
      }));
      checks.forEach((allowed, i) => {
        if (allowed && !allowed()) out[i] = withheld(out[i].src);
      });
    }
    const pending = out.some((s) => s.status === 'pending');
    res.json({sources: Object.fromEntries(out.map((s) => [s.src, s])), retryMs: pending ? (jobs.stats().queued > 4 ? 1500 : 500) : null});
  });

  app.get('/api/timeline/file/:name', (req: Request, res: Response) => {
    const name = String(req.params.name);
    if (DESKTOP) return sendDesktopFile(name, res);
    if (!/^[0-9a-f]{24}\.(film\.jpg|peaks\.json)$/.test(name) || !index.has(name)) {
      res.status(404).end();
      return;
    }
    touch(name);
    res.sendFile(name, {root: dir, headers: {'Cache-Control': 'public, max-age=31536000, immutable'}}, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  app.get('/api/timeline/stats', (_req: Request, res: Response) => {
    res.json(timelineMediaStats());
  });
}
