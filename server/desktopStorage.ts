import {createHash} from 'node:crypto';
import {lstatSync, unlinkSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {Express, Request, Response} from 'express';
import {isRendering} from '../shared/types.ts';
import {desktopLibrary} from './desktopLibrary.ts';
import {copyPath, VIDEO_EXT} from './media.ts';
import {DESKTOP, REPO, STATE, STUDIO, mediaOwner, projectPath} from './paths.ts';
import {renderStatus} from './renderJobs.ts';
import {protectedSourceFor} from './sourcePrivacy.ts';
import {clearDesktopTimeline, desktopTimelineBytes} from './timelineMedia.ts';

type Preview = {owner: string; src: string; rel: string};
type StorageInfo = {location: string; previewBytes: number; version: string};
const records = path.join(STATE, 'preview-records');
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

function checkRecords(): void {
  for (const dir of [STATE, records]) {
    const entry = lstatSync(dir, {throwIfNoEntry: false});
    if (entry && !entry.isDirectory()) throw new Error('Preview storage unavailable.');
  }
}

// Accept either of media.ts's exact output names, even if a second take now claims the stem.
// A marker can never direct cleanup to a path outside those two preview folders.
function previewFile({owner, src, rel}: Preview): string | undefined {
  if (typeof src !== 'string' || !/^raw\/[^./\\][^/\\]*$/.test(src) || !VIDEO_EXT.test(src) || typeof rel !== 'string') return;
  const kind = rel.startsWith('thumbs/') ? 'thumb' : 'proxy';
  const stem = path.parse(src).name.normalize('NFD').toLowerCase().toUpperCase();
  const contested = new Map([[stem, new Set<string>()]]);
  if (rel !== copyPath(kind, src, new Map()) && rel !== copyPath(kind, src, contested)) return;
  try {
    return projectPath(owner, rel);
  } catch {
    return; // linked folder, symlink or hardlink
  }
}

// Replacing a generated file with a user's own image, even under the same name, breaks ownership.
function identity(preview: Preview) {
  const file = previewFile(preview);
  if (!file) return;
  const info = lstatSync(file, {bigint: true, throwIfNoEntry: false});
  if (!info?.isFile() || info.nlink !== 1n) return;
  const stamp = [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join(':');
  const marker = hash(JSON.stringify([preview.owner, preview.src, preview.rel, stamp])) + '.json';
  return {file, marker, bytes: Number(info.size)};
}

export async function recordDesktopPreview(id: string, src: string, absoluteFile: string): Promise<void> {
  if (!DESKTOP) return;
  const owner = mediaOwner(id);
  const preview = {owner, src, rel: path.relative(projectPath(owner), absoluteFile)};
  const generated = identity(preview);
  if (!generated || generated.file !== absoluteFile) return;
  checkRecords();
  await fs.mkdir(records, {recursive: true});
  checkRecords();
  const marker = path.join(records, generated.marker);
  try {
    await fs.writeFile(marker, JSON.stringify(preview), {flag: 'wx', mode: 0o600});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // A save can land between the poster rename and writing its marker.
  if (preview.rel.startsWith('thumbs/')) {
    const hidden = await protectedSourceFor(owner);
    if (hidden(src) || hidden(preview.rel)) removePreview(preview, generated.marker);
  }
}

function removePreview(preview: Preview, name: string): void {
  const current = identity(preview);
  if (!current || current.marker !== name) return;
  unlinkSync(current.file);
  checkRecords();
  const marker = path.join(records, name);
  const info = lstatSync(marker, {throwIfNoEntry: false});
  if (info?.isFile() && info.nlink === 1) unlinkSync(marker);
}

async function visitPreviews(owners: ReadonlySet<string>, visit: (preview: Preview, name: string, bytes: number) => void): Promise<void> {
  checkRecords();
  const names = await fs.readdir(records).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    checkRecords();
    const file = path.join(records, name);
    const info = lstatSync(file, {throwIfNoEntry: false});
    if (!info?.isFile() || info.nlink !== 1 || info.size > 4096) continue;
    let preview: Preview;
    try {
      preview = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (!owners.has(preview?.owner)) continue;
    const current = identity(preview);
    if (current?.marker === name) visit(preview, name, current.bytes);
  }
}

export async function invalidatePrivatePreviews(id: string): Promise<void> {
  if (!DESKTOP) return;
  const owner = mediaOwner(id);
  const names = await fs.readdir(projectPath(owner, 'raw')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const hidden = await protectedSourceFor(owner);
  const visible = new Set(names.map(name => 'raw/' + name).filter(src => !hidden(src)));
  await clearDesktopTimeline({owner, visible});
  await visitPreviews(new Set([owner]), (preview, name) => {
    if (preview.rel.startsWith('thumbs/') && (hidden(preview.src) || hidden(preview.rel))) removePreview(preview, name);
  });
}

async function version(): Promise<string> {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(STUDIO, 'package.json'), 'utf8'));
    if (typeof manifest.version === 'string' && manifest.version.trim()) return manifest.version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return 'Development';
}

class ExportInProgress extends Error {}

async function storage(clear: boolean): Promise<StorageInfo> {
  const {projects, videos} = await desktopLibrary();
  const owners = new Set(projects.map(p => p.id));
  if (clear) {
    const checkIdle = (): void => {
      if (videos.some(video => isRendering(renderStatus(video.id)))) throw new ExportInProgress();
    };
    checkIdle();
    await clearDesktopTimeline();
    await visitPreviews(owners, (preview, name) => {
      checkIdle();
      removePreview(preview, name);
    });
  }
  let previewBytes = await desktopTimelineBytes();
  await visitPreviews(owners, (_preview, _name, bytes) => { previewBytes += bytes; });
  return {location: REPO, previewBytes, version: await version()};
}

export function registerDesktopStorage(app: Express): void {
  if (!DESKTOP) return;
  async function respond(req: Request, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await storage(req.method === 'DELETE'));
    } catch (error) {
      if (error instanceof ExportInProgress) {
        res.status(409).json({error: 'Wait for the export to finish before clearing previews.'});
        return;
      }
      res.status(500).json({error: 'Couldn’t access preview storage. Check permissions and try again.'});
    }
  }
  app.get('/api/desktop/storage', respond);
  app.delete('/api/desktop/storage/previews', respond);
}
