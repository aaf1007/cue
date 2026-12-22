// Edit saves over HTTP against a real server on a private port and a synthetic library.
import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {after, before, test} from 'node:test';
import type {EditDoc} from '../shared/types.ts';

const root = path.resolve(import.meta.dirname, '..');
const library = await mkdtemp(path.join(os.tmpdir(), 'cue-saves-'));
const probe = net.createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const {port} = probe.address() as net.AddressInfo;
await new Promise(resolve => probe.close(resolve));
assert.notEqual(port, 4317);
const base = `http://127.0.0.1:${port}`;

let server: ChildProcess | undefined;
let stopped: Promise<unknown> | undefined;

before(async () => {
  server = spawn(process.execPath, ['server/index.ts'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      STUDIO_PORT: String(port),
      STUDIO_REPO: library,
      STUDIO_STATE: path.join(library, '.state'),
      STUDIO_TIMELINE_CACHE: path.join(library, '.state', 'timeline-media'),
      STUDIO_CHAT_STUB: '1',
    },
  });
  stopped = once(server, 'exit');
  // Wait for this server's own startup line before any write. Vite may log first.
  const expected = `Studio running at http://127.0.0.1:${port}`;
  const lines = createInterface({input: server.stdout!, signal: AbortSignal.timeout(30000)});
  for await (const line of lines) {
    if (line === expected) return;
  }
  throw new Error('Test server did not report its expected port within 30 seconds');
});

after(async () => {
  server?.kill();
  await stopped;
  await rm(library, {recursive: true, force: true, maxRetries: 3});
});

type Reply<T> = {status: number; body: T};
async function call<T = unknown>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
  const response = await fetch(base + url, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, body: (await response.json()) as T};
}

type Hash = {hash: string};
const projectDir = (name: string): string => path.join(library, 'videos', name);
const historyDir = (name: string): string => path.join(projectDir(name), '.studio', 'history');
const snapshots = async (name: string): Promise<string[]> =>
  (await readdir(historyDir(name))).filter(file => /^edit-\d{13}\.json$/.test(file));

async function openProject(name: string): Promise<{edit: EditDoc; hash: string}> {
  await call('POST', '/api/projects', {name});
  const {body} = await call<{edit: EditDoc; hash: string}>('GET', `/api/project/${name}`);
  return body;
}

const withNotes = (edit: EditDoc, notes: string): EditDoc => ({...edit, notes});
const save = (name: string, edit: EditDoc, baseHash?: string): Promise<Reply<Hash & {error?: string}>> =>
  call(
    'PUT', `/api/project/${name}/edit`, edit,
    baseHash === undefined ? {} : {'X-Base-Hash': baseHash},
  );
const currentHash = async (name: string): Promise<string> => (await call<Hash>('GET', `/api/project/${name}/hash`)).body.hash;
const onDisk = async (name: string): Promise<EditDoc> => JSON.parse(await readFile(path.join(projectDir(name), 'edit.json'), 'utf8'));

// Every saved version's note text, read from disk. Compared as a set: the file watcher adds its own
// snapshots of the same texts after a debounce, so counts and order are not part of the contract.
async function historyNotes(name: string): Promise<Set<string>> {
  const notes = new Set<string>();
  for (const file of await snapshots(name)) {
    const edit = JSON.parse(await readFile(path.join(historyDir(name), file), 'utf8')) as EditDoc;
    notes.add(edit.notes ?? '');
  }
  return notes;
}

test('competing writes on one base: exactly one wins, every loser gets the winner\'s hash', async () => {
  const name = 'competing';
  const opened = await openProject(name);
  const bodies = ['one', 'two', 'three', 'four'].map(text => withNotes(opened.edit, text));
  const replies = await Promise.all(bodies.map(body => save(name, body, opened.hash)));
  const winners = replies.filter(reply => reply.status === 200);
  const losers = replies.filter(reply => reply.status === 409);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, bodies.length - 1);
  const winnerHash = winners[0].body.hash;
  for (const loser of losers) assert.equal(loser.body.hash, winnerHash);
  assert.equal(await currentHash(name), winnerHash);
  const saved = (await onDisk(name)).notes;
  assert.equal(saved, bodies[replies.indexOf(winners[0])].notes, 'disk holds the winner’s edit');
  // The displaced cut is archived before the response; a loser's text never reached disk or history.
  const history = await historyNotes(name);
  assert.ok(history.has(''), 'the cut before the first edit is kept');
  for (const body of bodies) if (body.notes !== saved) assert.ok(!history.has(body.notes!));
});

test('an exact retry on a stale base is a no-op success and adds no new text to history', async () => {
  const name = 'retry';
  const opened = await openProject(name);
  const edit = withNotes(opened.edit, 'kept');
  const first = await save(name, edit, opened.hash);
  assert.equal(first.status, 200);
  const before = await historyNotes(name);
  const retry = await save(name, edit, opened.hash);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.hash, first.body.hash);
  assert.equal(await currentHash(name), first.body.hash);
  const after = await historyNotes(name);
  for (const note of after) assert.ok(before.has(note) || note === 'kept', `unexpected history text ${note}`);
});

test('a late retry of an older body is refused and never rolls back newer work', async () => {
  const name = 'late';
  const opened = await openProject(name);
  const first = withNotes(opened.edit, 'first');
  const second = withNotes(opened.edit, 'second');
  const a = await save(name, first, opened.hash);
  const b = await save(name, second, a.body.hash);
  assert.equal(b.status, 200);
  const late = await save(name, first, opened.hash);
  assert.equal(late.status, 409);
  assert.equal(late.body.hash, b.body.hash);
  assert.equal((await onDisk(name)).notes, 'second');
});

test('a stale save is refused without touching disk and succeeds once it is based on the returned hash', async () => {
  const name = 'stale';
  const opened = await openProject(name);
  const elsewhere = await save(name, withNotes(opened.edit, 'written elsewhere'));
  assert.equal(elsewhere.status, 200);
  const mine = withNotes(opened.edit, 'mine');
  const refused = await save(name, mine, opened.hash);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.hash, elsewhere.body.hash);
  assert.equal((await onDisk(name)).notes, 'written elsewhere');
  const rebased = await save(name, mine, refused.body.hash);
  assert.equal(rebased.status, 200);
  assert.equal((await onDisk(name)).notes, 'mine');
});

test('a save without a base overwrites and keeps the displaced cut in history', async () => {
  const name = 'overwrite';
  const opened = await openProject(name);
  await save(name, withNotes(opened.edit, 'displaced'), opened.hash);
  const forced = await save(name, withNotes(opened.edit, 'forced'));
  assert.equal(forced.status, 200);
  assert.equal((await onDisk(name)).notes, 'forced');
  assert.ok((await historyNotes(name)).has('displaced'));
});

test('restoring a saved version is a save on the current hash and the replaced cut stays recoverable', async () => {
  const name = 'restore';
  const opened = await openProject(name);
  const original = withNotes(opened.edit, 'original');
  const a = await save(name, original, opened.hash);
  const b = await save(name, withNotes(opened.edit, 'later'), a.body.hash);
  assert.equal(b.status, 200);
  const stamp = await findStamp(name, 'original');
  const fetched = await call<EditDoc>('GET', `/api/project/${name}/versions/${stamp}`);
  assert.equal(fetched.status, 200);
  const restored = await save(name, fetched.body, b.body.hash);
  assert.equal(restored.status, 200);
  assert.equal((await onDisk(name)).notes, 'original');
  assert.ok((await historyNotes(name)).has('later'));
});

async function findStamp(name: string, note: string): Promise<string> {
  for (const file of await snapshots(name)) {
    const edit = JSON.parse(await readFile(path.join(historyDir(name), file), 'utf8')) as EditDoc;
    if (edit.notes === note) return file.slice(5, -5);
  }
  throw new Error(`no saved version with notes ${note}`);
}

test('a saved version previewed before a competing edit cannot replace that edit', async () => {
  const name = 'stale-restore';
  const opened = await openProject(name);
  const preview = await save(name, withNotes(opened.edit, 'previewing'), opened.hash);
  const stamp = await findStamp(name, '');
  const version = await call<EditDoc>('GET', `/api/project/${name}/versions/${stamp}`);
  assert.equal(version.status, 200);
  const other = await save(name, withNotes(opened.edit, 'finished elsewhere'), preview.body.hash);
  assert.equal(other.status, 200);
  const refused = await save(name, version.body, preview.body.hash);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.hash, other.body.hash);
  assert.equal((await onDisk(name)).notes, 'finished elsewhere');
});

test('history keeps the newest 60 versions and drops the oldest on each save', async () => {
  const name = 'retention';
  await mkdir(historyDir(name), {recursive: true});
  const opened = await openProject(name);
  const seedStart = 1_600_000_000_000;
  for (let i = 0; i < 60; i++) {
    await writeFile(path.join(historyDir(name), `edit-${seedStart + i}.json`), JSON.stringify(withNotes(opened.edit, `seed ${i}`)));
  }
  const saved = await save(name, withNotes(opened.edit, 'new'), opened.hash);
  assert.equal(saved.status, 200);
  const files = await snapshots(name);
  assert.equal(files.length, 60);
  assert.ok(!files.includes(`edit-${seedStart}.json`), 'the oldest seed is pruned');
  assert.ok(files.includes(`edit-${seedStart + 59}.json`), 'the newest seed is kept');
  assert.ok((await historyNotes(name)).has(''), 'the cut replaced by the save is kept');
});

test('a first save into a project with no edit.json is based on the empty hash', async () => {
  const name = 'fresh';
  await mkdir(path.join(projectDir(name), 'raw'), {recursive: true});
  const {body} = await call<{hash: string}>('GET', `/api/project/${name}/hash`);
  assert.equal(body.hash, '');
  const opened = await call<{edit: EditDoc}>('GET', `/api/project/${name}`);
  const first = await save(name, withNotes(opened.body.edit, 'born'), '');
  assert.equal(first.status, 200);
  assert.equal((await onDisk(name)).notes, 'born');
});
