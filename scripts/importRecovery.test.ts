import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, describe, test} from 'node:test';
import type {ImportRecovery} from '../shared/desktopMigration.ts';

// Each case kills a real process partway through an import, then opens the library in a new one. The record loses
// whatever wasn't flushed, as in a power cut.
const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-import-recovery-')));
after(() => fs.rm(base, {recursive: true, force: true}));

const server = new URL('../server/', import.meta.url).href;
const child = `
import fs from 'node:fs/promises';
import {statSync, truncateSync} from 'node:fs';
const {CASE, LATE} = process.env;
const [mode, project] = process.argv.slice(1);
// A power cut keeps only what was flushed. Drop the lines of the record that weren't.
const flushed = new Map();
const openFile = fs.open;
fs.open = async (...args) => {
  const handle = await openFile(...args);
  const file = String(args[0]);
  if (args[1] !== 'ax' || !file.endsWith('.log')) return handle;
  flushed.set(file, 0);
  if (CASE.startsWith('journal full')) {
    const append = handle.appendFile.bind(handle);
    handle.appendFile = async line => {
      if (!line.includes('"kind":"writing"') || !line.includes('"ino":')) return append(line);
      if (CASE.endsWith('partial')) await append(line.slice(0, 16));
      throw Object.assign(new Error('Disk full'), {code:'ENOSPC'});
    };
  }
  const sync = handle.sync.bind(handle);
  handle.sync = async () => { await sync(); flushed.set(file, statSync(file).size); };
  return handle;
};
const stop = () => {
  for (const [file, size] of flushed) truncateSync(file, size);
  process.kill(process.pid, CASE === 'still running' ? 'SIGSTOP' : 'SIGKILL');
};
const now = Date.now;
if (LATE) Date.now = () => now() - 60000; // as if whatever is on the disk had changed a minute later
const after = (name, matches) => {
  const real = fs[name];
  fs[name] = async (...args) => { const result = await real(...args); if (matches(...args.map(String))) stop(); return result; };
};
const points = {
  'stage created': () => after('mkdir', file => /\\/\\.import-[a-f0-9]+$/.test(file)),
  'folder created': () => after('mkdir', file => file.endsWith('/history')),
  'file created': () => after('open', (file, flags) => /\\.import-.*edit\\.json$/.test(file) && flags === 'wx'),
  'halfway through a file': () => {
    const open = fs.open;
    fs.open = async (...args) => {
      const handle = await open(...args);
      if (!/\\.import-.*edit\\.json$/.test(String(args[0])) || args[1] !== 'wx') return handle;
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async chunk => { await write(chunk); stop(); };
      return handle;
    };
  },
  'file written but not recorded': () => after('utimes', file => file.endsWith('/edit.json')),
  'stage marked': () => after('writeFile', file => file.endsWith('/.importing')),
  'renamed into place': () => after('rename', (from, to) => /\\/import-[a-f0-9-]{36}$/.test(to)),
  'mask ledger half saved': () => after('open', file => /protection\\.json\\.[a-f0-9-]+\\.tmp$/.test(file)),
  'mask ledger saved': () => after('rename', (from, to) => to.endsWith('/protection.json')),
  'manifest half saved': () => after('writeFile', file => /library\\.json\\.[a-f0-9-]+$/.test(file)),
  'manifest saved': () => after('rename', (from, to) => to.endsWith('/library.json')),
  'marker removed': () => after('unlink', file => file.endsWith('/.importing')),
  'cleanup started': () => { let count = 0; after('unlink', () => ++count === 1); },
};
points['still running'] = points['stage marked'];
points[CASE]?.();
if (mode === 'import') {
  try {
    await (await import('${server}desktopMigration.ts')).importBrowserProject(project);
  } catch (error) {
    if (!CASE.startsWith('journal full')) throw error;
    console.log(error.message);
  }
}
else {
  const {recoverInterruptedImports} = await import('${server}importRecovery.ts');
  const {initializeDesktopLibrary, desktopLibrary} = await import('${server}desktopLibrary.ts');
  const recovery = await recoverInterruptedImports();
  await initializeDesktopLibrary();
  console.log(JSON.stringify({recovery, projects: (await desktopLibrary()).projects.map(item => item.id)}));
}
`;

type Sandbox = {root: string; videos: string; journals: string; project: string};
type Opened = {recovery: ImportRecovery; projects: string[]};

function start({root, project}: Sandbox, mode: 'import' | 'open', at = '', late = false): ChildProcess {
  return spawn(process.execPath, ['--input-type=module', '-e', child, mode, project], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env, NODE_TEST_CONTEXT: '', CASE: at, LATE: late ? '1' : '',
      STUDIO_REPO: path.join(root, 'desktop'), STUDIO_STATE: path.join(root, 'state'), CUE_DESKTOP_ROOT: path.join(root, 'app'),
    },
  });
}

async function finished(process: ChildProcess): Promise<{output: string; signal: string | null; code: number | null}> {
  let output = '';
  process.stdout!.on('data', chunk => { output += chunk; });
  return new Promise(resolve => process.once('close', (code, signal) => resolve({output, signal, code})));
}

async function crash(sandbox: Sandbox, at: string, late = false): Promise<void> {
  assert.equal((await finished(start(sandbox, 'import', at, late))).signal, 'SIGKILL', at);
}

async function open(sandbox: Sandbox): Promise<Opened> {
  const {output, code} = await finished(start(sandbox, 'open'));
  assert.equal(code, 0);
  assert.ok(!output.includes(sandbox.root), output);
  return JSON.parse(output);
}

const blank = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []};
// Its only recording is long gone, so there is a mask to save and no footage to check.
const masked = {...blank, clips: [{id: 'a', src: 'raw/gone.mov', in: 0, out: 1, blur: [{x: 0, y: 0, w: 0.5, h: 0.5}]}]};
const history = '.studio/history/edit-1700000000001.json';

async function sandbox(): Promise<Sandbox> {
  const root = await fs.mkdtemp(path.join(base, 'case-'));
  const result = {root, videos: path.join(root, 'desktop/videos'), journals: path.join(root, 'state/imports'), project: path.join(root, 'Interview')};
  await fs.mkdir(path.join(result.videos, 'mine'), {recursive: true});
  await fs.writeFile(path.join(result.videos, 'mine/edit.json'), JSON.stringify(blank));
  await fs.mkdir(path.join(result.project, '.studio/history'), {recursive: true});
  await fs.writeFile(path.join(result.project, 'edit.json'), JSON.stringify({...blank, notes: 'n'.repeat(2_500_000)}));
  await fs.writeFile(path.join(result.project, history), JSON.stringify(masked));
  return result;
}

// Names, contents and identities, so that neither a rewrite nor a replacement goes unnoticed.
async function contents(folder: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await fs.readdir(folder, {recursive: true, withFileTypes: true})) {
    const file = path.join(entry.parentPath, entry.name);
    const {ino} = await fs.lstat(file);
    found[path.relative(folder, file)] = ino + ':' + (entry.isFile() ? (await fs.readFile(file)).toString('base64') : entry.isSymbolicLink() ? 'link' : 'folder');
  }
  return found;
}

async function unfinished({videos}: Sandbox): Promise<string> {
  const [name, ...others] = (await fs.readdir(videos)).filter(item => item !== 'mine');
  assert.ok(name && !others.length);
  return path.join(videos, name);
}

for (const fault of ['journal full', 'journal full partial']) {
  test(fault + ' cleans up the current copy before relaunch', async () => {
    const env = await sandbox();
    const original = await contents(env.project);
    const previous = await contents(env.videos);
    const {code, output} = await finished(start(env, 'import', fault));
    assert.equal(code, 0);
    assert.match(output, /ran out of space/);
    assert.doesNotMatch(output, /unfinished|couldn’t safely remove/);
    assert.deepEqual(await fs.readdir(env.journals), []);
    assert.deepEqual(await contents(env.videos), previous);
    assert.deepEqual(await contents(env.project), original);
  });
}

describe('after a crash', {concurrency: 3}, () => {
  for (const at of [
    'stage created', 'folder created', 'file created', 'halfway through a file', 'file written but not recorded', 'stage marked',
    'renamed into place', 'mask ledger half saved', 'mask ledger saved', 'manifest half saved',
  ]) {
    test('removes the whole copy, and only that: ' + at, async () => {
      const box = await sandbox();
      const [mine, original] = [await contents(path.join(box.videos, 'mine')), await contents(box.project)];
      await crash(box, at);
      await unfinished(box);
      const {recovery, projects} = await open(box);
      assert.deepEqual([recovery.removed.length, recovery.finished, recovery.left], [1, [], []]);
      assert.deepEqual(projects, ['mine']);
      assert.deepEqual([await fs.readdir(box.videos), await fs.readdir(box.journals)], [['mine'], []]);
      assert.deepEqual([await contents(path.join(box.videos, 'mine')), await contents(box.project)], [mine, original]);
      assert.deepEqual((await open(box)).recovery, {removed: [], finished: [], left: []});
    });
  }

  test('finishes an import whose manifest was saved, and never removes it', async () => {
    const box = await sandbox();
    await crash(box, 'manifest saved');
    const folder = await unfinished(box);
    const before = await contents(folder);
    const {recovery, projects} = await open(box);
    const id = path.basename(folder);
    assert.deepEqual(recovery, {removed: [], finished: [id], left: []});
    assert.ok(projects.includes(id));
    delete before['.importing'];
    assert.deepEqual(await contents(folder), before);
  });

  test('leaves a finished import and later work in it alone, although its record was left behind', async () => {
    const box = await sandbox();
    await crash(box, 'marker removed');
    const folder = await unfinished(box);
    await fs.writeFile(path.join(folder, 'edit.json'), JSON.stringify({...blank, notes: 'Later work'}));
    const before = await contents(folder);
    const {recovery, projects} = await open(box);
    assert.deepEqual(recovery, {removed: [], finished: [], left: []});
    assert.ok(projects.includes(path.basename(folder)));
    assert.deepEqual(await contents(folder), before);
    assert.deepEqual(await fs.readdir(box.journals), []);
  });

  test('continues a cleanup that was itself interrupted', async () => {
    const box = await sandbox();
    await crash(box, 'renamed into place');
    assert.equal((await finished(start(box, 'open', 'cleanup started'))).signal, 'SIGKILL');
    assert.match(path.basename(await unfinished(box)), /^\.import-/);
    assert.equal((await open(box)).recovery.removed.length, 1);
    assert.deepEqual(await fs.readdir(box.videos), ['mine']);
  });

  test('waits for an import that is still running', async () => {
    const box = await sandbox();
    const running = start(box, 'import', 'still running');
    const closed = finished(running);
    try {
      while (!(await fs.readdir(box.videos)).some(name => name.startsWith('.import-')) ||
        !await fs.stat(path.join(await unfinished(box), '.importing')).catch(() => null)) await new Promise(resolve => setTimeout(resolve, 50));
      const {recovery} = await open(box);
      assert.deepEqual([recovery.removed, recovery.left.length], [[], 1]);
      assert.match(recovery.left[0].message, /still running/);
    } finally {
      running.kill('SIGKILL');
    }
    await closed;
    assert.equal((await open(box)).recovery.removed.length, 1);
  });

  type Change = (folder: string, box: Sandbox) => Promise<unknown>;
  const journalOf = async ({journals}: Sandbox): Promise<string> => path.join(journals, (await fs.readdir(journals))[0]);
  const changes: Record<string, {expected: RegExp; change: Change; at?: string; late?: boolean}> = {
    'a file was added': {expected: /notes\.txt.*isn’t part/, change: folder => fs.writeFile(path.join(folder, 'notes.txt'), 'mine')},
    'a file was added under a name Cue uses': {
      expected: /1700000000009.*isn’t part/, change: folder => fs.writeFile(path.join(folder, '.studio/history/edit-1700000000009.json'), JSON.stringify(blank)),
    },
    'a folder was added': {expected: /raw.*isn’t part/, change: folder => fs.mkdir(path.join(folder, 'raw'))},
    'a manifest Cue didn’t write was added': {
      expected: /library\.json.*changed/, change: folder => fs.writeFile(path.join(folder, '.studio/library.json'), '{"version":1}'),
    },
    'a copy was edited': {
      expected: /edit\.json.*changed/, change: async folder => {
        const file = path.join(folder, 'edit.json');
        const [text, {atime, mtime}] = [await fs.readFile(file, 'utf8'), await fs.stat(file)];
        await fs.writeFile(file, text.replace('nn', 'my')); // the same size
        await fs.utimes(file, atime, mtime);
      },
    },
    'a copy was replaced by a link': {
      expected: /edit\.json.*changed/, change: async (folder, {project}) => {
        await fs.unlink(path.join(folder, 'edit.json'));
        await fs.symlink(path.join(project, 'edit.json'), path.join(folder, 'edit.json'));
      },
    },
    'a copy is shared with another file': {
      expected: /edit\.json.*changed/, change: (folder, {root}) => fs.link(path.join(folder, 'edit.json'), path.join(root, 'kept.json')),
    },
    'a folder inside was replaced': {
      expected: /history.*changed/, change: async (folder, {root}) => {
        await fs.rename(path.join(folder, '.studio/history'), path.join(root, 'moved'));
        await fs.mkdir(path.join(folder, '.studio/history'));
      },
    },
    'the whole folder was replaced': {
      expected: /it was changed/, change: async (folder, {root}) => {
        await fs.rename(folder, path.join(root, 'moved'));
        await fs.cp(path.join(root, 'moved'), folder, {recursive: true, preserveTimestamps: true});
      },
    },
    'the whole folder is now a link': {
      expected: /can’t confirm|it .*(?:changed|isn’t part)/, change: async (folder, {root}) => {
        await fs.rename(folder, path.join(root, 'moved'));
        await fs.symlink(path.join(root, 'moved'), folder);
      },
    },
    'its record is gone': {expected: /can’t confirm/, change: async (_, box) => fs.unlink(await journalOf(box))},
    'its record was altered': {
      expected: /isn’t part|changed/, change: async (_, box) => {
        const file = await journalOf(box);
        const lines = (await fs.readFile(file, 'utf8')).split('\n');
        lines[5] = lines[5].replace(/"path"/, '"Path"');
        await fs.writeFile(file, lines.join('\n'));
      },
    },
    'other accounts could write its record': {expected: /can’t confirm/, change: async (_, box) => fs.chmod(await journalOf(box), 0o666)},
    'its record is a link': {
      expected: /can’t confirm/, change: async (_, box) => {
        const file = await journalOf(box);
        await fs.rename(file, path.join(box.root, 'record'));
        await fs.symlink(path.join(box.root, 'record'), file);
      },
    },
    'an unfinished file changed after Cue stopped': {
      expected: /edit\.json.*changed/, at: 'halfway through a file', late: true, change: async () => {},
    },
    'an unfinished file grew past its original': {
      expected: /edit\.json.*changed/, at: 'halfway through a file', change: folder => fs.appendFile(path.join(folder, 'edit.json'), 'm'.repeat(2_000_000)),
    },
  };
  for (const at of ['stage marked', 'renamed into place']) {
    for (const [name, {expected, change, at: own, late}] of Object.entries(changes)) {
      if (own && at !== 'stage marked') continue;
      test(`leaves everything and says why when ${name} (${own ?? at})`, async () => {
        const box = await sandbox();
        await crash(box, own ?? at, late);
        const folder = await unfinished(box);
        await change(folder, box);
        const before = await contents(box.root);
        const {recovery, projects} = await open(box);
        assert.deepEqual([recovery.removed, recovery.finished, recovery.left.map(item => item.name)], [[], [], [path.basename(folder)]]);
        assert.match(recovery.left[0].message, expected);
        assert.deepEqual(projects, ['mine']);
        assert.deepEqual(await contents(box.root), before);
      });
    }
  }
});
