import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';
import {reviewMotion, type MotionSample, type MotionTargetPose} from '../shared/motionReview.ts';
import {allLayers} from '../shared/motionTimeline.ts';
import {scenePose, type MotionScene, type SceneLayer} from '../shared/scene.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const mark: SceneLayer = {type: 'circle', id: 'mark', r: 50, x: 300, y: 200};
const scene: MotionScene = {version: 1, name: 'Opening', id: 'one', from: 0, frames: 6, width: 1000, height: 600, layers: [mark]};
const neighbor: MotionScene = {...scene, name: 'Closing', id: 'two', from: 6, locked: true};
const edit: EditDoc = {...emptyEdit(), width: 1000, height: 600, texts: [], scenes: [scene, neighbor]};
const goal: MotionTargetPose = {scene: 'one', frame: 3, layer: 'mark', x: 0.5, y: 0.5, scale: 0.2};
const signal = new AbortController().signal;

async function measure({scene, local}: MotionSample) {
  const layer = allLayers(scene.layers).find(item => item.id === 'mark')!;
  const pose = scenePose(layer, local / (scene.frames - 1));
  return [{id: layer.id, x: pose.x / 1000, y: pose.y / 600, width: pose.scale / 10, height: pose.scale / 6}];
}

test('review remeasures the repaired mark, checks both sides of every cut and preserves the neighboring shot', async () => {
  const snapshot = structuredClone(edit);
  const visits: number[] = [];
  const result = await reviewMotion({edit, targets: {frames: 12, cuts: [0, 6], poses: [goal]}, signal, async measure(sample) {
    visits.push(sample.frame);
    return measure(sample);
  }});
  assert.deepEqual(result.unresolved, []);
  assert.equal(result.corrections.length, 1);
  assert.deepEqual(result.frames, [0, 3, 5, 6, 9, 11]);
  assert.deepEqual(visits, [...result.frames, ...result.frames]);
  assert.deepEqual(result.after.scenes![0].layers, [{...mark, x: 500, y: 300, scale: 2}]);
  assert.equal(result.after.scenes![1], neighbor);
  assert.deepEqual(edit, snapshot);
});

test('a lock anywhere along the edited branch protects its ancestors and descendants', async () => {
  for (const mode of ['scene', 'group', 'child', 'locked descendant']) {
    const locked: MotionScene = {...scene, locked: mode === 'scene', layers: [
      {type: 'group', id: 'group', locked: mode === 'group', layers: [{...mark, locked: mode.startsWith('child') || mode === 'locked descendant'}]},
    ]};
    const current = {...edit, scenes: [locked]};
    const layer = mode === 'locked descendant' ? 'group' : 'mark';
    const result = await reviewMotion({edit: current, targets: {poses: [{...goal, layer}]}, signal, async measure(sample) {
      return (await measure(sample)).map(item => ({...item, id: layer}));
    }});
    assert.equal(result.after, current);
    assert.match(result.unresolved.join(' '), /Locked/);
    assert.deepEqual(result.corrections, []);
  }
});

test('corrections at multiple poses leave satisfied constraints intact and preserve unrelated animation', async () => {
  const wave: SceneLayer = {...mark, keys: [{at: 0, opacity: 0, easing: 'out'}, {at: 1, opacity: 1}], samples: {x: [300, 350, 400, 450, 500, 550]}};
  const current = {...edit, scenes: [{...scene, layers: [wave]}]};
  const poses = [{...goal, frame: 0, x: 0.3, y: 1 / 3, scale: 0.1}, {...goal, frame: 5, x: 0.8}];
  const result = await reviewMotion({edit: current, targets: {poses}, signal, measure});
  assert.deepEqual(result.unresolved, []);
  const next = result.after.scenes![0].layers[0];
  assert.deepEqual(next.samples?.x, [300, 350, 400, 450, 500, 800]);
  assert.equal(scenePose(next, 0).y, 200);
  assert.equal(scenePose(next, 1).y, 300);
  assert.equal(scenePose(next, 0.5).opacity, 0.75);
});

test('two failed retries keep the best known edit and report timing, hidden poses and unavailable pictures', async () => {
  const current = {...edit, scenes: [scene]};
  let attempts = 0;
  const result = await reviewMotion({edit: current, targets: {frames: 10, cuts: [0, 4], poses: [goal, {...goal, frame: 12}]}, signal,
    async measure({frame}) {
      if (frame === goal.frame) attempts++;
      return [{id: 'mark', x: 0.4, y: 0.5, width: 0.2, height: 0.3},
        {id: 'other', x: 0, y: 0, width: 0, height: 0, missing: true}];
    }});
  assert.equal(attempts, 3);
  assert.equal(result.after, current);
  assert.deepEqual(result.corrections, []);
  for (const issue of [/near frame 4/, /10 frames/, /absent at frame 12/, /needs a picture/, /off target/]) {
    assert.match(result.unresolved.join(' '), issue);
  }
});

test('cancellation after a correction and decoder failures cannot commit a provisional result', async () => {
  const snapshot = structuredClone(edit);
  const controller = new AbortController();
  await assert.rejects(reviewMotion({edit, targets: {poses: [goal]}, signal: controller.signal, async measure(sample) {
    if (sample.scene.id === 'one' && sample.scene !== scene) controller.abort();
    return measure(sample);
  }}), {name: 'AbortError'});
  await assert.rejects(reviewMotion({edit, targets: {}, signal, async measure() { throw new Error('decoder failed'); }}), /decoder failed/);
  assert.deepEqual(edit, snapshot);
});

test('the browser measures nested transforms, real image decoding, masks and oversized text in the composition renderer', {
  skip: !existsSync(CHROME) && 'Set STUDIO_CHROME for the motion fixture',
}, async () => {
  const result = await build({
    stdin: {contents: `
      import {inspectMotion} from './src/desktop/inspectMotion.tsx';
      window.inspect = async edit => {
        const canvas = document.createElement('canvas');
        const urls = {'pictures/approved-12345678.png': canvas.toDataURL()};
        const initial = document.body.childElementCount;
        const review = await inspectMotion({edit, urls, targets: {poses: [${JSON.stringify({...goal, scale: 0.3})}]},
          signal: new AbortController().signal});
        return {...review, leaked: document.body.childElementCount - initial};
      };
    `, resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, jsx: 'automatic',
    // This disposable document has no asset server. Use the system font for the
    // oversized line while exercising the same SVG and layout code as the player.
    plugins: [{name: 'local-font', setup(builder) {
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents:
        'export const bundledFont = family => ({family, weights:[400,600], italic:false})'}));
    }}],
  });
  const film = {...edit, scenes: [{...scene, layers: [
    {type: 'group', id: 'parent', x: 500, y: 300, scale: 1.5, rotate: 90, layers: [{...mark, x: 80, y: -70}]},
    {type: 'image', id: 'ok', src: 'pictures/approved-12345678.png', width: 30, height: 20},
    {type: 'image', id: 'missing', src: 'pictures/missing-12345678.png', width: 30, height: 20},
    {type: 'text', id: 'big', x: 500, y: 300, font: 'System', text: 'Wide'.repeat(30), size: 100},
    {type: 'text', id: 'faded', x: -100, y: 300, font: 'System', text: 'Hidden', opacity: 0, size: 100},
    {type: 'text', id: 'masked', x: 500, y: 300, font: 'System', text: 'Cue', size: 100, mask: 'M-5 -5L5 -5L5 5L-5 5Z'},
  ]}]};
  const page = await launch();
  try {
    await page.evaluate(result.outputFiles[0].text);
    const review = await page.evaluate('inspect(' + JSON.stringify(film) + ')');
    const layer = review.after.scenes[0].layers[0].layers[0];
    assert.ok(Math.abs(layer.x) < 0.01 && Math.abs(layer.y) < 0.01);
    assert.ok(Math.abs(layer.scale - 2) < 0.01);
    assert.equal(review.leaked, 0);
    assert.match(review.unresolved.join(' '), /missing/);
    assert.match(review.unresolved.join(' '), /clipped text on big/);
    assert.match(review.unresolved.join(' '), /clipped text on masked/);
    assert.doesNotMatch(review.unresolved.join(' '), /off target|picture for ok|clipped text on faded/);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
