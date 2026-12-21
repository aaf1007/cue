import {statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// STUDIO_REPO and STUDIO_STATE point a second copy of Studio at a sandbox (its own videos/ and chat state).
export const REPO = process.env.STUDIO_REPO ? path.resolve(process.env.STUDIO_REPO) : path.resolve(STUDIO, '..');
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

// A copy of Studio in another folder (studio-next/, a backup) must be pointed at a sandbox, never at
// the repo it sits in, so it can't write to the live videos/ by accident: not that repo, and not a
// sandbox whose videos/ is the repo's (a link to it).
const PARENT = path.resolve(STUDIO, '..');
const live = () => same(REPO, PARENT) || same(VIDEOS, path.join(PARENT, 'videos'));
if (path.basename(STUDIO) !== 'studio' && live()) {
  throw new Error(`${STUDIO} is not the live studio/ folder: set STUDIO_REPO (and STUDIO_STATE) to a sandbox with its own videos/, not ${REPO}.`);
}
// ...and never serves on the live Studio's port, nor does any Studio pointed at a sandbox (checked by
// the server before it starts).
export function checkPort(): void {
  if (PORT === 4317 && (path.basename(STUDIO) !== 'studio' || process.env.STUDIO_REPO)) {
    throw new Error(`${STUDIO} with STUDIO_REPO=${process.env.STUDIO_REPO ?? '(unset)'} is not the live Studio: set STUDIO_PORT to a port other than 4317.`);
  }
}

// The chat test stub edits edit.json with no Claude behind it, so it runs only against a sandbox (checked
// as the chat module loads).
export function checkStub(): void {
  if (!process.env.STUDIO_REPO || live()) {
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
