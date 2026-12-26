import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, beforeEach, test} from 'node:test';
import {bundleDir} from '../server/bundle.ts';

const temp = await mkdtemp(path.join(tmpdir(), 'cue-offline-'));
after(() => rm(temp, {recursive: true, force: true}));
const root = path.join(temp, 'Cue Desktop');
const studio = path.join(temp, 'checkout');
const state = path.join(temp, 'state');
const index = path.join(root, 'render/index.html');
const shell = path.join(root, 'browser/chrome-headless-shell');
const helper = path.join(root, 'tools/mac/draw-qr');
const tool = {name: 'draw-qr', source: 'invalid Swift', needs: 'macOS'};
process.env.STUDIO_REPO = path.join(temp, 'library');
process.env.STUDIO_STATE = state;
process.env.TMPDIR = temp;
process.env.PATH = temp; // no swiftc
process.env.CUE_DESKTOP_ROOT = root;
const {macTool} = await import('../server/macTool.ts');
const {renderRuntime, redactRenderError} = await import('../server/renderRuntime.ts');

async function put(file: string, content: string, mode = 0o644): Promise<void> {
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, content, {mode});
}

beforeEach(async () => {
  process.env.STUDIO_CHROME = path.join(temp, 'wrong-browser');
  await rm(root, {recursive: true, force: true});
  await put(index, '<html></html>');
  await put(shell, '#!/bin/sh\nexit 1', 0o755);
  await put(helper, '#!/bin/sh\nprintf "packaged %s" "$1"', 0o755);
});

test('desktop uses only the prebuilt composition and packaged headless shell', async () => {
  const before = await stat(path.dirname(index));
  assert.deepEqual(await renderRuntime(), {
    serveUrl: path.dirname(index), browserExecutable: shell, chromeMode: 'headless-shell',
  });
  assert.equal((await stat(path.dirname(index))).mtimeMs, before.mtimeMs);
});

for (const [file, name] of [[index, 'render/index.html'], [shell, 'browser/chrome-headless-shell']]) {
  test(`a missing ${name} fails without trying to build or download it`, async () => {
    await rm(file);
    await assert.rejects(renderRuntime(), (error: Error) =>
      error.message.includes(name) && /reinstall/i.test(error.message) && !error.message.includes(temp));
  });
}

test('a directory or a non-executable file cannot stand in for the browser', async () => {
  await chmod(shell, 0o644);
  await assert.rejects(renderRuntime(), /chrome-headless-shell/);
  await rm(shell);
  await mkdir(shell);
  await assert.rejects(renderRuntime(), /chrome-headless-shell/);
});

test('browser exports keep the development bundle, Chrome override and default', () => {
  const env = {...process.env};
  delete env.CUE_DESKTOP_ROOT;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {mkdirSync, writeFileSync} from 'node:fs';
    import {STUDIO} from './server/paths.ts';
    import {bundleDir} from './server/bundle.ts';
    import {renderRuntime} from './server/renderRuntime.ts';
    const serveUrl = bundleDir(STUDIO);
    mkdirSync(serveUrl, {recursive: true});
    writeFileSync(serveUrl + '/index.html', '<html></html>');
    assert.deepEqual(await renderRuntime(), {
      serveUrl, browserExecutable: process.env.STUDIO_CHROME, chromeMode: 'chrome-for-testing',
    });
    delete process.env.STUDIO_CHROME;
    assert.equal((await renderRuntime()).browserExecutable, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  `], {env, cwd: new URL('../', import.meta.url)});
});

for (const scope of ['@fontsource', '@fontsource-variable']) {
  test(`updating ${scope} invalidates a cached development composition`, async () => {
    await mkdir(path.join(studio, 'remotion'), {recursive: true});
    await mkdir(path.join(studio, 'shared'), {recursive: true});
    const manifest = path.join(studio, 'node_modules', scope, 'test-font/package.json');
    await put(manifest, '{"version":"1.0.0"}');
    const first = bundleDir(studio);
    await put(manifest, '{"version":"1.0.1"}');
    assert.notEqual(bundleDir(studio), first);
  });
}

test('the packaged Mac helper runs with no compiler, source build or state directory', async () => {
  assert.equal(await macTool(tool, ['one argument']), 'packaged one argument');
  await rm(helper);
  await assert.rejects(macTool(tool, []), /tools\/mac\/draw-qr.*reinstall/i);
  assert.ok(!(await readdir(temp)).includes('state'));
});

test('a helper cannot come from outside the packaged app', async () => {
  const outside = path.join(temp, 'outside');
  await put(outside, '#!/bin/sh\nexit 0', 0o755);
  await rm(helper);
  await symlink(outside, helper);
  await assert.rejects(macTool(tool, []), /tools\/mac\/draw-qr.*reinstall/i);
});

test('Remotion diagnostics strip the media capability, nested URLs and hidden fields while retaining frame context', async t => {
  const {setDesktopMediaOrigin} = await import('../server/paths.ts');
  const token = 'ab'.repeat(32);
  const origin = 'http://127.0.0.1:1234/' + token;
  setDesktopMediaOrigin(origin);
  const src = origin + '/media/demo/raw/test.mp4';
  const error = Object.assign(new Error(`Cannot decode ${src} via /proxy?src=${encodeURIComponent(src)}`, {
    cause: new Error(src),
  }), {frame: 123, details: src});
  const safe = redactRenderError(error);
  assert.equal(safe.frame, 123);
  assert.match(safe.message, /Cannot decode/);
  assert.ok(!safe.message.includes(token) && !safe.stack?.includes(token));
  assert.ok(!safe.cause && !JSON.stringify(safe).includes(token));
  assert.ok(!redactRenderError(src).message.includes(token));

  const {RenderInternals} = await import('@remotion/renderer');
  const log = t.mock.method(console, 'error', () => {});
  RenderInternals.Log.error({logLevel: 'error', indent: false, tag: encodeURIComponent(src)}, error);
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!log.mock.calls[0].arguments.join(' ').includes(token));
});

test('macOS helpers with stripped sources still dispatch by their individual executable names', async () => {
  const first = {...tool, source: ''};
  const second = {...first, name: 'read-picture'};
  await put(path.join(root, 'tools/mac/read-picture'), '#!/bin/sh\necho picture', 0o755);
  assert.deepEqual(await Promise.all([macTool(first, ['QR']), macTool(second, [])]), ['packaged QR', 'picture\n']);
});

test('staging refuses to write through a linked output directory', async t => {
  t.mock.method(console, 'error', () => {});
  const {buildMacTools} = await import('./buildMacTools.ts');
  const other = path.join(temp, 'unrelated');
  const linked = path.join(temp, 'linked');
  await mkdir(other);
  await symlink(other, linked);
  await assert.rejects(buildMacTools(linked), /unsafe.*output/i);
  assert.deepEqual(await readdir(other), []);
});
