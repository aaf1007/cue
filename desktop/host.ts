import {constants, lstatSync, readFileSync, realpathSync} from 'node:fs';
import {userInfo} from 'node:os';
import path from 'node:path';
import {editorURL} from './proxy.ts';
import {SETUP_GUIDES} from '../shared/providers.ts';
import {feedbackURL} from '../shared/skillCatalog.ts';

// Pass a constant to the OS, never an arbitrary URL supplied by a renderer.
export function approvedLink(url: string): string | undefined {
  if (url === feedbackURL) return feedbackURL;
  return Object.values(SETUP_GUIDES).find(guide => guide === url);
}

type Storage = {repo: string; userData: string};

function canonical(dir: string): string {
  try {
    return realpathSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.resolve(dir);
    throw error;
  }
}

function checkSandbox(repo: string, movies: string, userData: string): void {
  // Test launchers often override HOME. Ask the OS for the actual account directory.
  const home = canonical(userInfo().homedir);
  const profiles = [canonical(userData), canonical(movies),
    ...['Movies', 'Videos', 'Library', '.config', '.codex', '.claude'].map(name => path.join(home, name))];
  const key = (dir: string): string => dir.normalize().toLowerCase();
  if (key(repo) === key(home) || profiles.some(dir => key(repo) === key(dir) || key(repo).startsWith(key(dir) + path.sep))) {
    throw new Error('CUE_TEST_ROOT cannot use a live profile or library.');
  }

  const marker = path.join(repo, '.cue-test-root');
  const info = lstatSync(marker, {throwIfNoEntry: false});
  if (!info?.isFile() || info.size !== 9 ||
      readFileSync(marker, {encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW}) !== 'isolated\n') {
    throw new Error('CUE_TEST_ROOT requires a regular .cue-test-root file containing the isolation marker.');
  }
}

export function allowPermission({isMainFrame, url, permission, mediaTypes}: {
  isMainFrame: boolean; url?: string; permission: string; mediaTypes?: string[];
}): boolean {
  if (!isMainFrame || url !== editorURL) return false;
  if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write' || permission === 'notifications') return true;
  return permission === 'media' && mediaTypes?.length === 1 && mediaTypes[0] === 'audio';
}

export function desktopStorage({movies, userData, testRoot}: {
  movies: string; userData: string; testRoot?: string;
}): Storage {
  if (testRoot === undefined) return {repo: path.join(movies, 'Cue Desktop'), userData};

  if (!path.isAbsolute(testRoot) || path.resolve(testRoot) === path.parse(testRoot).root) {
    throw new Error('CUE_TEST_ROOT must be an absolute sandbox directory.');
  }
  const repo = canonical(testRoot);
  checkSandbox(repo, movies, userData);
  const profile = path.join(repo, 'userData');
  for (const dir of [path.resolve(testRoot), path.join(repo, 'videos'), profile, path.join(profile, 'state')]) {
    if (lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) {
      throw new Error('A desktop test cannot use a linked library or profile.');
    }
  }
  return {repo, userData: profile};
}

export function serverEnvironment({root, storage, env}: {
  root: string; storage: Storage; env: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  // Do not propagate shell credentials, Node launch options or browser storage overrides to helpers.
  const child: NodeJS.ProcessEnv = {};
  for (const key of ['USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    if (env[key]) child[key] = env[key];
  }
  if (env.CUE_TEST_ROOT !== undefined) {
    child.CUE_TEST_ROOT = child.HOME = storage.repo;
    delete child.CODEX_HOME;
    delete child.CLAUDE_CONFIG_DIR;
  }
  const helpers = env.CUE_TEST_ROOT === undefined ? ['/opt/homebrew/bin', '/usr/local/bin'] : [];
  return {
    ...child,
    PATH: [path.join(root, 'tools'), '/usr/bin', '/bin', ...helpers].join(path.delimiter),
    CUE_DESKTOP_ROOT: root,
    STUDIO_REPO: storage.repo,
    STUDIO_STATE: path.join(storage.userData, 'state'),
  };
}
