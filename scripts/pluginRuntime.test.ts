import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runGraphicsWorker} from '../server/sceneCompiler.ts';
import {SceneError} from '../shared/scene.ts';

function run(source: string, signal?: AbortSignal): Promise<string> {
  return runGraphicsWorker('engine', JSON.stringify({source, input: {frames: 45}}), {signal});
}

test('scene engines run in fresh interpreters with just the supplied JSON', async () => {
  const source = 'input => ({frames: input.frames, runs: globalThis.n = (globalThis.n || 0) + 1})';
  for (let i = 0; i < 2; i++) assert.deepEqual(JSON.parse(await run(source)), {frames: 45, runs: 1});
  const names = ['process', 'require', 'fetch', 'WebAssembly', 'XMLHttpRequest', 'Deno', 'Bun', 'std', 'os'];
  assert.deepEqual(JSON.parse(await run('() => [' + names.map(name => 'typeof ' + name) + ']')),
    names.map(() => 'undefined'));
});

for (const [name, source] of Object.entries({
  'uncaught error': '() => {throw new Error("private details")}',
  'unbounded loop': '() => {for (;;) {}}',
  'unbounded memory': '() => "x".repeat(128*1024*1024)',
  'oversize result': '() => "x".repeat(128*1024)',
  'async result': 'async () => ({layers: []})',
  'undefined result': '() => undefined',
})) {
  test('the engine rejects ' + name + ' and a fresh call succeeds', async () => {
    await assert.rejects(run(source), error => error instanceof SceneError && !error.message.includes('private details'));
    assert.equal(await run('() => 42'), '42');
  });
}

test('cancelling engines in flight and in the queue frees all slots', async () => {
  const controller = new AbortController();
  const jobs = Array.from({length: 6}, () => run('() => {for (;;) {}}', controller.signal));
  const failures = jobs.map(job => assert.rejects(job, {name: 'AbortError'}));
  setTimeout(() => controller.abort(), 50);
  await Promise.all(failures);
  assert.equal(await run('() => true'), 'true');
});

test('rejects excess bytes before spawning and enforces an outer deadline', async () => {
  await assert.rejects(runGraphicsWorker('engine', 'é'.repeat(131073), {}), /256 KiB/);
  await assert.rejects(runGraphicsWorker('engine', JSON.stringify({source:'() => {for (;;) {}}', input:{}}),
    {timeoutMs:10}), /timed out/);
  assert.equal(await run('() => false'), 'false');
});
