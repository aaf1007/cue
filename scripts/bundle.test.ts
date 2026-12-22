// The real server/bundle.ts and its worker, copied into a temporary Studio folder with a stand-in for
// @remotion/bundler. No webpack, browser or installed packages.
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, beforeEach, test} from 'node:test';
import {setImmediate as nextLoop} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import type {Worker} from 'node:worker_threads';

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'cue-bundle-')));
after(() => rmSync(temp, {recursive: true, force: true}));
const studio = path.join(temp, 'studio');
const cache = path.join(temp, 'cache');
const gate = path.join(temp, 'gate');
const entryPoint = path.join(studio, 'remotion/index.ts');
const bundler = path.join(studio, 'node_modules/@remotion/bundler');
for (const dir of ['server', 'remotion', 'shared']) mkdirSync(path.join(studio, dir), {recursive: true});
mkdirSync(bundler, {recursive: true});
for (const name of ['package.json', 'server/bundle.ts', 'server/bundleWorker.ts']) {
  copyFileSync(new URL('../' + name, import.meta.url), path.join(studio, name));
}
writeFileSync(entryPoint, '');
writeFileSync(path.join(bundler, 'package.json'), JSON.stringify({version: '1.0.0', type: 'module', exports: './index.js'}));
// Like webpack it blocks its thread, here until the gate file exists. It also leaves a timer running.
writeFileSync(path.join(bundler, 'index.js'), `
import fs from 'node:fs';
import path from 'node:path';
import {isMainThread} from 'node:worker_threads';
if (isMainThread) throw new Error('The bundler was loaded on the main thread.');
export async function bundle({entryPoint, outDir, enableCaching}) {
  const {BUILD_GATE: gate, BUILD_FAILURE: failure} = process.env;
  while (gate && !fs.existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  setInterval(() => {}, 1000);
  fs.mkdirSync(outDir, {recursive: true});
  fs.writeFileSync(path.join(outDir, 'bundle.js'), '');
  if (failure === 'error') throw new Error('Module not found: ./Missing');
  if (failure === 'exit') process.exit(3);
  fs.writeFileSync(path.join(outDir, 'index.html'), JSON.stringify({entryPoint, enableCaching}));
}
`);

process.env.TMPDIR = cache; // where bundle.ts keeps its bundles
const {bundleDir, cachedBundle}: typeof import('../server/bundle.ts') =
  await import(pathToFileURL(path.join(studio, 'server/bundle.ts')).href);
const workers: Worker[] = [];
process.on('worker', worker => { workers.push(worker); });
const ended = (worker: Worker): boolean => worker.threadId === -1;

beforeEach(() => {
  rmSync(cache, {recursive: true, force: true});
  mkdirSync(cache);
  delete process.env.BUILD_GATE;
  delete process.env.BUILD_FAILURE;
  workers.length = 0;
});

test('simultaneous cold requests share one worker while the event loop stays free', async () => {
  process.env.BUILD_GATE = gate;
  const requests = [cachedBundle(studio), cachedBundle(studio)];
  await nextLoop();
  writeFileSync(gate, ''); // the build can't finish without this, so it isn't holding this thread
  const [dir, shared] = await Promise.all(requests);
  assert.equal(dir, bundleDir(studio));
  assert.equal(shared, dir);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'index.html'), 'utf8')), {entryPoint, enableCaching: false});
  assert.deepEqual(readdirSync(cache), [path.basename(dir)]);
  assert.equal(workers.length, 1);
  assert.ok(workers.every(ended));
});

test('a finished bundle is reused without a worker', async () => {
  const dir = await cachedBundle(studio);
  assert.equal(workers.length, 1);
  assert.equal(await cachedBundle(studio), dir);
  await nextLoop(); // Node announces a new worker on the next tick
  assert.equal(workers.length, 1);
});

for (const [failure, message] of [['error', /Module not found: \.\/Missing/], ['exit', /exit code 3/]] as const) {
  test(`a build that fails with an ${failure} rejects every caller, cleans up and can be retried`, async () => {
    process.env.BUILD_FAILURE = failure;
    await Promise.all([1, 2].map(() => assert.rejects(cachedBundle(studio), message)));
    assert.deepEqual(readdirSync(cache), []);
    assert.equal(workers.length, 1);
    assert.ok(workers.every(ended));
    delete process.env.BUILD_FAILURE;
    assert.equal(await cachedBundle(studio), bundleDir(studio));
    assert.equal(workers.length, 2);
    assert.ok(workers.every(ended));
  });
}
