import {existsSync, lstatSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const desktopRoot = process.env.CUE_DESKTOP_ROOT;
export const DESKTOP = desktopRoot !== undefined;
if (desktopRoot !== undefined && (!path.isAbsolute(desktopRoot) || !process.env.STUDIO_REPO || !process.env.STUDIO_STATE)) {
  throw new Error('Cue Desktop needs an app directory, library and state directory.');
}
export const STUDIO = desktopRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARENT = path.dirname(STUDIO);
const LIBRARY = path.join(homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'Cue');
// Preserve the original studio/ + videos/ arrangement. A standalone checkout
// starts with its own library outside Git and never adopts a sibling's footage.
const original = !DESKTOP && path.basename(STUDIO) === 'studio' && existsSync(path.join(PARENT, 'videos'));
export const REPO = process.env.STUDIO_REPO ? path.resolve(process.env.STUDIO_REPO) : original ? PARENT : LIBRARY;
export const VIDEOS = path.join(REPO, 'videos');
// With a sandbox repo and no STUDIO_STATE, the chat state goes in the sandbox too (never this copy's
// own .state, which a cut-over would carry into the live Studio).
export const STATE = process.env.STUDIO_STATE ? path.resolve(process.env.STUDIO_STATE) : process.env.STUDIO_REPO ? path.join(REPO, '.state') : path.join(STUDIO, '.state');
export const HOST = '127.0.0.1';
export const PORT = DESKTOP ? 0 : Number(process.env.STUDIO_PORT || 4317);

// Desktop asks the OS for an available port. Only the headless renderer gets its read-only prefix.
let desktopMedia: string | undefined;
export function setDesktopMediaOrigin(origin: string): void {
  desktopMedia = origin;
}
export function renderOrigin(): string {
  if (!DESKTOP) return `http://${HOST}:${PORT}`;
  if (!desktopMedia) throw new Error('The desktop media server has not started.');
  return desktopMedia;
}

// The same folder however its path is spelled (symlinks, case, /System/Volumes/Data/...): the same
// device and inode. Paths that don't exist compare as written.
export function same(a: string, b: string): boolean {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

// Test copies must not write through a symlink to either live library.
const usesLibrary = (root: string): boolean => same(REPO, root) || same(VIDEOS, path.join(root, 'videos'));
if (process.env.STUDIO_REPO && !original && usesLibrary(PARENT)) {
  throw new Error('Set STUDIO_REPO to a separate library outside the checkout’s parent.');
}
export function checkPort(): void {
  if (PORT === 4317 && process.env.STUDIO_REPO) {
    throw new Error('An alternate STUDIO_REPO needs a separate STUDIO_PORT. Port 4317 is reserved for the default library.');
  }
}

// The chat test stub edits edit.json with no Claude behind it, so it runs only against a sandbox (checked
// as the chat module loads).
export function checkStub(): void {
  if (!process.env.STUDIO_REPO || usesLibrary(PARENT) || usesLibrary(LIBRARY)) {
    throw new Error('STUDIO_CHAT_STUB=1 is for tests: set STUDIO_REPO to a sandbox, not the repo with the real videos/.');
  }
}

export const isLibraryName = (id: string): boolean => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(id);
export const isDesktopId = (id: string): boolean => /^[pv]-[a-f0-9-]{36}$/i.test(id);

// Initialized once the desktop library has checked both sides of every membership.
// Never infer an owner from the name of a video directory or a renderer request.
let owners: ReadonlyMap<string, string> | undefined;
export function setDesktopMediaOwners(verified: ReadonlyMap<string, string>): void {
  for (const [id, owner] of verified) {
    if (!isLibraryName(id) || verified.get(owner) !== owner) throw new Error('Invalid project membership.');
  }
  owners = new Map(verified);
}

export class UnknownLibraryMember extends Error {
  constructor() {
    super('Unknown project or video.');
  }
}

export function mediaOwner(id: string): string {
  if (!isLibraryName(id)) throw new UnknownLibraryMember();
  if (!DESKTOP || (!owners && !isDesktopId(id))) return id;
  const owner = owners?.get(id);
  if (!owner) throw new UnknownLibraryMember();
  return owner;
}

// Also used to inspect candidate manifests and create new folders before registration.
// A link to *another* library file is just as unsafe as one outside the library.
export function desktopPath(id: string, rel = ''): string {
  if (!isLibraryName(id)) throw new Error('Invalid library folder.');
  const parts = rel ? rel.split('/') : [];
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) {
    throw new Error('Invalid library path.');
  }
  let current = VIDEOS;
  for (const part of ['', id, ...parts]) {
    current = path.join(current, part);
    const entry = lstatSync(current, {throwIfNoEntry: false});
    if (!entry) break;
    if (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1)) throw new Error('Linked library files are not supported.');
  }
  return path.join(VIDEOS, id, ...parts);
}

const sharedSource = (rel: string): boolean => /^(raw|mezz|proxies|thumbs|mattes)(\/|$)/.test(rel)
  || rel === '.studio/probe.json' || rel === '.studio/speech.json';

// Browser projects keep the original standalone folder layout.
export function projectPath(project: string, rel = ''): string {
  if (DESKTOP) {
    const owner = mediaOwner(project);
    return desktopPath(sharedSource(rel) ? owner : project, rel);
  }
  if (!isLibraryName(project)) throw new Error(`bad project name: ${project}`);
  const root = path.join(VIDEOS, project);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`path escapes project: ${rel}`);
  return abs;
}

export const mediaUrl = (project: string, rel: string, origin = '') =>
  `${origin}/media/${encodeURIComponent(project)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
