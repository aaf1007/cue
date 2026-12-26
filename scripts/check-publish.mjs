// Use disposable Git objects and a simulated hook input. No remote or project library is involved.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir, userInfo} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const cwd = mkdtempSync(path.join(tmpdir(), 'cue-source-'));
after(() => rmSync(cwd, {recursive: true, force: true}));
// Isolate the index, object database, hooks and local Git configuration from the parent checkout.
const env = {PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1'};
const git = (...args) => execFileSync('git', args, {cwd, env, encoding: 'utf8'}).trim();
git('init', '--quiet', '--template=');
git('config', 'user.name', userInfo().username);
git('config', 'user.email', userInfo().username + '@localhost');
mkdirSync(path.join(cwd, 'scripts'));
const checker = 'scripts/check-source-tree.mjs';
const hook = 'scripts/protect-push.sh';
for (const name of ['.gitignore', checker, hook]) {
  copyFileSync(new URL('../' + name, import.meta.url), path.join(cwd, name));
}
const put = (name, content) => {
  const file = path.join(cwd, name);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, content);
};
put('src/example.ts', 'export const value = 1;\n');
put('desktop/main.ts', 'export const product = "Cue";\n');
const local = ['videos/example/raw/movie.MOV', 'out/export.mp4', 'src/assets/cover.png', 'server/raw/clip.ts',
  'desktop/assets/token.ts', 'desktop/library.json', 'desktop/app.cjs', 'dist/Cue.app/Contents/MacOS/Cue',
  'scripts/checks/test.mjs', 'src/.env.ts', '.state/session.json', '.studio/history/edit.json', 'edit.json', 'ideas.json'];
for (const name of local) put(name, 'sample');
git('add', '--', '.');
const checkIndex = () => spawnSync(process.execPath, [checker], {cwd, env, encoding: 'utf8'});
const commit = (...args) => git('commit-tree', git('write-tree'), ...args, '-m', 'Check source boundaries');
const clean = commit();
const push = (...tips) => spawnSync('sh', [hook], {
  cwd, env, encoding: 'utf8',
  input: tips.map((tip, i) => `refs/heads/check${i} ${tip} refs/heads/check${i} ${'0'.repeat(tip.length)}\n`).join(''),
});

test('ordinary staging picks up editor source and leaves project data, recordings and exports on disk', () => {
  assert.deepEqual(git('ls-files').split('\n'), ['.gitignore', 'desktop/main.ts', checker, hook, 'src/example.ts']);
  assert.equal(checkIndex().status, 0);
  assert.equal(push(clean).status, 0);
});

test('a forced add, renamed binary, embedded still or symlink fails even if removed before pushing', () => {
  put('src/binary.ts', Buffer.of(0, 1, 2, 3));
  put('src/still.ts', 'data:image/jpeg;base64,' + 'a'.repeat(100));
  symlinkSync('example.ts', path.join(cwd, 'src/link.ts'));
  const forbidden = [...local, 'src/binary.ts', 'src/still.ts', 'src/link.ts'];
  git('add', '--force', '--', ...forbidden);
  const blocked = checkIndex();
  assert.equal(blocked.status, 1);
  for (const name of forbidden) assert.ok(blocked.stderr.includes(name), name + ' was allowed into the index');

  const unsafe = commit('-p', clean);
  git('read-tree', clean);
  const reverted = commit('-p', unsafe);
  assert.equal(checkIndex().status, 0);
  const result = push(clean, reverted);
  assert.equal(result.status, 1);
  for (const name of forbidden) assert.ok(result.stderr.includes(name), name + ' was allowed into history');
});
