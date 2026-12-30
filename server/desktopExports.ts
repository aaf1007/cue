import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {copyFile, open} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {RequestHandler} from 'express';
import {
  DesktopExportError, desktopExportOptions, type DesktopExportJob, type DesktopExportOptions,
} from '../shared/desktopExports.ts';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {DESKTOP, mediaUrl, projectPath, renderOrigin} from './paths.ts';
import {guardMaskCorrections} from './sourcePrivacy.ts';

const directory = '.studio/exports';
const journalName = /^[a-f0-9-]{36}\.json$/;
const inputName = /^input-\d+\.(?:mp4|mov|m4v|mkv|webm|wav|mp3|m4a|flac|png|jpe?g)$/i;
// Remotion's fast-start pass writes a UUID sibling until FFmpeg has finished.
const stagedMovie = /^video\.(mp4|mov)(?:\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.remotion-in-progress)?$/;
const active = new Map<string, DesktopExportJob>();
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const interrupted = 'Export interrupted. Check the saved cut and retry.';
const changed = 'Export media changed or went missing. Check the recordings and retry.';

// Saved before the movie gets its name in out/, so a restart can tell a finished export from a partial one.
type Publication = {out: string; stamp: string; sha256: string};

type Receipt = DesktopExportJob & {
  video: string;
  scratchIdentity: string;
  coverage?: EditDoc;
  publication?: Publication;
  outputIdentity?: string;
};

export class DesktopExportConflict extends DesktopExportError {
  override readonly name = 'DesktopExportConflict';
  readonly status = 409;
}

function identity(video: string, rel: string): string {
  const file = fs.lstatSync(projectPath(video, rel), {bigint: true});
  if (!file.isFile() || !file.size || file.nlink !== 1n) throw new DesktopExportError(changed);
  return digest([file.dev, file.ino, file.birthtimeNs, file.mtimeNs, file.ctimeNs, file.size].join(':'));
}

// Unlike identity, this survives what changes only ctime: Finder tags, linking and unlinking. The device
// number is left out too, as it can change when the Mac restarts.
function stampOf(file: string): string | undefined {
  const info = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
  return info?.isFile() ? digest([info.ino, info.birthtimeNs, info.mtimeNs, info.size].join(':')) : undefined;
}

// Playback checks every range request, so read each version of a file only once.
const hashes = new Map<string, Promise<string>>();
function contentHash(video: string, rel: string, signal?: AbortSignal): Promise<string> {
  const before = identity(video, rel);
  const read = async (): Promise<string> => {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(projectPath(video, rel),{signal})) hash.update(chunk);
    if (identity(video, rel) !== before) throw new DesktopExportError(changed);
    return hash.digest('hex');
  };
  // A staging file belongs to a single cancellable job. Linking it will
  // change its identity, so never share that read with playback or cache it.
  if (signal) return read();
  const known = hashes.get(before);
  if (known) return known;
  const result = read();
  hashes.set(before, result);
  result.catch(() => hashes.delete(before));
  return result;
}

function syncFile(file: string): void {
  const fd = fs.openSync(file, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// Acknowledgment must survive a process kill. Flush the record and its rename before starting work.
function save(receipt: Receipt): void {
  const {video, status} = receipt;
  const folder = projectPath(video, directory);
  const file = projectPath(video, directory + '/' + status.id + '.json');
  const temp = file + '.' + randomUUID();
  try {
    const checksum = digest(JSON.stringify(receipt));
    fs.writeFileSync(temp, JSON.stringify({receipt, checksum}), {flag: 'wx', flush: true, mode: 0o600});
    fs.renameSync(temp, file);
    try {
      syncFile(folder);
    } catch (cause) {
      // After the final rename the movie is already durable. Even if a
      // restart sees the previous receipt, its flushed publication stamp
      // recovers the movie. Rolling it back now can leave a false success.
      if (status.stage !== 'done' || !receipt.outputIdentity || !receipt.publication) throw cause;
      console.warn('Could not flush completed export history for ' + status.id);
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') fs.rmSync(temp, {force: true});
    throw new DesktopExportError('Could not save export history. Check disk space and retry.', {cause});
  }
}

function receipts(video: string): Receipt[] {
  if (!DESKTOP) return [];
  const folder = projectPath(video, directory);
  if (!fs.existsSync(folder)) return [];
  const results: Receipt[] = [];
  for (const name of fs.readdirSync(folder).filter(name => journalName.test(name))) {
    try {
      const file = projectPath(video, directory + '/' + name);
      const {receipt, checksum}: {receipt: Receipt; checksum: string} = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (receipt.video !== video || receipt.status.id + '.json' !== name || digest(JSON.stringify(receipt)) !== checksum ||
          !Number.isSafeInteger(receipt.at) || !/^[0-9a-f]{12}$/.test(receipt.revision)) continue;
      receipt.options = desktopExportOptions(receipt.options);
      results.push(receipt);
    } catch {
      // A missing or broken receipt cannot authorize any output or scratch cleanup.
    }
  }
  return results.sort((a, b) => b.at - a.at);
}

function scratch(video: string, id: string): string {
  return projectPath(video, directory + '/' + id);
}

function scratchIdentities(folder: string): {current: string; earlier: string} {
  const info = fs.lstatSync(folder, {bigint: true});
  if (!info.isDirectory()) throw new DesktopExportError(changed);
  const current = [info.ino, info.birthtimeNs].join(':'); // No device number, as in stampOf.
  return {current: digest(current), earlier: digest(info.dev + ':' + current)}; // Earlier receipts included it.
}

// Never recursively delete a directory found on disk. Only Cue's own generated leaves are disposable.
function cleanup(receipt: Receipt): void {
  const folder = scratch(receipt.video, receipt.status.id);
  if (!fs.existsSync(folder)) return;
  const {current, earlier} = scratchIdentities(folder);
  if (receipt.scratchIdentity !== current && receipt.scratchIdentity !== earlier) return;
  for (const name of fs.readdirSync(folder)) {
    if (stagedMovie.exec(name)?.[1] !== (receipt.options.format ?? 'mp4') && !inputName.test(name)) continue;
    const file = path.join(folder, name);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
}

// What became of a job that is no longer running. Never publishes: that needs a new privacy check.
function settledStatus({video, status, publication}: Receipt): RenderStatus {
  if (!isRendering(status)) return status;
  try {
    if (publication && stampOf(projectPath(video, publication.out)) === publication.stamp) {
      return {...status, stage: 'done', progress: 1, out: publication.out};
    }
  } catch {
    // A linked or unreadable movie can't be verified as this job's.
  }
  return {...status, stage: 'error', progress: 0, error: interrupted};
}

export function recoverDesktopExports(video: string): void {
  let records: Receipt[];
  try {
    records = receipts(video);
  } catch {
    // A damaged journal in one video should not prevent opening the rest of the library.
    console.warn('Could not read export history for ' + video);
    return;
  }
  for (const receipt of records) {
    const {id} = receipt.status;
    if (active.has(id)) continue;
    try {
      cleanup(receipt); // First, as a published movie may still share its data with the temporary name.
      if (isRendering(receipt.status)) save({...receipt, status: settledStatus(receipt)});
    } catch {
      // A full or read-only disk must not prevent opening the library. Retry cleanup on next launch.
      console.warn('Could not finish export recovery for ' + id);
    }
  }
}

export function desktopExportJobs(video: string): DesktopExportJob[] {
  return receipts(video).map(receipt => {
    const {at, options, revision, status} = receipt;
    const running = active.get(status.id);
    if (running) return structuredClone(running);
    return {at, options, revision, status: settledStatus(receipt)};
  });
}

// The cut behind each of these movies, for those that still hold the bytes Cue published.
export async function publishedCoverage(video: string, files: string[]): Promise<Map<string, EditDoc>> {
  const byName = new Map<string, Receipt>();
  for (const record of receipts(video).reverse()) {
    if (record.status.stage === 'done') byName.set(record.status.out.normalize(), record);
  }
  const verified = new Map<string, EditDoc>();
  await Promise.all(files.map(async file => {
    const record = byName.get(file.normalize());
    // An animation-only movie has a verified empty recording list. Legacy jobs may have no receipt coverage.
    if (!record?.coverage || !Array.isArray(record.coverage.clips)) return;
    try {
      // A Finder tag changes the identity but not the movie. Only its contents can tell that from a swap.
      const same = record.outputIdentity === identity(video, file)
        || (record.publication && record.publication.sha256 === await contentHash(video, file));
      if (same) verified.set(file, record.coverage);
    } catch {
      // Missing, linked or changing files stay unverified.
    }
  }));
  return verified;
}

// Only the headless renderer has this route, and only for the life of this job. Neither the
// video ID nor a path supplied by a client is used to look up a file on disk.
type Snapshot = {video: string; rel: string; stamp: string};
const snapshots = new Map<string, Snapshot>();
export const frozenExportMedia: RequestHandler = (req, res, next) => {
  if (!/^\/frozen\/[a-f0-9-]{36}\//.test(req.path)) return next();
  const copy = snapshots.get(req.path);
  if (!copy || res.locals.render !== true || !['GET', 'HEAD'].includes(req.method)) return void res.status(403).end();
  try {
    if (identity(copy.video, copy.rel) !== copy.stamp) return void res.status(403).end();
    const file = projectPath(copy.video, copy.rel);
    res.set('Cache-Control', 'no-store').sendFile(path.basename(file), {root: path.dirname(file)}, error => {
      if (error && !res.headersSent) res.status(404).end();
    });
  } catch {
    res.status(403).end();
  }
};

// Keep only what sourcePrivacyProblem needs. Captions, notes and other private metadata stay in the edit.
function coverage(edit: EditDoc): EditDoc {
  const {width, height, fps} = edit;
  const clips = edit.clips.map(({id, src, in: start, out, speed, fit, zoom, blur, visuals}) => ({
    id, src, in: start, out, speed, fit, zoom, visuals, blur: blur?.map(({x, y, w, h, from, to}) => ({x, y, w, h, from, to})),
  }));
  return {version: 2, width, height, fps, clips, texts: []};
}

export class DesktopExport {
  readonly video: string;
  readonly options: DesktopExportOptions;
  readonly revision: string;
  readonly sources = new Map<string, string>();
  private readonly inputs = new Map<string, string>();
  private readonly checkMasks: () => void;
  private readonly copies = new Map<string, Snapshot>();
  private receipt!: Receipt;
  private completed?: {identity: string; sha256: string};

  constructor(video: string, options: DesktopExportOptions, revision: string) {
    this.checkMasks = guardMaskCorrections(video);
    this.video = video;
    this.options = options;
    this.revision = revision;
  }

  pin(rel: string): void {
    if (!this.inputs.has(rel)) this.inputs.set(rel, identity(this.video, rel));
  }

  check(): void {
    this.checkMasks();
    try {
      for (const [rel, stamp] of this.inputs) if (identity(this.video, rel) !== stamp) throw new DesktopExportError(changed);
      for (const {video, rel, stamp} of this.copies.values()) if (identity(video, rel) !== stamp) throw new DesktopExportError(changed);
    } catch (cause) {
      throw new DesktopExportError(changed, {cause});
    }
  }

  // Only a repeat of the running request may share its job. Any other would silently get the wrong movie.
  assertRepeats(running: RenderStatus): void {
    if (running.stage === 'cancelling') {
      throw new DesktopExportConflict('The previous export is still stopping. Try again in a moment.');
    }
    const job = active.get(running.id);
    if (job?.revision === this.revision && isDeepStrictEqual(job.options, this.options)) return;
    throw new DesktopExportConflict('Another export of this video is still running. Wait for it or cancel it, then export again.');
  }

  begin(status: RenderStatus): void {
    this.check();
    const last = receipts(this.video)[0]?.at ?? 0;
    const at = Math.max(Date.now(), last + 1);
    const folder = projectPath(this.video, directory);
    if (fs.mkdirSync(folder, {recursive: true})) {
      syncFile(path.dirname(folder));
      syncFile(projectPath(this.video));
    }
    const work = scratch(this.video, status.id);
    fs.mkdirSync(work, {mode: 0o700});
    this.receipt = {video: this.video, options: this.options, revision: this.revision, at, status, scratchIdentity: scratchIdentities(work).current};
    try {
      save(this.receipt);
    } catch (error) {
      cleanup(this.receipt);
      throw error;
    }
  }

  update(status: RenderStatus): void {
    const {at, revision, options} = this.receipt;
    if (isRendering(status)) {
      active.set(status.id, {at, revision, options, status});
      return;
    }
    active.delete(status.id);
    if (status.stage === 'done') return; // Already durable inside the publication lock.
    try {
      save({...this.receipt, status});
    } catch {
      // A pending record remains recoverable even if disk space runs out during cancellation.
      console.warn('Could not save final export status for ' + status.id);
    }
  }

  get outputLocation(): string {
    return projectPath(this.video, this.movie);
  }

  private get movie(): string {
    // Remotion selects the FFmpeg fast-start muxer from the staging extension.
    return [directory, this.receipt.status.id, 'video.' + (this.options.format ?? 'mp4')].join('/');
  }

  // Flush and hash the movie outside the privacy lock and while cancellation is still available.
  async finishMovie(signal: AbortSignal): Promise<void> {
    const completed = identity(this.video, this.movie);
    const file = await open(this.outputLocation, 'r');
    try { await file.sync(); } finally { await file.close(); }
    signal.throwIfAborted();
    this.completed = {identity: completed, sha256: await contentHash(this.video, this.movie, signal)};
  }

  async freeze(urls: Record<string, string>, signal: AbortSignal): Promise<void> {
    this.check();
    const id = this.receipt.status.id;
    const origin = renderOrigin();
    const prefix = mediaUrl(this.video, '', origin);
    for (const [key, url] of Object.entries(urls)) {
      signal.throwIfAborted();
      if (!url.startsWith(prefix)) continue; // Built-in effects are synthesized by Cue itself.
      const source = decodeURIComponent(url.slice(prefix.length));
      if (source.startsWith('mattes/')) this.pin(source); // May have been generated just now.
      if (!this.inputs.has(source)) throw new DesktopExportError(changed);
      const name = 'input-' + this.copies.size + path.extname(source);
      if (!inputName.test(name)) throw new DesktopExportError('Unsupported export media.');
      const rel = [directory, id, name].join('/');
      // APFS clones share storage until a file changes. Other filesystems make a private copy.
      await copyFile(projectPath(this.video, source), projectPath(this.video, rel), fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
      const copy = {video: this.video, rel, stamp: identity(this.video, rel)};
      const route = '/frozen/' + randomUUID() + '/' + name;
      this.copies.set(route, copy);
      snapshots.set(route, copy);
      urls[key] = origin + '/media' + route;
    }
    this.check();
    this.inputs.clear(); // The render reads only its verified copies, so the originals may change from here on.
  }

  close(): void {
    for (const key of this.copies.keys()) snapshots.delete(key);
    try {
      cleanup(this.receipt);
    } catch {
      console.warn('Could not finish export cleanup for ' + this.receipt.status.id);
    }
  }

  // Called synchronously inside publishWithSourcePrivacy, with no gap between verification and link.
  publish(edit: EditDoc, claimOutput: () => void): string {
    const temp = this.outputLocation;
    const folder = projectPath(this.video, 'out');
    if (fs.mkdirSync(folder, {recursive: true})) syncFile(projectPath(this.video));
    const time = new Date(this.receipt.at).toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const stem = this.options.filename?.slice(0, -4) ?? this.video + '-' + time;
    this.check();
    const {completed} = this;
    const stamp = stampOf(temp);
    if (!completed || !stamp || identity(this.video, this.movie) !== completed.identity) throw new DesktopExportError(changed);
    claimOutput();
    for (let i = 1; i <= 1000; i++) {
      const name = stem + (i === 1 ? '' : ' (' + i + ')') + '.' + (this.options.format ?? 'mp4');
      const file = path.join(folder, name);
      if (fs.lstatSync(file, {throwIfNoEntry: false})) continue;
      const out = 'out/' + name;
      const receipt: Receipt = {...this.receipt, coverage: coverage(edit), publication: {out, stamp, sha256: completed.sha256}};
      save(receipt);
      try {
        fs.linkSync(temp, file);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw cause;
      }
      try {
        syncFile(folder);
        fs.unlinkSync(temp);
        save({...receipt, outputIdentity: identity(this.video, out), status: {...receipt.status, stage: 'done', progress: 1, out}});
      } catch (error) {
        // Only roll back the file just linked. A replacement is no longer ours to remove.
        if (stampOf(file) === stamp) fs.unlinkSync(file);
        throw error;
      }
      return out;
    }
    throw new DesktopExportError('That filename is already taken. Choose another filename.');
  }
}
