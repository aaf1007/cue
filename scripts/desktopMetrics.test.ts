import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {assertDisconnected, installedMiB, offlineLaunch, processTreeRss, sampleMemory} from './desktopMetrics.ts';

test('counts Cue, siblings under Cue and nested helpers even when children appear first', () => {
  const rows = '31 21 1024\n  11 1 8000\n21 10 300\n10 1 400\n 22 10 200\n';
  assert.deepEqual(processTreeRss(rows, 10), {rssKiB: 1924, processes: 4});
});

test('browser playback includes Studio and Chrome with their descendants counted once', () => {
  const rows = '1 0 300\n2 1 400\n3 0 150\n4 3 500\n5 4 25\n6 0 9000\n';
  assert.deepEqual(processTreeRss(rows, [1,3,5]), {rssKiB:1375, processes:5});
  for (const roots of [[], [3,7]]) assert.throws(() => processTreeRss(rows, roots), /root process/);
});

test('a vanished root is not a zero memory measurement', () => {
  assert.throws(() => processTreeRss('2 1 100\n', 1), /root process/);
});

test('samples live descendants and retains a peak after a helper exits', async () => {
  const proc = spawn(process.execPath, ['-e', `
    const child = require('node:child_process').spawn('/bin/sleep', ['30']);
    child.once('spawn', () => console.log('ready'));
    process.stdin.once('data', () => child.kill());
    child.once('exit', () => console.log('exited'));
    process.stdin.resume();
  `], {env: {}});
  try {
    await once(proc.stdout, 'data');
    const stop = sampleMemory(proc.pid!);
    proc.stdin.write('stop');
    await once(proc.stdout, 'data');
    await sleep(500);
    const result = stop();
    assert.equal(result.maxProcesses, 2);
    assert.ok(result.peakRssMiB > 0);
    assert.ok(result.samples >= 2);
  } finally {
    proc.stdin.end();
    proc.kill();
  }
});

test('reports allocated MiB without following linked files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cue-size-'));
  try {
    const app = path.join(root, 'Cue.app');
    mkdirSync(app);
    writeFileSync(path.join(app, 'sample'), Buffer.alloc(1024 ** 2, 1));
    const outside = path.join(root, 'outside');
    writeFileSync(outside, Buffer.alloc(1024 ** 2, 2));
    symlinkSync(outside, path.join(app, 'linked'));
    assert.ok(Math.abs(installedMiB(app) - 1) < 0.1);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const loopback = {address: '127.0.0.1', internal: true};
test('a loopback-only snapshot passes', async t => {
  t.mock.method(os, 'networkInterfaces', () => ({lo0: [loopback, {address: '::1', internal: true}]}));
  await assertDisconnected();
});

for (const address of ['192.0.2.1', '2001:db8::1', 'fe80::1']) {
  test(`fails closed with a non-loopback address (${address})`, async t => {
    t.mock.method(os, 'networkInterfaces', () => ({lo0: [loopback], en0: [{address, internal: false}]}));
    await assert.rejects(assertDisconnected(), /non-loopback/);
  });
}

test('fails closed without interface data', async t => {
  t.mock.method(os, 'networkInterfaces', () => ({}));
  await assert.rejects(assertDisconnected(), /loopback/);
});

test('sandbox permits loopback and denies outbound IP in a spawned helper', {skip: process.platform !== 'darwin'}, async () => {
  const probe = `
    import {verifyNetwork} from ${JSON.stringify(new URL('./desktopMetrics.ts', import.meta.url))};
    await verifyNetwork();
  `;
  const {command, args} = await offlineLaunch(process.execPath, ['-e', `
    require('node:child_process').execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(probe)}]);
  `]);
  execFileSync(command, args, {env: {}, timeout: 10000});
});

test('a blanket UDP failure cannot stand in for a destination check', {skip: process.platform !== 'darwin'}, () => {
  const tcpOnly = `(version 1)(allow default)(deny network*)
    (allow network-bind network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote tcp "localhost:*"))`;
  const check = `
    import assert from 'node:assert/strict';
    import {verifyNetwork} from ${JSON.stringify(new URL('./desktopMetrics.ts', import.meta.url))};
    await assert.rejects(verifyNetwork(), {code: 'EPERM'});
  `;
  execFileSync('/usr/bin/sandbox-exec', ['-p', tcpOnly, process.execPath, '--input-type=module', '-e', check],
    {env: {}, timeout: 10000});
});
