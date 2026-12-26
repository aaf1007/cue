// A synthetic browser-era project, copied into a test library by Cue's real importer before Cue opens.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {serverEnvironment} from '../desktop/host.ts';
import {orderEdit} from '../shared/texts.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {startFixtureServer} from './desktopServerFixture.mjs';
import {stageCue} from './desktop-test.mjs';

// Written as browser Studio saves them. Its history also holds the current cut.
export async function writeBrowserProject(folder, {recording, src, edit, earlier, name}) {
  const documents = {
    'edit.json': orderEdit(edit),
    '.studio/history/edit-1700000000001.json': orderEdit(earlier),
    '.studio/history/edit-1700000000002.json': orderEdit(edit),
    '.studio/kept/cut-1700000000003.json': {name, edit: orderEdit(edit)},
  };
  for (const [file, data] of Object.entries(documents)) {
    await mkdir(path.dirname(path.join(folder, file)), {recursive: true});
    await writeFile(path.join(folder, file), JSON.stringify(data, null, 2) + '\n', {flag: 'wx'});
  }
  await mkdir(path.join(folder, 'raw'));
  await copyFile(recording, path.join(folder, src));
}

// Contents and identity, so a rewrite, replacement, link or permission change is noticed too.
export async function fingerprint(folder) {
  const found = {};
  for (const name of ['', ...await readdir(folder, {recursive: true})]) {
    const file = path.join(folder, name);
    const info = await lstat(file, {bigint: true});
    const sha = info.isFile() ? createHash('sha256').update(await readFile(file)).digest('hex') : null;
    found[name] = [info.ino, info.mode, info.nlink, info.mtimeNs, info.ctimeNs, sha].join(':');
  }
  return found;
}

// Use the very same utility bundle as the app we launch next. Stand in only for
// the folder picker's reply. Wait for the imported asset's own preview job.
async function importFixture(directory) {
  const api = await startFixtureServer({directory});
  const result = await api('/api/desktop/import', {method:'POST', body:{}});
  assert.match(result.projectId, /^import-[0-9a-f-]{36}$/);
  const deadline = Date.now() + 30000;
  for (;;) {
    const rows = await api('/api/desktop/projects/' + result.projectId + '/media');
    if (rows.length === 1 && rows[0].proxy && rows[0].thumb) break;
    assert.ok(Date.now() < deadline, 'Imported recording did not prepare its proxy and poster automatically');
    await delay(150);
  }
  await writeFile('verified-import.json', JSON.stringify(result), {flag:'wx'});
  process.parentPort.emit('message', {data:'shutdown'});
}

if (process.argv[1] === import.meta.filename && process.argv[2] === '--import-fixture') {
  try {
    await importFixture(process.argv[3]);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

export async function importIntoCue(root, folder, {staged}) {
  const bundle = path.resolve('dist/Cue-darwin-arm64/Cue.app/Contents');
  const runtime = staged ? process.execPath : path.join(bundle, 'MacOS/Cue');
  const env = serverEnvironment({
    root: staged ? await stageCue(root) : path.join(bundle, 'Resources/app'),
    storage: {repo: root, userData: path.join(root, 'userData')},
    env: {CUE_TEST_ROOT: root, TMPDIR: root, LANG: 'en_US.UTF-8'},
  });
  execFileSync(runtime, [import.meta.filename, '--import-fixture', folder],
    {cwd: root, env: {...env, ELECTRON_RUN_AS_NODE:'1'}, stdio:'inherit', timeout:60000});
  return JSON.parse(await readFile(path.join(root, 'verified-import.json'), 'utf8'));
}
