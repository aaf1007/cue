import {existsSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARENT = path.dirname(STUDIO);
const LIBRARY = path.join(homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'Cue');
// Preserve the original studio/ + videos/ arrangement. A standalone checkout
// starts with its own library outside Git and never adopts a sibling's footage.
const original = path.basename(STUDIO) === 'studio' && existsSync(path.join(PARENT, 'videos'));
export const REPO = process.env.STUDIO_REPO ? path.resolve(process.env.STUDIO_REPO) : original ? PARENT : LIBRARY;
export const VIDEOS = path.join(REPO, 'videos');
export const IDEAS = path.join(VIDEOS, 'ideas.json');
// With a sandbox repo and no STUDIO_STATE, the chat state goes in the sandbox too (never this copy's
// own .state, which a cut-over would carry into the live Studio).
export const STATE = process.env.STUDIO_STATE ? path.resolve(process.env.STUDIO_STATE) : process.env.STUDIO_REPO ? path.join(REPO, '.state') : path.join(STUDIO, '.state');
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.STUDIO_PORT || 4317);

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

// Resolve a project-relative path, refusing anything that escapes the project folder.
export function projectPath(project: string, rel = ''): string {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(project)) throw new Error(`bad project name: ${project}`);
  const root = path.join(VIDEOS, project);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`path escapes project: ${rel}`);
  return abs;
}

export const mediaUrl = (project: string, rel: string, origin = '') =>
  `${origin}/media/${encodeURIComponent(project)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
