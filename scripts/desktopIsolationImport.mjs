// A synthetic browser-era project, copied into a test library by Cue's real importer before Cue opens.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {serverEnvironment} from '../desktop/host.ts';
import {orderEdit} from '../shared/texts.ts';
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

const server = file => JSON.stringify(new URL('../server/' + file, import.meta.url).href);
const child = `
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
const root = process.env.CUE_TEST_ROOT;
assert.equal(await readFile(path.join(root, '.cue-test-root'), 'utf8'), 'isolated\\n');
const {DESKTOP, STATE, VIDEOS} = await import(${server('paths.ts')});
assert.deepEqual([DESKTOP, VIDEOS, STATE], [true, path.join(root, 'videos'), path.join(root, 'userData/state')]);
await mkdir(VIDEOS);
const {importBrowserProject} = await import(${server('desktopMigration.ts')});
console.log(JSON.stringify(await importBrowserProject(process.argv[1])));
`;

// Cue's paths are fixed once its modules load. A separate process gets the ones the app will use,
// and nothing else from this one's environment.
export async function importIntoCue(root, folder) {
  const env = serverEnvironment({
    root: await stageCue(root),
    storage: {repo: root, userData: path.join(root, 'userData')},
    env: {CUE_TEST_ROOT: root, TMPDIR: root, LANG: 'en_US.UTF-8'},
  });
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', child, folder],
    {cwd: root, env, encoding: 'utf8', timeout: 60000});
  return JSON.parse(output);
}
