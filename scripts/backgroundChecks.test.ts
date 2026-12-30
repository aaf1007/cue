import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

for (const kind of ['missing', 'symlink', 'directory', 'non-executable']) {
  test('background checks refuse a ' + kind + ' shell even with a browser override', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'cue-background-test-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const runner = path.join(root, 'scripts/verify-background.mjs');
    const shell = path.join(root, 'dist/desktop/browser/chrome-headless-shell');
    await mkdir(path.dirname(runner));
    await copyFile(new URL('./verify-background.mjs', import.meta.url), runner);
    await mkdir(path.dirname(shell), {recursive: true});
    if (kind === 'symlink') await symlink(process.execPath, shell);
    if (kind === 'directory') await mkdir(shell);
    if (kind === 'non-executable') await writeFile(shell, '', {mode: 0o600});

    const result = spawnSync(process.execPath, [runner], {
      cwd: root, encoding: 'utf8', timeout: 10_000,
      env: {STUDIO_CHROME: process.execPath, CUE_TEST_ELECTRON: '1'},
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Background checks need Cue’s bundled headless shell/);
    assert.equal(result.stdout, '');
  });
}
