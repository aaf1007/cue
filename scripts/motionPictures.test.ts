import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {scenePictures} from '../shared/motionTimeline.ts';
import {sceneAssets, SceneError, type MotionScene} from '../shared/scene.ts';
import {emptyEdit} from '../shared/types.ts';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-motion-pictures-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
process.env.STUDIO_STATE = path.join(root, 'state');
const {filmInput} = await import('../server/desktopMotion.ts');
const {pictureUrls} = await import('../server/pictures.ts');
const project = 'artwork';
const folder = path.join(root, 'videos', project);
await fs.mkdir(path.join(folder, 'pictures'), {recursive: true});

for (const extension of ['png', 'jpg']) test(extension + ' must decode before proposing artwork or resolving render URLs', async () => {
  const src = 'pictures/mark-abcdef12.' + extension;
  const file = path.join(folder, src);
  const scene: MotionScene = {version: 1, id: 'intro', name: 'Intro', from: 0, frames: 30, layers: [
    {type: 'group', id: 'badge', layers: [{type: 'image', id: 'mark', src, width: 96, height: 64}]},
  ]};
  const edit = {...emptyEdit(), texts: [], scenes: [scene]};
  const request = {project, motion: {...defaultMotion('Animate the mark.'), logo: src}};
  const prepare = (signal?: AbortSignal) => filmInput(request, {edit, protected: () => false}, signal);
  const render = () => pictureUrls(project, edit, '');

  // Hiding a missing picture permits rendering the remaining visible artwork.
  // It still belongs to the saved project and requires approval when selected.
  scene.layers[0].hidden = true;
  assert.deepEqual(await render(), {});
  assert.deepEqual(scenePictures(edit), [src]);
  assert.deepEqual(sceneAssets(scene), [src]);
  await assert.rejects(prepare(), SceneError);
  delete scene.layers[0].hidden;
  await assert.rejects(render(), /missing/);

  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=96x64', '-frames:v', '1', file]);
  const valid = await fs.readFile(file);
  const hollow = Buffer.concat([valid.subarray(0, 8), valid.subarray(-12)]);
  for (const bad of [valid.subarray(0, 4), valid.subarray(0, -2), hollow]) {
    await fs.writeFile(file, bad);
    await assert.rejects(prepare(), SceneError);
    await assert.rejects(render(), /missing/);
  }
  await fs.writeFile(file, valid);
  await assert.rejects(prepare(AbortSignal.abort()), {name: 'AbortError'});
  assert.equal((await prepare()).brief.logo, src);
  assert.deepEqual(await render(), {[src]: '/media/' + project + '/' + src});
});
