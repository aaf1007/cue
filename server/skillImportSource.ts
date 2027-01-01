import type {SkillImport} from '../shared/skillLibrary.ts';

export class SkillImportError extends Error {}

export type Source = {
  source: string;
  commit?: string;
  // Nothing in this manifest is a local filesystem path. Fetch only guidance
  // reached from SKILL.md, the license and an optional inert engine manifest.
  files: Map<string, (() => Promise<string>) | undefined>;
};

const fileLimit = 256;
export const textLimit = 128 * 1024;
export const packageLimit = 512 * 1024;
export const packageFile = 'cue-package.json';
const invalidPath = /[\\:%\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
export const licenseFile = /^(?:license|licence|copying)(?:\.(?:md|txt))?$/i;

export function checkPath(path: string): void {
  if (typeof path !== 'string' || path.length > 400 || invalidPath.test(path)
    || path.split('/').some(part => !part || part !== part.trim() || part === '.' || part === '..')) {
    throw new SkillImportError('Use relative file paths inside the skill folder.');
  }
}

function guidance(path: string): boolean {
  return !/(?:^|\/)(?:\.|node_modules\/|scripts\/)/i.test(path) && (/\.(?:md|txt)$/i.test(path) || licenseFile.test(path));
}

function checkText(text: string): string {
  if (typeof text !== 'string' || Buffer.byteLength(text) > textLimit || /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(text)) {
    throw new SkillImportError('Use UTF-8 guidance files up to 128 KB each.');
  }
  return text;
}

export function manifest(source: string, commit?: string) {
  const files: Source['files'] = new Map();
  const names = new Set<string>();
  let bytes = 0;
  function add(path: string, read?: () => Promise<string>): void {
    checkPath(path);
    const name = path.normalize().toLowerCase();
    if (names.has(name)) throw new SkillImportError('Two skill files have the same path.');
    if (files.size >= fileLimit) throw new SkillImportError('Choose a skill folder with at most 256 files.');
    names.add(name);
    if (name === packageFile && path !== packageFile) throw new SkillImportError('Use cue-package.json for the package declaration.');
    files.set(path, !read || (!guidance(path) && path !== 'cue-engine.json' && path !== packageFile) ? undefined : async () => {
      const text = checkText(await read());
      bytes += Buffer.byteLength(text);
      if (bytes > packageLimit) throw new SkillImportError('Keep the skill text under 512 KB.');
      return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    });
  }
  return {source, commit, files, add};
}

function local({folder, files}: Extract<SkillImport, {folder: string}>): Source {
  checkPath(folder);
  if (folder.includes('/') || !Array.isArray(files) || files.length > fileLimit) {
    throw new SkillImportError('Choose one folder with at most 256 files.');
  }
  const result = manifest('Local folder · ' + folder);
  const prefixed = files.every(file => typeof file?.path === 'string' && file.path.startsWith(folder + '/'));
  let total = 0;
  for (const file of files) {
    if (!file || Object.keys(file).some(key => key !== 'path' && key !== 'text')) {
      throw new SkillImportError('Choose regular files without links.');
    }
    const {path, text} = file;
    checkPath(path);
    if (text !== undefined) total += Buffer.byteLength(checkText(text));
    if (total > packageLimit) throw new SkillImportError('Keep the skill text under 512 KB.');
    result.add(prefixed ? path.slice(folder.length + 1) : path, text === undefined ? undefined : async () => text);
  }
  return result;
}

const sha = /^[a-f0-9]{40}$/;
const metadataLimit = 2 * 1024 * 1024;

function githubFailure(error: unknown): never {
  if (error instanceof SkillImportError) throw error;
  throw new SkillImportError('Could not finish reading the GitHub skill. Try again or import a local folder.');
}

// Fix both the host and each API route. Never follow a remote URL supplied
// by a tree, a redirect, a relative link or a Markdown document.
async function github(url: string, cancel?: AbortSignal): Promise<Source> {
  if (typeof url !== 'string' || url.length > 1024) throw new SkillImportError('Check the GitHub link.');
  if (/[?#]/.test(url)) throw new SkillImportError('Remove the query and fragment from the GitHub link.');
  const match = /^(?:https:\/\/)?(?:www\.)?github\.com\/([\w-]+)\/([\w.-]+)(?:\/tree\/([\w.-]+)(?:\/(.+?))?)?\/?$/.exec(url);
  if (!match) throw new SkillImportError('Paste the public GitHub repository link or open the folder containing SKILL.md and copy its link.');
  const [, owner, name, requestedRef, encoded = ''] = match;
  const repo = requestedRef ? name : name.replace(/\.git$/, '');
  const ref = requestedRef ?? 'HEAD';
  if (/%2f/i.test(encoded)) throw new SkillImportError('Use plain slashes in the GitHub folder path.');
  const validateFolder = (path: string) => {
    checkPath([owner, repo, ref, ...(path ? [path] : [])].join('/'));
    if (/[?#]/.test(path)) throw new SkillImportError('Remove the query and fragment from the GitHub link.');
    return path;
  };
  let folder = validateFolder(decodeURIComponent(encoded));
  const base = 'https://api.github.com/repos/' + owner + '/' + repo;
  const timeout = AbortSignal.timeout(20_000);
  const signal = cancel ? AbortSignal.any([cancel,timeout]) : timeout;

  async function download(route: string, limit: number, accept = 'application/vnd.github+json'): Promise<string> {
    signal.throwIfAborted();
    const response = await fetch(base + route, {signal, redirect: 'error', headers: {Accept: accept}});
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new SkillImportError('GitHub could not read this public skill. Check the path and ref, or import a folder.');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new SkillImportError('The GitHub response is too large. Import a smaller local folder.');
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks));
  }

  // Read a mutable ref exactly once. The tree and every blob are immutable.
  const commit = (await download('/commits/' + ref, 128, 'application/vnd.github.sha')).trim();
  if (!sha.test(commit) || (sha.test(ref) && commit !== ref)) throw new SkillImportError('Could not verify the GitHub commit.');
  const listing = JSON.parse(await download('/git/trees/' + commit + '?recursive=1', metadataLimit));
  if (listing?.truncated !== false || !Array.isArray(listing.tree)) {
    throw new SkillImportError('GitHub did not return the entire file list. Import a local folder.');
  }
  if (!requestedRef) {
    // Discover once on the pinned tree. Updates stay in the reviewed folder
    // even if the repository later adds a different skill.
    const roots = new Map<string,string>();
    for (const entry of listing.tree) {
      if (typeof entry?.path !== 'string') throw new SkillImportError('Invalid GitHub file list.');
      if (entry.type === 'blob' && entry.mode === '100644' && /(?:^|\/)(SKILL\.md|cue-engine\.json)$/.test(entry.path)) {
        roots.set(entry.path.split('/').slice(0,-1).join('/'),entry.path);
      }
    }
    const candidates = [...roots.values()];
    if (!candidates.length) throw new SkillImportError('No readable SKILL.md found. Check the repository or paste the exact folder link from another branch.');
    if (candidates.length !== 1) throw new SkillImportError('This repository has several skills. Paste the GitHub link to the folder of the skill you want.');
    checkPath(candidates[0]);
    folder = validateFolder(candidates[0].split('/').slice(0, -1).join('/'));
  }
  const source = 'https://github.com/' + owner + '/' + repo + '/tree/' + ref +
    (folder ? '/' + folder.split('/').map(encodeURIComponent).join('/') : '');
  if (source.length > 1024) throw new SkillImportError('Choose a shorter GitHub folder path.');
  const result = manifest(source, commit);
  const prefix = folder ? folder + '/' : '';
  for (const entry of listing.tree) {
    if (typeof entry?.path !== 'string') throw new SkillImportError('Invalid GitHub file list.');
    if (!entry.path.startsWith(prefix)) {
      if (!prefix.startsWith(entry.path + '/')) continue;
      if (entry.type === 'tree' && entry.mode === '040000') continue;
      throw new SkillImportError('Choose a folder without links or submodules.');
    }
    if (entry.type === 'tree' && entry.mode === '040000') continue;
    if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || typeof entry.sha !== 'string' || !sha.test(entry.sha)) {
      throw new SkillImportError('Choose a folder without links or submodules.');
    }
    result.add(entry.path.slice(prefix.length), entry.mode === '100755' ? undefined :
      () => download('/git/blobs/' + entry.sha, textLimit, 'application/vnd.github.raw+json').catch(githubFailure));
  }
  if (!result.files.get('SKILL.md') && !result.files.get('cue-engine.json')) {
    throw new SkillImportError('No readable SKILL.md in this folder. If it moved, paste the new folder link to review it.');
  }
  return result;
}

export async function skillSource(input: SkillImport, signal?: AbortSignal): Promise<Source> {
  signal?.throwIfAborted();
  if (!input || typeof input !== 'object') throw new SkillImportError('Choose a skill folder or a GitHub link.');
  if ('folder' in input && Object.keys(input).length === 2) return local(input);
  if (!('github' in input) || Object.keys(input).length !== 1) throw new SkillImportError('Choose one skill source.');
  return github(input.github,signal).catch(githubFailure);
}
