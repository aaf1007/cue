import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {lstatSync} from 'node:fs';
import {connect, createServer} from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const RSS_LIMITS = 'Sampled sum of root and descendant RSS. Shared pages can count more than once. ' +
  'Short peaks, reparented processes and work in OS services can be missed.';

type Snapshot = {rssKiB: number; processes: number};
type Measurement = {
  peakRssMiB: number; processesAtPeak: number; maxProcesses: number;
  samples: number; durationMs: number; intervalMs: number;
};

type Roots = number | readonly number[];

export function processTreeRss(rows: string, root: Roots): Snapshot {
  const sizes = new Map<number, number>();
  const children = new Map<number, number[]>();
  for (const line of rows.trim().split('\n')) {
    const [pid, parent, rss] = line.trim().split(/\s+/).map(Number);
    if (![pid, parent, rss].every(Number.isSafeInteger)) throw new Error('Invalid ps memory sample');
    sizes.set(pid, rss);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(pid);
  }
  const tree = new Set(typeof root === 'number' ? [root] : root);
  if (!tree.size || [...tree].some(pid => !sizes.has(pid))) throw new Error('Cue root process missing from memory sample');
  let rssKiB = 0;
  for (const pid of tree) {
    rssKiB += sizes.get(pid)!;
    for (const child of children.get(pid) ?? []) tree.add(child);
  }
  return {rssKiB, processes: tree.size};
}

export function sampleMemory(pid: Roots): () => Measurement {
  const intervalMs = 250;
  const start = performance.now();
  let samples = 0;
  let maxProcesses = 0;
  let peak: Snapshot = {rssKiB: 0, processes: 0};
  const sample = (): void => {
    // One snapshot per tick. Never request command lines, arguments or environments.
    const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss='], {encoding: 'utf8', timeout: 3000});
    const current = processTreeRss(rows, pid);
    if (!samples || current.rssKiB > peak.rssKiB) peak = current;
    maxProcesses = Math.max(maxProcesses, current.processes);
    samples++;
  };
  sample();
  let failure: unknown;
  const timer = setInterval(() => {
    try {
      sample();
    } catch (error) {
      failure = error;
      clearInterval(timer);
    }
  }, intervalMs).unref();
  return () => {
    clearInterval(timer);
    if (failure) throw failure;
    return {
      peakRssMiB: peak.rssKiB / 1024, processesAtPeak: peak.processes, maxProcesses,
      samples, intervalMs, durationMs: Math.round(performance.now() - start),
    };
  };
}

// Allocated blocks for this directory. APFS clones can share physical blocks.
export function installedMiB(dir: string): number {
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected an installed app directory');
  const usage = execFileSync('/usr/bin/du', ['-sk', path.resolve(dir)], {encoding: 'utf8'});
  const size = Number(usage.split(/\s+/)[0]);
  if (!Number.isSafeInteger(size)) throw new Error('Invalid installed size');
  return size / 1024;
}

// Electron's own sandbox cannot initialize under sandbox-exec. Check both ends of
// the UI run, without changing network settings or attempting any external request.
export async function assertDisconnected(): Promise<void> {
  const addresses = Object.values(os.networkInterfaces()).flat();
  if (!addresses.length || addresses.some(entry => !entry?.internal ||
      !(entry.address === '::1' || entry.address.startsWith('127.')))) {
    throw new Error('Offline check requires only loopback addresses. Disconnect non-loopback interfaces, including VPNs and link-local adapters.');
  }
}

// A test of direct outbound IP. Loopback services can relay requests and
// system IPC is outside this check. Do not treat it as an air gap.
const profile = `(version 1)
(allow default)
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`;

// UDP connect selects a peer without sending a datagram.
async function selectPeer(host: string): Promise<void> {
  const socket = createSocket(host.includes(':') ? 'udp6' : 'udp4');
  try {
    socket.connect(9, host);
    await once(socket, 'connect');
  } finally {
    socket.close();
  }
}

export async function verifyNetwork(): Promise<void> {
  const server = createServer(socket => socket.end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test listener');
    const client = connect(address.port, '127.0.0.1');
    await once(client, 'end');
  } finally {
    server.close();
  }

  // Require working local sockets and explicit policy denials, not routing errors.
  await selectPeer('127.0.0.1');
  await selectPeer('::1');
  for (const host of ['192.0.2.1', '2001:db8::1', '::ffff:192.0.2.1']) {
    await assert.rejects(selectPeer(host), {code: 'EPERM'}, 'Expected sandbox denial for ' + host);
  }
}

// For the standalone export worker only. Fail before launch if the local
// sandbox is missing or the profile does not enforce the expected policy.
export async function offlineLaunch(program: string, args: string[]): Promise<{command: string; args: string[]}> {
  if (process.platform !== 'darwin') throw new Error('Offline export check requires macOS');
  const command = '/usr/bin/sandbox-exec';
  const probe = `import {verifyNetwork} from ${JSON.stringify(import.meta.url)}; await verifyNetwork();`;
  execFileSync(command, ['-p', profile, process.execPath, '--input-type=module', '-e', probe], {env: {}, timeout: 10000});
  return {command, args: ['-p', profile, program, ...args]};
}
