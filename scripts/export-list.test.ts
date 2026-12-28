import assert from 'node:assert/strict';
import fs, {mkdir, mkdtemp, rm, symlink, utimes, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {exportName, movieMime, readableSize, sharesSecond} from '../shared/exports.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-exports-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {exportFiles, listExports} = await import('../server/exports.ts');
const start = 1700000000; // seconds
const folder = (project: string): string => path.join(root, 'videos', project, 'out');

async function addExport(project: string, name: string, seconds = start, content = 'video'): Promise<void> {
  const file = path.join(folder(project), name);
  await mkdir(folder(project), {recursive: true});
  await writeFile(file, content);
  await utimes(file, seconds, seconds);
}

test('list finished exports newest first, with a stable order for equal times', async () => {
  await addExport('cut', 'cut-1.mp4', start, 'four');
  await addExport('cut', 'final cut #2 100%.mp4', start + 60);
  await addExport('cut', 'cut-2.mp4', start);
  await addExport('cut', 'movie.mov', start + 70);
  assert.equal(movieMime('movie.mov'),'video/quicktime');
  assert.equal(movieMime('cut-2.mp4'),'video/mp4');
  assert.deepEqual(await listExports('cut'), [
    {file: 'out/movie.mov', at: (start + 70) * 1000, size: 5},
    {file: 'out/final cut #2 100%.mp4', at: (start + 60) * 1000, size: 5},
    {file: 'out/cut-2.mp4', at: start * 1000, size: 5},
    {file: 'out/cut-1.mp4', at: start * 1000, size: 4},
  ]);
});

test('leave out everything that is not a regular, finished movie at the top of out/', async () => {
  await addExport('mixed', 'good.mp4');
  await addExport('mixed', 'empty.mp4', start, '');
  for (const name of ['.hidden.mp4', '.hidden.mov', '.mov', 'other.temp.mov', 'temp.partial.mov', '.mp4', ' .mp4', 'copy.tmp.mp4', 'copy.part.mp4', 'good.mp4.tmp', 'notes.txt', 'back\\slash.mp4', 'line\nbreak.mp4']) {
    await addExport('mixed', name);
  }
  for (const directory of ['folder.mp4', '.render-abc']) {
    await mkdir(path.join(folder('mixed'), directory));
    await writeFile(path.join(folder('mixed'), directory, 'video.mp4'), 'video');
  }
  await symlink(path.join(folder('mixed'), 'good.mp4'), path.join(folder('mixed'), 'link.mp4'));
  await symlink(path.join(root, 'missing.mp4'), path.join(folder('mixed'), 'broken.mp4'));
  assert.deepEqual((await listExports('mixed')).map(item => item.file), ['out/good.mp4']);
});

test('a listing stays inside the named project', async () => {
  await addExport('source', 'private.mp4');
  await mkdir(path.dirname(folder('linked')), {recursive: true});
  await symlink(folder('source'), folder('linked'));
  assert.deepEqual(await listExports('linked'), []);
  assert.deepEqual(await listExports('new'), []);
  for (const project of ['../source', '..', '', 'source/out', '/tmp']) await assert.rejects(listExports(project), /bad project name/);
});

test('a file deleted during the listing is left out', async t => {
  await addExport('race', 'gone.mp4');
  await addExport('race', 'kept.mp4');
  const lstat = fs.lstat;
  t.mock.method(fs, 'lstat', async (file: string) => {
    if (file.endsWith('gone.mp4')) await rm(file, {force: true});
    return lstat(file);
  });
  assert.deepEqual((await listExports('race')).map(item => item.file), ['out/kept.mp4']);
});

test('an unreadable folder is an error without its path, not an empty list', async t => {
  await addExport('locked', 'cut.mp4');
  t.mock.method(fs, 'readdir', async () => {
    throw Object.assign(new Error('EACCES: ' + folder('locked')), {code: 'EACCES'});
  });
  await assert.rejects(exportFiles(folder('locked')), {message: 'The exports folder could not be read.'});
});

test('names, sizes and equal times read clearly', () => {
  assert.equal(exportName('out/cut-1.mp4'), 'cut-1.mp4');
  const sizes: [number, string][] = [[1, '1 byte'], [999, '999 bytes'], [1000, '1.0 KB'], [999_949, '999.9 KB'], [999_950, '1.0 MB'], [24_310_000, '24.3 MB'], [3_200_000_000, '3.2 GB']];
  for (const [bytes, label] of sizes) assert.equal(readableSize(bytes), label);
  const files = [5200, 3900, 3100, 2999].map(at => ({file: `out/${at}.mp4`, at, size: 1}));
  assert.deepEqual(files.map((_, i) => sharesSecond(files, i)), [false, true, true, false]);
});
