import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {emptyEdit} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-versions-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {getVersion, listVersions, versionNames} = await import('../server/versions.ts');
const dir = path.join(root, 'videos', 'cut', '.studio', 'history');
await mkdir(dir, {recursive: true});
const start = 1700000000000;
const file = (stamp: number): string => path.join(dir, 'edit-' + stamp + '.json');
const current = emptyEdit();
const original = {...current, clips: [{id: 'a', src: 'raw/example.mp4', in: 0, out: 2, speed: 2}]};
await writeFile(file(start), JSON.stringify(original));
await writeFile(file(start + 1), 'incomplete');
await writeFile(file(start + 2), JSON.stringify(current));
await symlink(file(start), file(start + 3));
await writeFile(path.join(dir, 'notes.json'), JSON.stringify(current));

test('show prior versions in the active project, skip unreadable entries and hide the current cut', async () => {
  assert.deepEqual(await versionNames('cut'), [0, 1, 2].map(i => path.basename(file(start + i))));
  const result = await listVersions('cut', current);
  assert.equal(result.skipped, 1);
  assert.equal(result.versions.length, 1);
  assert.equal(result.versions[0].stamp, start);
  assert.equal(result.versions[0].seconds, 1);
  assert.deepEqual(await getVersion('cut', String(start)), original);
  assert.deepEqual(await listVersions('new', current), {versions: [], skipped: 0});
});

test('an archive lookup cannot select another project, an arbitrary path or a symlink', async () => {
  for (const [project, id] of [['new', String(start)], ['cut', String(start + 3)], ['cut', '../notes'], ['../cut', String(start)]]) {
    await assert.rejects(getVersion(project, id));
  }
});

test('a later reorder keeps each rapid caption revision distinct and previews the caption', async () => {
  const history = path.join(root, 'videos', 'variants', '.studio', 'history');
  await mkdir(history, {recursive: true});
  const clips = [
    {id: 'a', src: 'raw/one.mp4', in: 0, out: 3},
    {id: 'b', src: 'raw/two.mp4', in: 0, out: 3},
  ];
  const cut = (text: string) => ({
    ...current, clips, texts: [{id: 'line', kind: 'caption' as const, clip: 'a', text}],
  });
  const first = cut('Morning routine');
  const next = cut('Morning routine v2');
  await writeFile(path.join(history, path.basename(file(start))), JSON.stringify(first));
  await writeFile(path.join(history, path.basename(file(start + 140))), JSON.stringify(next));
  const {versions} = await listVersions('variants', {...next, clips: [...clips].reverse()});
  assert.deepEqual(versions.map(item => item.stamp), [start + 140, start]);
  assert.deepEqual(versions.map(item => item.summary), ['caption · Morning routine v2', 'caption · Morning routine']);
  assert.equal(versions[0].frame, versions[1].frame);
  assert.ok(versions[0].frame > 0 && versions[0].frame < 3 * current.fps);
});

test('a graphics-only history previews the changed pose and reopens both versions', async () => {
  const history = path.join(root, 'videos', 'animation', '.studio', 'history');
  await mkdir(history, {recursive: true});
  const cut = (x: number) => ({...current, texts: [], scenes: [{
    version: 1 as const, name: 'Intro', id: 'intro', from: 30, frames: 31, layers: [
      {type: 'group' as const, id: 'orbital', layers: [
        {type: 'logo' as const, id: 'mark', name: 'Logo', size: 200, keys: [{at: 0, x: 50}, {at: 0.8, x}]},
      ]},
    ],
  }]});
  for (const [index, item] of [cut(120), cut(180), cut(240)].entries()) {
    await writeFile(path.join(history, path.basename(file(start + index))), JSON.stringify(item));
  }
  const {versions, skipped} = await listVersions('animation', cut(240));
  assert.equal(skipped, 0);
  assert.equal(versions.length, 2);
  assert.deepEqual(versions.map(item => item.frame), [54, 45]);
  assert.deepEqual(versions.map(item => item.scenes), [1, 1]);
  assert.match(versions[0].summary, /Intro · Logo · keyframes/);
  assert.equal(versions[1].summary, 'Scene · Intro');
  assert.equal(versions[0].seconds, 61 / 30);
  assert.deepEqual(await getVersion('animation', String(versions[0].stamp)), cut(180));
  assert.deepEqual(await getVersion('animation', String(versions[1].stamp)), cut(120));
});
