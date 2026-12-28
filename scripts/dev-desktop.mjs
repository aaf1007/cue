// Keep practice projects between rebuilds, scoped to this checkout.
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {desktopStorage} from '../desktop/host.ts';
import {defaultApp} from './desktop-test.mjs';

const executable = path.resolve(defaultApp, 'Contents/MacOS/Cue');
if (!existsSync(executable)) throw new Error('Run npm run dev to build Cue first.');

const root = path.resolve('.cue-dev');
if (mkdirSync(root, {recursive: true, mode: 0o700})) {
  writeFileSync(path.join(root, '.cue-test-root'), 'isolated\n', {flag: 'wx'});
}
// Reject linked or unmarked roots before passing HOME to Electron.
desktopStorage({
  testRoot: root, movies: path.join(homedir(), 'Movies'),
  userData: path.join(homedir(), 'Library/Application Support/Cue'),
});
console.log('Cue development library and profile:', root);
const result = spawnSync(executable, [], {
  cwd: root, stdio: 'inherit',
  env: {CUE_TEST_ROOT: root, HOME: root, PATH: '/usr/bin:/bin', TMPDIR: root, LANG: process.env.LANG},
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
