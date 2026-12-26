import {createHash, randomUUID} from 'node:crypto';
import {constants, createWriteStream, type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {Express, Request, Response} from 'express';
import type {DesktopDamage, DesktopLibrary, DesktopMedia, DesktopProject, DesktopVideo} from '../shared/desktopLibrary.ts';
import {STYLE_NAMES, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {pinDesktopStyle, validateDesktopStyle} from '../shared/desktopStyle.ts';
import type {ImportedProject} from '../shared/desktopMigration.ts';
import {initializeSourcePrivacy, onProtectionChange, registerSourceAlias} from './sourcePrivacy.ts';
import {matteOf} from './mattes.ts';
import {VIDEO_EXT, asSource, copyPath, importMedia, isCurrent, listMedia, readClaims, readProbes, renderSource} from './media.ts';
import {DESKTOP, VIDEOS, UnknownLibraryMember, desktopPath, isDesktopId, isLibraryName, mediaOwner, projectPath, setDesktopMediaOwners} from './paths.ts';

const MANIFEST = '.studio/library.json';
const MEMBERSHIP = '.studio/membership.json';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Recording = {id: string; src: string; stamp: string; importedAt: number; size: number; sha256?: string};
type Manifest = {version: 1; project: DesktopProject; videos: DesktopVideo[]; media: Recording[]};
type Stored = {manifest: Manifest; text: string | null};
type Options = {filterMedia?: (projectId: string, media: DesktopMedia[]) => Promise<DesktopMedia[]>};
type ImportOptions = {
  scope?: 'project' | 'video';
  onAlias?: (projectId: string, oldSrc: string, newSrc: string, options: {identical: true}) => Promise<void>;
};
const projects = new Map<string, Stored>();

// Kept apart from the manifests, so that saving one never records damage or drops a damaged video.
const lockedProjects = new Map<string, DesktopDamage>();
const damagedVideos = new Map<string, DesktopDamage>();
let unavailable: NonNullable<DesktopLibrary['unavailable']> = [];

class LibraryError extends Error {}

export class DesktopDamageError extends LibraryError {
  readonly status = 423;
}

function requireValid(condition: unknown, message = 'Invalid library data.'): asserts condition {
  if (!condition) throw new LibraryError(message);
}

function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  requireValid(value && typeof value === 'object' && !Array.isArray(value));
  const names = Object.keys(value);
  requireValid(names.length && names.every(name => allowed.includes(name)), 'Unexpected project or video fields.');
}

function title(value: unknown): string {
  requireValid(typeof value === 'string' && value.length <= 255 && !/\p{Cc}/u.test(value) && /[\p{L}\p{N}\p{P}\p{S}]/u.test(value),
    'Choose a title with up to 255 characters.');
  return value.trim();
}

function styleId(value: unknown): string | null {
  requireValid(value === null || (typeof value === 'string' && /^[\w-][\w.:_-]{0,127}$/.test(value)), 'Invalid style ID.');
  return value;
}

function brief(value: unknown): string {
  requireValid(typeof value === 'string' && value.length <= 32000 && !value.includes('\0'), 'Invalid video brief.');
  return value;
}

function selection(media: Recording[], ids: unknown): string[] {
  const known = new Set(media.map(row => row.id));
  requireValid(Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(id => known.has(id)),
    'Choose each recording once, from the selected project.');
  return [...ids];
}

const generated = (id: unknown, prefix: string): id is string =>
  typeof id === 'string' && id.startsWith(prefix + '-') && UUID.test(id.slice(prefix.length + 1));
const timestamp = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) > 0;
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

function parseManifest(text: string, id: string): Manifest {
  const data: unknown = JSON.parse(text);
  fields(data, ['version', 'project', 'videos', 'media', 'checksum']);
  const {checksum, ...manifest} = data;
  requireValid(checksum === digest(JSON.stringify(manifest)));
  const {version, project, videos, media} = manifest;
  requireValid(version === 1 && Array.isArray(videos) && Array.isArray(media));
  fields(project, ['id', 'title', 'createdAt', 'defaultStyleId']);
  requireValid(project.id === id && timestamp(project.createdAt) && (!isDesktopId(id) || generated(id, 'p')));
  title(project.title);
  if ('defaultStyleId' in project) styleId(project.defaultStyleId);
  const sources = new Set<string>();
  const mediaIds = new Set<string>();
  for (const row of media) {
    fields(row, ['id', 'src', 'stamp', 'importedAt', 'size', 'sha256']);
    requireValid(sourcePath(row.src) && typeof row.stamp === 'string' && /^[a-f0-9]{64}$/.test(row.stamp));
    requireValid((generated(row.id, 'm') || (!isDesktopId(id) && row.id === legacyMediaId(id, row.src))) && !mediaIds.has(row.id));
    requireValid(timestamp(row.importedAt) && Number.isSafeInteger(row.size) && Number(row.size) > 0);
    if (generated(row.id, 'm') || 'sha256' in row) requireValid(typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256));
    const source = row.src.normalize('NFD').toLowerCase().toUpperCase();
    requireValid(!sources.has(source));
    sources.add(source);
    mediaIds.add(row.id);
  }
  const videoIds = new Set<string>();
  for (const row of videos) {
    fields(row, ['id', 'projectId', 'title', 'mediaIds', 'createdAt', 'brief', 'styleId']);
    requireValid((generated(row.id, 'v') || (!isDesktopId(id) && row.id === id)) && !videoIds.has(row.id));
    requireValid(row.projectId === id && timestamp(row.createdAt));
    title(row.title);
    selection(media, row.mediaIds);
    if ('brief' in row) brief(row.brief);
    if ('styleId' in row) styleId(row.styleId);
    videoIds.add(row.id);
  }
  requireValid(isDesktopId(id) || videoIds.has(id));
  return manifest as Manifest;
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function sourcePath(src: unknown): src is `raw/${string}` {
  return typeof src === 'string' && /^raw\/[^./\\\x00-\x1f][^/\\\x00-\x1f]*$/.test(src) && VIDEO_EXT.test(src);
}

// Legacy folders get reproducible IDs without writing a migration on first open.
const legacyMediaId = (id: string, src: string): string => 'm-' + digest(id + '\0' + src);

type Identity = Pick<Recording, 'stamp' | 'importedAt' | 'size'>;
const stampOf = (info: BigIntStats): string =>
  digest([info.dev, info.ino, info.birthtimeNs, info.mtimeNs, info.ctimeNs, info.size].join(':'));

async function sourceIdentity(owner: string, src: string): Promise<Identity | null> {
  const info = await fs.stat(desktopPath(owner, src), {bigint: true, throwIfNoEntry: false});
  if (!info?.isFile() || !info.size) return null;
  return {stamp: stampOf(info), importedAt: Math.max(1, Number(info.birthtimeMs || info.mtimeMs)), size: Number(info.size)};
}

// The opened file must be the one inspected, even if its path was swapped for a link meanwhile.
async function hashSource(owner: string, src: string, stamp: string): Promise<string> {
  const file = await fs.open(desktopPath(owner, src), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const requireUnchanged = async (): Promise<void> => {
    const info = await file.stat({bigint: true});
    requireValid(info.isFile() && info.nlink === 1n && stampOf(info) === stamp, 'A recording changed while it was being checked.');
  };
  try {
    await requireUnchanged();
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({autoClose: false})) hash.update(chunk);
    await requireUnchanged();
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}

// One read per state of a file, shared by simultaneous range requests. A mismatch is remembered too.
const digests = new Map<string, {stamp: string; sha: Promise<string>}>();
function sourceDigest(owner: string, src: string, stamp: string): Promise<string> {
  const key = owner + '\0' + src;
  const known = digests.get(key);
  if (known?.stamp === stamp) return known.sha;
  const sha = hashSource(owner, src, stamp);
  digests.set(key, {stamp, sha});
  sha.catch(() => { if (digests.get(key)?.sha === sha) digests.delete(key); });
  return sha;
}

// A chmod, Finder tag or restored backup changes the stamp but not the footage. Only the digest
// taken at import can prove that. Never writes, so it is safe inside and outside the library writer.
async function recordedIdentity(owner: string, row: Recording): Promise<Identity | null> {
  const identity = await sourceIdentity(owner, row.src);
  if (!identity || identity.stamp === row.stamp) return identity;
  if (!row.sha256 || identity.size !== row.size) return null;
  // A file that can't be read proves nothing. The next request tries again.
  const sha = await sourceDigest(owner, row.src, identity.stamp).catch(() => null);
  if (sha !== row.sha256) return null;
  return (await sourceIdentity(owner, row.src))?.stamp === identity.stamp ? identity : null;
}

async function standalone(id: string): Promise<Stored | null> {
  const edit = await fs.stat(desktopPath(id, 'edit.json'), {throwIfNoEntry: false});
  const raw = await fs.stat(desktopPath(id, 'raw'), {throwIfNoEntry: false});
  if (!edit?.isFile() && !raw?.isDirectory()) return null;
  const createdAt = Math.max(1, Math.trunc((await fs.stat(desktopPath(id))).birthtimeMs));
  const project = {id, title: id, createdAt};
  const media: Recording[] = [];
  if (raw?.isDirectory()) {
    const files = await fs.readdir(desktopPath(id, 'raw'));
    for (const file of files.sort()) {
      const src = 'raw/' + file;
      if (!sourcePath(src)) continue;
      const identity = await sourceIdentity(id, src);
      if (identity) media.push({id: legacyMediaId(id, src), src, ...identity});
    }
  }
  const video = {...project, projectId: id, mediaIds: media.map(row => row.id)};
  return {manifest: {version: 1, project, videos: [video], media}, text: null};
}

async function scanRecordings({project: {id: projectId}, media: recordings}: Manifest): Promise<{media: DesktopMedia[]; restamped: boolean}> {
  const scanned = new Map((await listMedia(projectId)).map(item => [item.src, item]));
  const media: DesktopMedia[] = [];
  let restamped = false;
  // In turn: after a restored backup every recording has to be read whole.
  for (const row of recordings) {
    const {id, src, importedAt} = row;
    const item = scanned.get(src);
    const identity = item && await recordedIdentity(projectId, row);
    if (!identity) {
      media.push({id, projectId, src, importedAt, missing: true, width: 0, height: 0, duration: 0, rotation: 0, hdr: false, proxy: null, thumb: null});
      continue;
    }
    restamped ||= identity.stamp !== row.stamp;
    // Only known scanner fields can leave the server, including when probe.json was edited.
    const {duration, width, height, rotation, hdr, proxy, thumb, revision, matte} = item;
    media.push({id, projectId, src, importedAt, duration, width, height, rotation, hdr, proxy, thumb, revision, ...(matte ? {matte} : {})});
  }
  return {media, restamped};
}

// Saves the next launch from reading proven files again. Checks each file anew, as the library or
// the footage can have changed before this writer's turn.
function refreshStamps(projectId: string): Promise<void> {
  return serialized(async () => {
    const {manifest} = storedProject(projectId);
    let changed = false;
    const media: Recording[] = [];
    for (const row of manifest.media) {
      const identity = await recordedIdentity(projectId, row);
      const current = !identity || identity.stamp === row.stamp;
      media.push(current ? row : {...row, stamp: identity.stamp});
      changed ||= !current;
    }
    if (changed) await publish({...manifest, media});
  });
}

export async function desktopMedia(projectId: string): Promise<DesktopMedia[]> {
  const {media, restamped} = await scanRecordings(storedProject(projectId).manifest);
  // Never awaited: a caller may already hold the writer. If it fails, the recordings stay
  // available and the next listing tries again.
  if (restamped) void refreshStamps(projectId).catch(() => {});
  return media;
}

export async function mediaById(projectId: string, mediaId: string): Promise<DesktopMedia> {
  requireValid(storedProject(projectId).manifest.media.some(row => row.id === mediaId), 'Unknown recording.');
  const media = (await desktopMedia(projectId)).find(row => row.id === mediaId);
  requireValid(media, 'Unknown recording.');
  return media;
}

// The import stream supplies the digest for desktop recordings. Legacy projects
// have no such record. Read those files only when their size has a possible match.
async function recordingDigest(owner: string, row: Recording): Promise<string | null> {
  if (row.sha256) return row.sha256;
  if ((await sourceIdentity(owner, row.src))?.stamp !== row.stamp) return null;
  return sourceDigest(owner, row.src, row.stamp);
}

type AliasGroup = {projectId: string; sources: string[]};
export async function desktopSourceAliases(projectId?: string): Promise<AliasGroup[]> {
  const duplicates: AliasGroup[] = [];
  for (const {manifest: {project, media}} of projects.values()) {
    if (projectId !== undefined && project.id !== projectId) continue;
    const counts = new Map<number, number>();
    for (const row of media) counts.set(row.size, (counts.get(row.size) ?? 0) + 1);
    const byHash = new Map<string, string[]>();
    for (const row of media) {
      if (counts.get(row.size) === 1) continue;
      const sha = await recordingDigest(project.id, row);
      if (!sha) continue;
      const sources = byHash.get(sha) ?? [];
      sources.push(row.src);
      byHash.set(sha, sources);
    }
    for (const sources of byHash.values()) {
      if (sources.length > 1) duplicates.push({projectId: project.id, sources});
    }
  }
  return duplicates;
}

async function availableSelection(manifest: Manifest, input: unknown): Promise<string[]> {
  const ids = selection(manifest.media, input);
  if (!ids.length) return [];
  const chosen = manifest.media.filter(row => ids.includes(row.id));
  const ready = new Set((await scanRecordings({...manifest, media: chosen})).media.filter(m => !m.missing).map(m => m.id));
  requireValid(ids.every(id => ready.has(id)), 'A selected recording is unavailable. Relink it or remove it from the selection.');
  return ids;
}

// A detached recording stays available for shots still in the current saved cut.
async function selectedRecordings(manifest: Manifest, video: DesktopVideo, edit?: EditDoc): Promise<Recording[]> {
  const selected = new Set(video.mediaIds);
  if (!edit && selected.size !== manifest.media.length) {
    const text = await readOptional(projectPath(video.id, 'edit.json'));
    if (text !== null) edit = normalizeEdit(JSON.parse(text)).edit;
  }
  const bySrc = new Map(manifest.media.map(row => [row.src, row.id]));
  for (const clip of edit?.clips ?? []) {
    const id = bySrc.get(clip.src);
    if (id) selected.add(id);
  }
  const byId = new Map(manifest.media.map(row => [row.id, row]));
  return [...selected].map(id => byId.get(id)!);
}

export async function videoMedia(videoId: string, onUnreadable?: (src: string) => void, edit?: EditDoc): Promise<MediaInfo[]> {
  if (!DESKTOP) return listMedia(videoId, onUnreadable);
  const video = storedVideo(videoId);
  const {manifest} = storedProject(video.projectId);
  const selected = await selectedRecordings(manifest, video, edit);
  if (!selected.length) return [];
  const media = new Map((await scanRecordings({...manifest, media: selected})).media.map(row => [row.id, row]));
  const result: MediaInfo[] = [];
  for (const {id, src} of selected) {
    const row = media.get(id);
    if (!row || row.missing) onUnreadable?.(src);
    else result.push(row);
  }
  return result;
}

// Knowing that the project has a recording gives no access to it. Its file may be missing.
export function isProjectRecording(id: string, src: string): boolean {
  return storedProject(storedVideo(id).projectId).manifest.media.some(row => row.src === src);
}

// Range requests use the recorded file identity and the same copy freshness rules
// as the scanner. Never probe or decode footage on this path, or write the library.
export async function requireDesktopSource(id: string, src: string, {library = false} = {}): Promise<void> {
  const owner = mediaOwner(id);
  const {manifest} = storedProject(owner);
  if (library) requireValid(id === owner, 'Choose a project for Library access.');
  if (id !== owner) requireDesktopVideo(id); // closed for recovery
  const video = library ? undefined : manifest.videos.find(item => item.id === id);
  const denied = 'This recording is unavailable for this video.';
  requireValid(video || id === owner, denied);
  if (sourcePath(src)) {
    const row = manifest.media.find(item => item.src === src);
    requireValid(row && await recordedIdentity(owner, row), denied);
    if (video && !video.mediaIds.includes(row.id)) {
      requireValid((await selectedRecordings(manifest, video)).includes(row), denied);
    }
    return;
  }
  requireValid(typeof src === 'string' && /^(proxies|thumbs|mezz|mattes)\//.test(src), denied);
  const abs = projectPath(id, src);
  const file = await fs.stat(abs, {throwIfNoEntry: false});
  requireValid(file?.isFile() && file.size, denied);
  const candidates = video ? await selectedRecordings(manifest, video) : manifest.media;
  const probes = await readProbes(owner);
  const claims = await readClaims(owner, probes);
  const kind = src.startsWith('proxies/') ? 'proxy' : src.startsWith('thumbs/') ? 'thumb' : null;
  for (const row of candidates) {
    if (kind && copyPath(kind, row.src, claims) !== src) continue;
    if (!await recordedIdentity(owner, row)) continue;
    const source = await asSource(owner, row.src, await fs.stat(projectPath(owner, row.src)), probes);
    if (kind) {
      if (await isCurrent(abs, file, source)) return;
      continue;
    }
    const render = await renderSource(owner, row.src, source, claims);
    if (src === render || (src.startsWith('mattes/') && src === await matteOf(owner, row.src, render))) return;
  }
  throw new LibraryError(denied);
}

// A browser-era cut can be the only surviving record of a missing original.
// Reserve those stems too, so restoring an earlier cut never borrows a new upload.
async function legacySources(owner: string): Promise<string[]> {
  const names = new Set<string>();
  async function read(rel: string): Promise<void> {
    const text = await readOptional(desktopPath(owner, rel));
    if (text === null) return;
    const saved = JSON.parse(text);
    const edit = rel.startsWith('.studio/kept/') ? saved?.edit : saved;
    requireValid(Array.isArray(edit?.clips), 'A saved cut needs repair before importing more footage.');
    for (const clip of edit.clips) if (sourcePath(clip?.src)) names.add(clip.src);
  }
  await read('edit.json');
  for (const [folder, pattern] of [['.studio/history', /^edit-\d{13}\.json$/], ['.studio/kept', /^cut-\d{13}\.json$/]] as const) {
    const files = await fs.readdir(desktopPath(owner, folder)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) if (pattern.test(file)) await read(folder + '/' + file);
  }
  return [...names];
}

// Serialize filename reservations per project. Other projects and metadata changes
// remain responsive throughout a long upload.
const imports = new Map<string, Promise<unknown>>();
async function uploadFor<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const previous = imports.get(owner) ?? Promise.resolve();
  const next = previous.then(work, work);
  imports.set(owner, next);
  try {return await next;} finally {if (imports.get(owner) === next) imports.delete(owner);}
}

function hashedUpload(stream: Readable): {bytes: Readable; checksum: () => string} {
  const hash = createHash('sha256');
  async function* chunks(): AsyncGenerator<Buffer> {
    for await (const chunk of stream) {
      hash.update(chunk);
      yield chunk;
    }
  }
  return {bytes: Readable.from(chunks()), checksum: () => hash.digest('hex')};
}

// Roll back only the file just written, never an intervening replacement.
async function commitRecording(group: Manifest, row: Recording, videos: DesktopVideo[], options: ImportOptions = {}): Promise<void> {
  const owner = group.project.id;
  try {
    if (options.onAlias && row.sha256) {
      for (const previous of group.media) {
        if (previous.size !== row.size || await recordingDigest(owner, previous) !== row.sha256) continue;
        await options.onAlias(owner, previous.src, row.src, {identical: true});
        break;
      }
    }
    requireValid((await sourceIdentity(owner, row.src))?.stamp === row.stamp, 'The recording changed during import.');
    const media = group.media.some(m => m.id === row.id)
      ? group.media.map(m => m.id === row.id ? row : m)
      : [...group.media, row];
    await publish({...group, videos, media});
  } catch (error) {
    if ((await sourceIdentity(owner, row.src).catch(() => null))?.stamp === row.stamp) {
      await fs.unlink(desktopPath(owner, row.src)).catch(() => {});
    }
    throw error;
  }
}

export async function importDesktopMedia(
  id: string, filename: string, stream: Readable, options: ImportOptions = {},
): Promise<{src: string; mediaId: string}> {
  requireDesktopMember(id);
  const owner = mediaOwner(id);
  if (options.scope === 'project') requireValid(id === owner, 'Choose a project for this import.');
  return uploadFor(owner, async () => {
    const reserved = storedProject(owner).manifest.media.map(item => item.src);
    if (!isDesktopId(owner)) reserved.push(...await legacySources(owner));
    const upload = hashedUpload(stream);
    const src = await importMedia(id, filename, upload.bytes, reserved);
    const identity = await sourceIdentity(owner, src);
    requireValid(identity, 'The recording disappeared during import. Try again.');
    return serialized(async () => {
      const {manifest} = storedProject(owner);
      requireValid(mediaOwner(id) === owner, 'The video changed during import.');
      const mediaId = 'm-' + randomUUID();
      const videos = options.scope === 'project' ? manifest.videos :
        manifest.videos.map(video => video.id === id ? {...video, mediaIds: [...video.mediaIds, mediaId]} : video);
      await commitRecording(manifest, {src, id: mediaId, ...identity, sha256: upload.checksum()}, videos, options);
      return {src, mediaId};
    });
  });
}

export async function relinkDesktopMedia(projectId: string, mediaId: string, stream: Readable): Promise<DesktopMedia> {
  return uploadFor(projectId, async () => {
    const row = storedProject(projectId).manifest.media.find(item => item.id === mediaId);
    requireValid(row?.sha256, 'The original recording cannot be verified.');
    const target = desktopPath(projectId, row.src);
    const mismatch = 'This file does not match the original recording.';
    if (await fs.stat(target, {throwIfNoEntry: false})) {
      requireValid(await recordedIdentity(projectId, row), 'A different file already exists at the original path.');
      // The original is back in place. Check the chosen file as well, but write no footage.
      const upload = hashedUpload(stream);
      for await (const _ of upload.bytes);
      requireValid(upload.checksum() === row.sha256, mismatch);
      const media = await mediaById(projectId, mediaId);
      requireValid(!media.missing, 'The recording changed. Try again.');
      return media;
    }
    await fs.mkdir(path.dirname(target), {recursive: true});
    const temporary = desktopPath(projectId, 'raw/.relink-' + randomUUID());
    try {
      const upload = hashedUpload(stream);
      await pipeline(upload.bytes, createWriteStream(temporary, {flags: 'wx', flush: true}));
      requireValid(upload.checksum() === row.sha256, mismatch);
      await serialized(async () => {
        const {manifest} = storedProject(projectId);
        requireValid(manifest.media.includes(row), 'The recording changed. Try again.');
        // A link publishes exclusively even if a file appeared during the upload.
        await fs.link(temporary, desktopPath(projectId, row.src));
        await fs.unlink(temporary);
        const identity = await sourceIdentity(projectId, row.src);
        requireValid(identity, 'The relinked recording disappeared. Try again.');
        await commitRecording(manifest, {...row, stamp: identity.stamp}, manifest.videos);
      });
    } finally {
      await fs.rm(temporary, {force: true}).catch(() => {});
    }
    return mediaById(projectId, mediaId);
  });
}

function registerOwners(importing?: string): void {
  const owners = new Map<string, string>();
  if (importing) owners.set(importing, importing);
  for (const {manifest: {project, videos}} of projects.values()) {
    owners.set(project.id, project.id);
    for (const video of videos) owners.set(video.id, project.id);
  }
  setDesktopMediaOwners(owners);
}

// One writer publishes a whole manifest. Work with a private copy until the rename
// succeeds, so a failed write cannot leak an unregistered video into another request.
let pending: Promise<unknown> = Promise.resolve();
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work);
  pending = result.catch(() => {});
  return result;
}

async function verifyMember(projectId: string, id: string): Promise<void> {
  const marker: unknown = JSON.parse(await fs.readFile(desktopPath(id, MEMBERSHIP), 'utf8'));
  fields(marker, ['id', 'projectId']);
  requireValid(marker.id === id && marker.projectId === projectId, 'This video belongs to a different project.');
  const edit = await fs.stat(desktopPath(id, 'edit.json'), {throwIfNoEntry: false});
  requireValid(!edit || edit.isFile());
}

// A backup can be put back under the wrong folder name while the project is locked.
export function verifyDesktopMembership(projectId: string): Promise<void> {
  return serialized(async () => {
    const group = projects.get(projectId);
    requireValid(group && group.manifest.project.id === projectId, 'Unknown project.');
    requireValid(await readOptional(desktopPath(projectId, MEMBERSHIP)) === null);
    for (const {id} of group.manifest.videos) {
      if (id !== projectId) await verifyMember(projectId, id);
    }
    const text = await readOptional(desktopPath(projectId, MANIFEST));
    requireValid(text === group.text, 'This project changed on disk. Reopen Cue and check again.');
  });
}

// Recovery can check a checkpoint's recording names without opening the locked files.
export function desktopVideoSources(videoId: string): string[] {
  for (const {manifest} of projects.values()) {
    const video = manifest.videos.find(row => row.id === videoId);
    if (!video) continue;
    const selected = new Set(video.mediaIds);
    return manifest.media.filter(row => selected.has(row.id)).map(row => row.src);
  }
  return [];
}

export function initializeDesktopLibrary(): Promise<void> {
  return serialized(async () => {
    requireValid(DESKTOP, 'Desktop library is unavailable.');
    await fs.mkdir(VIDEOS, {recursive: true});
    const folders = (await fs.readdir(VIDEOS, {withFileTypes: true})).filter(entry => entry.isDirectory() && isLibraryName(entry.name));
    const ids = new Set(folders.map(folder => folder.name));
    const next = new Map<string, Stored>();
    const refused: typeof unavailable = [];
    for (const id of ids) {
      if (isDesktopId(id) && !generated(id, 'p')) continue;
      try {
        if (await readOptional(desktopPath(id, '.importing')) !== null) continue;
        const text = await readOptional(desktopPath(id, MANIFEST));
        if (text === null) {
          if (isDesktopId(id) || await readOptional(desktopPath(id, MEMBERSHIP)) !== null) continue;
          const legacy = await standalone(id);
          if (legacy) next.set(id, legacy);
          continue;
        }
        const manifest = parseManifest(text, id);
        for (const video of manifest.videos) {
          if (video.id === id) continue;
          if (!ids.has(video.id)) {
            // A deleted folder has no ownership left to check. A link or file in its place is refused.
            requireValid(!await fs.stat(desktopPath(video.id), {throwIfNoEntry: false}));
            continue;
          }
          await verifyMember(id, video.id);
        }
        next.set(id, {manifest, text});
      } catch {
        // Never reinterpret a damaged group or an orphaned video as standalone footage.
        console.warn('Could not safely open library project ' + id + '. Its files were left intact.');
        refused.push({id, damage: {message: 'Cue can’t verify which videos belong to this project. Its files were left intact.'}});
      }
    }
    projects.clear();
    for (const [id, stored] of next) projects.set(id, stored);
    unavailable = refused;
    registerOwners();
  });
}

function storedProject(id: unknown): Stored {
  const project = typeof id === 'string' && projects.get(id);
  requireValid(project, 'Unknown project.');
  const damage = lockedProjects.get(project.manifest.project.id);
  if (damage) throw new DesktopDamageError(damage.message);
  return project;
}

const lockListeners = new Set<(owner: string) => void>();

// Losing access to a project's saved cuts is as consequential for an in-flight
// download as discovering a new privacy mask in one of them.
export function onDesktopRestriction(listener: (owner: string) => void): () => void {
  const stop = onProtectionChange(listener);
  lockListeners.add(listener);
  return () => {
    stop();
    lockListeners.delete(listener);
  };
}

// Set only by desktopRecovery.ts, once it has checked the project's saved cuts. Replaces what it found before.
export function setDesktopDamage(projectId: string, videos: ReadonlyMap<string, DesktopDamage>, project?: DesktopDamage): void {
  for (const {id} of projects.get(projectId)?.manifest.videos ?? []) damagedVideos.delete(id);
  for (const [id, damage] of videos) damagedVideos.set(id, damage);
  if (project) lockedProjects.set(projectId, project);
  else lockedProjects.delete(projectId);
  if (project || videos.size) for (const notify of lockListeners) notify(projectId);
}

function storedVideo(id: string): DesktopVideo {
  const video = storedProject(mediaOwner(id)).manifest.videos.find(item => item.id === id);
  requireValid(video, 'Unknown video.');
  const damage = damagedVideos.get(id);
  if (damage) throw new DesktopDamageError(damage.message);
  return video;
}

export function requireDesktopVideo(id: string): void {
  storedVideo(id);
}

export function requireDesktopMember(id: string): void {
  if (projects.has(id)) storedProject(id);
  else requireDesktopVideo(id);
}

export async function desktopLibrary(): Promise<DesktopLibrary> {
  const manifests = [...projects.values()].map(stored => stored.manifest);
  const byDate = (a: DesktopProject, b: DesktopProject): number => b.createdAt - a.createdAt || a.id.localeCompare(b.id);
  function marked<T extends {id: string}>(row: T, found: ReadonlyMap<string, DesktopDamage>): T & {damage?: DesktopDamage} {
    const damage = found.get(row.id);
    return damage ? {...row, damage} : row;
  }
  return structuredClone({
    projects: manifests.map(group => marked(group.project, lockedProjects)).sort(byDate),
    videos: manifests.flatMap(group => group.videos.map(video => marked(video, damagedVideos))).sort(byDate),
    ...(unavailable.length ? {unavailable} : {}),
  });
}

async function publish(manifest: Manifest, options: {importing?: boolean} = {}): Promise<void> {
  const {id} = manifest.project;
  const file = desktopPath(id, MANIFEST);
  const temporary = file + '.' + randomUUID();
  const text = JSON.stringify({...manifest, checksum: digest(JSON.stringify(manifest))});
  parseManifest(text, id);
  try {
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(temporary, text, {flag: 'wx', flush: true});
    requireValid(await readOptional(file) === (projects.get(id)?.text ?? null),
      'The project changed on disk. Reopen Cue before saving.');
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, {force: true}).catch(() => {});
  }
  if (options.importing) await fs.unlink(desktopPath(id, '.importing'));
  projects.set(id, {manifest, text});
  registerOwners();
}

async function newFolder<T>(id: string, write: (folder: string) => Promise<T>): Promise<T> {
  const folder = desktopPath(id);
  await fs.mkdir(folder);
  try {
    return await write(folder);
  } catch (error) {
    await fs.rm(folder, {recursive: true, force: true}).catch(() => {});
    throw error;
  }
}

// Delayed filesystem events from an import must not prune a full history.
const importedEdits = new Map<string, string>();
export function isImportedEdit(id: string, text: string): boolean {
  const baseline = importedEdits.get(id);
  if (baseline === undefined) return false;
  if (baseline === digest(text)) return true;
  importedEdits.delete(id);
  return false;
}

export async function registerImportedProject({stage, id, title: label, hashes, verifyStage}: ImportedProject): Promise<void> {
  requireValid(DESKTOP && generated(id, 'import') && path.dirname(stage) === VIDEOS && /^\.import-[a-zA-Z0-9]+$/.test(path.basename(stage)));
  requireValid((await fs.lstat(stage)).isDirectory());
  const name = title(label);
  return serialized(() => newFolder(id, async folder => {
    // Reserve the destination, and skip any interrupted copy on the next launch.
    await fs.writeFile(path.join(folder, '.importing'), '', {flag:'wx', flush:true});
    await verifyStage();
    for (const entry of await fs.readdir(stage, {withFileTypes: true})) {
      requireValid((entry.isFile() || entry.isDirectory()) && entry.name !== '.importing');
      await fs.rename(path.join(stage, entry.name), desktopPath(id, entry.name));
    }
    await fs.rmdir(stage);
    const saved = await fs.readFile(desktopPath(id, 'edit.json'), 'utf8');
    const imported = await standalone(id);
    requireValid(imported && imported.manifest.media.length === hashes.size);
    const {manifest} = imported;
    manifest.project.title = manifest.videos[0].title = name;
    const identical = new Map<string, string>();
    // Only the private writer can address this new owner until publish() succeeds.
    registerOwners(id);
    try {
      for (const row of manifest.media) {
        const sha = hashes.get(row.src);
        requireValid(sha && /^[a-f0-9]{64}$/.test(sha));
        row.sha256 = sha;
        const other = identical.get(sha);
        if (other) await registerSourceAlias(id, other, row.src, {identical: true});
        else identical.set(sha, row.src);
      }
      await initializeSourcePrivacy([id]);
      await publish(manifest, {importing: true});
      importedEdits.set(id, digest(saved));
    } finally {
      registerOwners();
    }
  }));
}

async function createProject(input: unknown): Promise<DesktopProject> {
  fields(input, ['title']);
  const project = {id: 'p-' + randomUUID(), title: title(input.title), createdAt: Date.now()};
  return newFolder(project.id, async folder => {
    await fs.mkdir(path.join(folder, 'raw'));
    await publish({version: 1, project, videos: [], media: []});
    return project;
  });
}

async function createVideo(input: unknown): Promise<DesktopVideo> {
  fields(input, ['projectId', 'title', 'mediaIds', 'brief', 'styleId', 'style', 'format', 'preset']);
  const {manifest} = storedProject(input.projectId);
  requireValid(input.format === undefined || input.format === 'portrait', 'Choose portrait format.');
  const video: DesktopVideo = {
    projectId: manifest.project.id, id: 'v-' + randomUUID(), title: title(input.title), createdAt: Date.now(),
    mediaIds: await availableSelection(manifest, input.mediaIds),
  };
  if ('brief' in input) video.brief = brief(input.brief);
  const chosen = 'styleId' in input ? styleId(input.styleId) : (input.style ?? manifest.project.defaultStyleId);
  if (chosen !== undefined) video.styleId = styleId(chosen);
  const style = STYLE_NAMES.find(name => name === (input.style ?? chosen));
  requireValid(input.style === undefined || input.style === style, 'Unknown text style.');
  let edit: EditDoc = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: [], style};
  if ('preset' in input) {
    try {
      validateDesktopStyle(input.preset);
    } catch (error) {
      throw new LibraryError('Check the selected style before creating this video.', {cause: error});
    }
    requireValid(input.preset.id === chosen && input.preset.style === style, 'The selected style changed.');
    edit = pinDesktopStyle(edit, input.preset);
  }
  return newFolder(video.id, async folder => {
    await fs.mkdir(path.join(folder, '.studio'));
    await fs.writeFile(desktopPath(video.id, MEMBERSHIP), JSON.stringify({id: video.id, projectId: video.projectId}), {flag: 'wx', flush: true});
    await fs.writeFile(desktopPath(video.id, 'edit.json'), JSON.stringify(edit, null, 2) + '\n', {flag: 'wx', flush: true});
    await publish({...manifest, videos: [...manifest.videos, video]});
    return video;
  });
}

async function changeProject(id: string, patch: unknown): Promise<DesktopProject> {
  fields(patch, ['title', 'defaultStyleId']);
  const {manifest} = storedProject(id);
  const project = {...manifest.project};
  if ('title' in patch) project.title = title(patch.title);
  if ('defaultStyleId' in patch) project.defaultStyleId = styleId(patch.defaultStyleId);
  await publish({...manifest, project});
  return project;
}

async function changeVideo(id: string, patch: unknown): Promise<DesktopVideo> {
  fields(patch, ['title', 'mediaIds']);
  const video = {...storedVideo(id)};
  const {manifest} = storedProject(video.projectId);
  if ('title' in patch) video.title = title(patch.title);
  if ('mediaIds' in patch) video.mediaIds = await availableSelection(manifest, patch.mediaIds);
  await publish({...manifest, videos: manifest.videos.map(item => item.id === id ? video : item)});
  return video;
}

function route(action: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await action(req));
    } catch (error) {
      if (error instanceof DesktopDamageError) res.status(error.status).json({error: error.message});
      else if (error instanceof LibraryError || error instanceof UnknownLibraryMember) res.status(400).json({error: error.message});
      else res.status(500).json({error: 'Cue could not read or save the library. Check the storage location and free space, then retry.'});
    }
  };
}

export async function registerDesktopLibrary(app: Express, options: Options = {}): Promise<void> {
  await initializeDesktopLibrary();
  app.get('/api/desktop/library', route(desktopLibrary));
  app.post('/api/desktop/projects', route(req => serialized(() => createProject(req.body))));
  app.post('/api/desktop/videos', route(req => serialized(() => createVideo(req.body))));
  app.patch('/api/desktop/projects/:id', route(req => serialized(() => changeProject(String(req.params.id), req.body))));
  app.patch('/api/desktop/videos/:id', route(req => serialized(() => changeVideo(String(req.params.id), req.body))));
  app.get('/api/desktop/projects/:id/media', route(async req => {
    const id = String(req.params.id);
    const media = await desktopMedia(id);
    return options.filterMedia ? options.filterMedia(id, media) : media;
  }));
}
