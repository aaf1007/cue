import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {emptyEdit, type EditDoc, type RenderStatus} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-render-inputs-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {renderInputProblem, requireRenderInputs} = await import('../server/renderInputs.ts');

const OLD = 1700000000;
const NEW = OLD + 60;
const inProject = (project: string, rel: string): string => path.join(root, 'videos', project, rel);
const cut = (...sources: string[]): EditDoc => ({
  ...emptyEdit(), clips: sources.map((src, i) => ({id: 'c' + i, src, in: 0, out: 1})),
});

async function add(project: string, rel: string, content = 'video', modified = OLD): Promise<string> {
  const file = inProject(project, rel);
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, content);
  await utimes(file, modified, modified);
  return file;
}

test('originals in raw/ and other project folders can export, and so can an empty cut', async () => {
  for (const src of ['raw/a.mp4', 'capcut/shots/b.mov', 'c.webm']) await add('valid', src);
  assert.equal(await renderInputProblem('valid', cut('raw/a.mp4', 'capcut/shots/b.mov', 'c.webm')), null);
  assert.equal(await renderInputProblem('valid', cut()), null);
});

test('a moved recording is named once with what to do, even when a proxy remains', async () => {
  await add('moved', 'proxies/a.mp4');
  assert.equal(await renderInputProblem('moved', cut('raw/a.mp4', 'raw/a.mp4')),
    'Can’t read raw/a.mp4. Restore it in the project folder, or replace or remove its clips, then export again.');
});

test('several missing recordings stay in cut order and a long list is shortened', async () => {
  await add('several', 'raw/here.mp4');
  assert.equal(await renderInputProblem('several', cut('raw/b.mp4', 'raw/here.mp4', 'shots/a.mov', 'raw/b.mp4')),
    'Can’t read raw/b.mp4, shots/a.mov. Restore them in the project folder, or replace or remove their clips, then export again.');
  const many = await renderInputProblem('several', cut(...[1, 2, 3, 4, 5].map(i => `raw/${i}.mp4`)));
  assert.match(many ?? '', /^Can’t read raw\/1\.mp4, raw\/2\.mp4, raw\/3\.mp4 and 2 more\. /);
});

test('an archived or fresh mezzanine stands in for its recording', async () => {
  await add('mezzanine', 'mezz/archived.mp4');
  await add('mezzanine', 'mezz/linked.mp4');
  await add('mezzanine', 'raw/fresh.mov', '', OLD);
  await add('mezzanine', 'mezz/fresh.mp4', 'video', NEW);
  await symlink(inProject('mezzanine', 'gone.mov'), inProject('mezzanine', 'raw/linked.mov'));
  assert.equal(await renderInputProblem('mezzanine', cut('raw/archived.mov', 'raw/linked.mov', 'raw/fresh.mov')), null);
});

test('a stale mezzanine is ignored, and an empty one or a folder cannot replace a missing recording', async () => {
  await add('stale', 'mezz/good.mp4');
  await add('stale', 'raw/good.mov', 'video', NEW);
  await add('stale', 'mezz/bad.mp4');
  await add('stale', 'raw/bad.mov', '', NEW);
  await add('stale', 'mezz/empty.mp4', '');
  await mkdir(inProject('stale', 'mezz/folder.mp4'));
  assert.match(await renderInputProblem('stale', cut('raw/good.mov', 'raw/bad.mov', 'raw/empty.mov', 'raw/folder.mov')) ?? '',
    /^Can’t read raw\/bad\.mov, raw\/empty\.mov, raw\/folder\.mov\. /);
});

test('only a nonempty regular file counts as a recording', async () => {
  await add('files', 'raw/empty.mp4', '');
  await mkdir(inProject('files', 'raw/folder.mp4'));
  await symlink(inProject('files', 'gone.mp4'), inProject('files', 'raw/dangling.mp4'));
  await symlink(await add('files', 'originals/a.mp4'), inProject('files', 'raw/linked.mp4'));
  assert.match(await renderInputProblem('files', cut('raw/empty.mp4', 'raw/folder.mp4', 'raw/dangling.mp4', 'raw/linked.mp4')) ?? '',
    /^Can’t read raw\/empty\.mp4, raw\/folder\.mp4, raw\/dangling\.mp4\. /);
});

test('a recording without read permission is reported', {skip: process.getuid?.() === 0}, async () => {
  await chmod(await add('locked', 'raw/a.mp4'), 0);
  assert.match(await renderInputProblem('locked', cut('raw/a.mp4')) ?? '', /^Can’t read raw\/a\.mp4\. /);
});

test('files outside the cut do not matter and the check writes nothing', async () => {
  await add('unrelated', 'raw/used.mp4');
  await add('unrelated', 'raw/unused.mp4', '');
  await add('unrelated', 'mezz/unused.mp4', '');
  const before = (await readdir(inProject('unrelated', ''), {recursive: true})).sort();
  assert.equal(await renderInputProblem('unrelated', cut('raw/used.mp4')), null);
  assert.deepEqual((await readdir(inProject('unrelated', ''), {recursive: true})).sort(), before);
});

test('a file outside the project is refused without showing its absolute path', async () => {
  const outside = await add('elsewhere', 'raw/a.mp4');
  const problem = await renderInputProblem('unrelated', cut(outside)) ?? '';
  assert.match(problem, /^Can’t read a\.mp4\. /);
  assert.ok(!problem.includes(root));
});

test('an export with no job running needs its recordings, whatever the last one ended as', async () => {
  await add('jobs', 'raw/here.mp4');
  const ended: (RenderStatus | null)[] = [
    null, {id: 'a', progress: 1, stage: 'done', out: 'out/a.mp4'}, {id: 'b', progress: 0, stage: 'error', error: 'Failed'},
  ];
  for (const status of ended) {
    await requireRenderInputs('jobs', cut('raw/here.mp4'), () => status);
    await assert.rejects(requireRenderInputs('jobs', cut('raw/gone.mp4'), () => status), {message: /^Can’t read raw\/gone\.mp4\. /});
  }
});

test('a running export skips the check', async () => {
  const asked: string[] = [];
  await requireRenderInputs('jobs', cut('raw/gone.mp4'), project => {
    asked.push(project);
    return {id: 'a', progress: 0.5, stage: 'rendering'};
  });
  assert.deepEqual(asked, ['jobs']); // a second look would mean the files were checked
});

test('an export another tab starts during the check is not reported as failed', async () => {
  let status: RenderStatus | null = null;
  const check = requireRenderInputs('jobs', cut('raw/gone.mp4'), () => status);
  status = {id: 'a', progress: 0, stage: 'bundling'};
  await check;
});
