import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {copyFile, open} from 'node:fs/promises';
import path from 'node:path';
import type {RequestHandler} from 'express';
import {
  DesktopExportError, desktopExportOptions, type DesktopExportJob, type DesktopExportOptions,
} from '../shared/desktopExports.ts';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {sourcePrivacyProblem, type SourceRule} from '../shared/sourcePrivacy.ts';
import {DESKTOP, mediaUrl, projectPath, renderOrigin} from './paths.ts';

const directory = '.studio/exports';
const journalName = /^[a-f0-9-]{36}\.json$/;
const inputName = /^input-\d+\.(?:mp4|mov|m4v|mkv|webm|wav|mp3|m4a|flac|png|jpe?g)$/i;
const active = new Map<string, DesktopExportJob>();
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const interrupted = 'Export interrupted. Check the saved cut and retry.';
const changed = 'Export media changed or went missing. Check the recordings and retry.';

type Receipt = DesktopExportJob & {
  video: string;
  scratchIdentity: string;
  coverage?: EditDoc;
  outputIdentity?: string;
};

function identity(video: string, rel: string): string {
  const file = fs.lstatSync(projectPath(video, rel), {bigint: true});
  if (!file.isFile() || !file.size || file.nlink !== 1n) throw new DesktopExportError(changed);
  return digest([file.dev, file.ino, file.birthtimeNs, file.mtimeNs, file.ctimeNs, file.size].join(':'));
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
    syncFile(folder);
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

function scratchIdentity(folder: string): string {
  const info = fs.lstatSync(folder, {bigint: true});
  if (!info.isDirectory()) throw new DesktopExportError(changed);
  return digest([info.dev, info.ino, info.birthtimeNs].join(':'));
}

// Never recursively delete a directory found on disk. Only Cue's own generated leaves are disposable.
function cleanup(receipt: Receipt): void {
  const folder = scratch(receipt.video, receipt.status.id);
  if (!fs.existsSync(folder) || scratchIdentity(folder) !== receipt.scratchIdentity) return;
  for (const name of fs.readdirSync(folder)) {
    if (name !== 'video.mp4' && !inputName.test(name)) continue;
    const file = path.join(folder, name);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
}

function interruptedStatus(id: string): RenderStatus {
  return {id, stage: 'error', progress: 0, error: interrupted};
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
      cleanup(receipt);
      if (isRendering(receipt.status)) save({...receipt, status: interruptedStatus(id)});
    } catch {
      // A full or read-only disk must not prevent opening the library. Retry cleanup on next launch.
      console.warn('Could not finish export recovery for ' + id);
    }
  }
}

export function desktopExportJobs(video: string): DesktopExportJob[] {
  return receipts(video).map(({at, options, revision, status}) => {
    const running = active.get(status.id);
    if (running) return structuredClone(running);
    return {at, options, revision, status: isRendering(status) ? interruptedStatus(status.id) : status};
  });
}

export function exportReview(video: string, rules: SourceRule[]): (file: string) => boolean {
  if (!rules.length) return () => false;
  const byName = new Map<string, Receipt>();
  for (const record of receipts(video).reverse()) {
    if (record.status.stage === 'done') byName.set(record.status.out.normalize(), record);
  }
  return file => {
    const record = byName.get(file.normalize());
    try {
      return !record?.coverage?.clips.length || record.outputIdentity !== identity(video, file)
        || sourcePrivacyProblem(record.coverage, rules) !== null;
    } catch {
      return true;
    }
  };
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
  const clips = edit.clips.map(({id, src, in: start, out, speed, zoom, blur}) => ({
    id, src, in: start, out, speed, zoom, blur: blur?.map(({x, y, w, h, from, to}) => ({x, y, w, h, from, to})),
  }));
  return {version: 2, width, height, fps, clips, texts: []};
}

export class DesktopExport {
  readonly video: string;
  readonly options: DesktopExportOptions;
  readonly revision: string;
  readonly sources = new Map<string, string>();
  private readonly inputs = new Map<string, string>();
  private readonly copies = new Map<string, Snapshot>();
  private receipt!: Receipt;
  private completed?: string;

  constructor(video: string, options: DesktopExportOptions, revision: string) {
    this.video = video;
    this.options = options;
    this.revision = revision;
  }

  pin(rel: string): void {
    if (!this.inputs.has(rel)) this.inputs.set(rel, identity(this.video, rel));
  }

  check(): void {
    try {
      for (const [rel, stamp] of this.inputs) if (identity(this.video, rel) !== stamp) throw new DesktopExportError(changed);
      for (const {video, rel, stamp} of this.copies.values()) if (identity(video, rel) !== stamp) throw new DesktopExportError(changed);
    } catch (cause) {
      throw new DesktopExportError(changed, {cause});
    }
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
    this.receipt = {video: this.video, options: this.options, revision: this.revision, at, status, scratchIdentity: scratchIdentity(work)};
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
    return [directory, this.receipt.status.id, 'video.mp4'].join('/');
  }

  // Flush the potentially large MP4 outside the privacy lock and while cancellation is still available.
  async finishMovie(): Promise<void> {
    this.completed = identity(this.video, this.movie);
    const file = await open(this.outputLocation, 'r');
    try { await file.sync(); } finally { await file.close(); }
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
    const stamp = new Date(this.receipt.at).toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const stem = this.options.filename?.slice(0, -4) ?? this.video + '-' + stamp;
    this.check();
    if (identity(this.video, this.movie) !== this.completed) throw new DesktopExportError(changed);
    claimOutput();
    for (let i = 1; i <= 1000; i++) {
      const name = stem + (i === 1 ? '' : ' (' + i + ')') + '.mp4';
      try {
        fs.linkSync(temp, path.join(folder, name));
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw cause;
      }
      fs.unlinkSync(temp);
      const out = 'out/' + name;
      const outputIdentity = identity(this.video, out);
      try {
        syncFile(folder);
        save({...this.receipt, outputIdentity, coverage: coverage(edit),
          status: {id: this.receipt.status.id, stage: 'done', progress: 1, out}});
      } catch (error) {
        // Only roll back the file just linked. A replacement is no longer ours to remove.
        if (identity(this.video, out) === outputIdentity) fs.unlinkSync(projectPath(this.video, out));
        throw error;
      }
      return out;
    }
    throw new DesktopExportError('That filename is already taken. Choose another filename.');
  }
}
