import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'cue-paths-')));
const home = path.join(temp, 'home');
const library = path.join(home, process.platform === 'darwin' ? 'Movies' : 'Videos', 'Cue');
const original = path.join(temp, 'old');
const checkout = path.join(temp, 'clone');
const standalone = path.join(checkout, 'cue');
const legacy = path.join(original, 'studio');
const sandbox = path.join(temp, 'sandbox');
for (const root of [library, original, checkout, sandbox]) mkdirSync(path.join(root, 'videos'), {recursive: true});
for (const root of [standalone, legacy]) {
  mkdirSync(path.join(root, 'server'), {recursive: true});
  copyFileSync(new URL('../server/paths.ts', import.meta.url), path.join(root, 'server/paths.ts'));
  copyFileSync(new URL('../package.json', import.meta.url), path.join(root, 'package.json'));
}
after(() => rmSync(temp, {recursive: true, force: true}));

function check(cwd: string, options: {repo?: string; sandbox?: boolean; port?: number} = {}) {
  const env = {...process.env, HOME: home, USERPROFILE: home, STUDIO_REPO: options.repo ?? '', STUDIO_PORT: String(options.port ?? 4317)};
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    "import {checkPort, checkStub, VIDEOS} from './server/paths.ts'; checkPort();" +
    (options.sandbox ? 'checkStub();' : '') + 'process.stdout.write(VIDEOS);',
  ], {cwd, env, encoding: 'utf8'});
}

test('a new checkout ignores unrelated videos beside the Git folder', () => {
  assert.equal(check(standalone).stdout, path.join(library, 'videos'));
});
test('the original installation stays on its existing library', () => {
  assert.equal(check(legacy).stdout, path.join(original, 'videos'));
});
test('test data needs its own server and library', () => {
  assert.match(check(standalone, {repo: sandbox}).stderr, /4317/);
  const opts = {repo: sandbox, port: 4388, sandbox: true};
  assert.equal(check(standalone, opts).stdout, path.join(sandbox, 'videos'));
  for (const root of [original, library]) {
    const alias = path.join(temp, 'alias-' + path.basename(root));
    mkdirSync(alias);
    symlinkSync(path.join(root, 'videos'), path.join(alias, 'videos'), 'dir');
    assert.match(check(legacy, {...opts, repo: alias}).stderr, /real videos/);
  }
});
