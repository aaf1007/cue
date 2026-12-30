// Use disposable Git objects and a simulated hook input. No remote or project library is involved.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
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
put('desktop/launch.c', 'int main(void) { return 0; }\n');
put('desktop/main.ts', 'export const product = "Cue";\n');
const website = ['website/astro.config.mjs', 'website/package-lock.json', 'website/package.json', 'website/scripts/prepare-media.mjs',
  'website/src/components/Drawing.tsx', 'website/src/pages/index.astro', 'website/src/project.ts', 'website/src/site.css', 'website/tsconfig.json'];
for (const name of website) put(name, 'source');
const local = ['videos/example/raw/movie.MOV', 'out/export.mp4', 'src/assets/cover.png', 'server/raw/clip.ts',
  'website/.astro/types.d.ts', 'website/.cache/public/media/movie.mp4', 'website/.env', 'website/src/session.json',
  'website/dist/index.html', 'website/node_modules/example/index.ts', 'website/src/assets/local.ts',
  'desktop/assets/token.ts', 'desktop/other.c', 'desktop/library.json', 'desktop/app.cjs', 'dist/Cue.app/Contents/MacOS/Cue',
  'scripts/checks/test.mjs', 'src/.env.ts', '.state/session.json', '.studio/history/edit.json', 'edit.json', 'ideas.json'];
for (const name of local) put(name, 'sample');
git('add', '--', '.');
const checkIndex = (environment = env) => spawnSync(process.execPath, [checker], {
  cwd, env: environment, encoding: 'utf8',
});
function traceIndex(name) {
  const trace = path.join(cwd, name);
  const result = checkIndex({...env, GIT_TRACE2_EVENT: trace});
  const commands = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(event => event.event === 'start').map(event => event.argv);
  return {result, commands};
}

const commit = (...args) => git('commit-tree', git('write-tree'), ...args, '-m', 'Check source boundaries');
const clean = commit();
const runHook = input => spawnSync('sh', [hook], {cwd, env, encoding: 'utf8', input});
const push = (...tips) => runHook(tips.map((tip, i) =>
  `refs/heads/check${i} ${tip} refs/heads/check${i} ${'0'.repeat(tip.length)}\n`).join(''));

test('ordinary staging picks up editor and website source and leaves local data and builds on disk', () => {
  assert.deepEqual(git('ls-files').split('\n'), ['.gitignore', 'desktop/launch.c', 'desktop/main.ts', checker, hook, 'src/example.ts', ...website]);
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

test('checking many distinct sources takes a bounded number of Git processes', t => {
  t.after(() => git('read-tree', clean));
  const files = Array.from({length: 48}, (_, i) => `src/batch${i}.ts`);
  for (const [i, name] of files.entries()) put(name, `// café 🎬 ${i}\nexport const value = ${i};`);
  put('src/empty.ts', '');
  // Eight distinct 1 MiB files force a second content batch once headers are included.
  const limits = Array.from({length: 8}, (_, i) => `src/limit${i}.ts`);
  for (const [i, name] of limits.entries()) put(name, `//${i}\n` + 'é'.repeat((1024 ** 2 - 4) / 2));
  git('add', '--', ...files, 'src/empty.ts', ...limits);

  const {result, commands} = traceIndex('batch.trace');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(commands.length > 0 && commands.length <= 4, `started ${commands.length} Git processes`);
});

test('oversized text is rejected from metadata alone', t => {
  t.after(() => git('read-tree', clean));
  git('read-tree', '--empty');
  put('src/tooLarge.ts', '\n'.repeat(1024 ** 2 + 1));
  git('add', '--', 'src/tooLarge.ts');
  const {result, commands} = traceIndex('size.trace');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/tooLarge\.ts/);
  assert.deepEqual(commands.filter(args => args.includes('cat-file')).map(args => args.at(-1)), ['--batch-check']);
});

test('missing objects and commits masquerading as regular files fail closed', t => {
  t.after(() => git('read-tree', clean));
  for (const oid of ['1'.repeat(clean.length), clean]) {
    git('update-index', '--add', '--cacheinfo', `100644,${oid},src/wrong.ts`);
    const result = checkIndex();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid Git blob metadata/);
  }
});

test('oversized text and duplicate nontext blobs are rejected under every name in the index and history', t => {
  t.after(() => git('read-tree', clean));
  const forbidden = ['src/large.ts', 'src/invalid.ts', 'src/duplicate.ts', 'src/encoded.ts'];
  put(forbidden[0], '\n'.repeat(1024 ** 2 + 1));
  for (const name of forbidden.slice(1, 3)) put(name, Buffer.of(0xc3, 0x28));
  put(forbidden[3], 'A'.repeat(512));
  git('add', '--', ...forbidden);
  const unsafe = commit('-p', clean);
  for (const result of [checkIndex(), push(unsafe)]) {
    assert.equal(result.status, 1);
    for (const name of forbidden) assert.ok(result.stderr.includes(name), result.stderr);
  }
});

test('pre-push skips deletions and rejects incomplete updates even with a valid local tip', () => {
  const zeros = '0'.repeat(clean.length);
  assert.equal(runHook(`(delete) ${zeros} refs/heads/check ${clean}\n`).status, 0);
  for (const update of [`HEAD ${clean}`, `HEAD ${clean} refs/heads/check invalid`, `HEAD ${zeros} refs/heads/check ${clean}`]) {
    assert.equal(runHook(update + '\n').status, 1, update);
  }
});
