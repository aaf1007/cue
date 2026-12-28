import assert from 'node:assert/strict';
import {test} from 'node:test';
import {changeParameters, compileFilm} from '../server/motionDirector.ts';
import {compileScene} from '../server/sceneCompiler.ts';
import {defaultMotion} from '../shared/motionBrief.ts';
import {allLayers, sceneSpans} from '../shared/motionTimeline.ts';
import {SceneError, sceneAssets, type MotionScene} from '../shared/scene.ts';
import {duplicateClip, splitClip} from '../shared/texts.ts';
import {emptyEdit} from '../shared/types.ts';

const signal = new AbortController().signal;
const drawing = {version: 1, id: 'film', name: 'Film', frames: 5, from: 0, params: {radius: 12, distance: 40},
  layers: [{id: 'orb', type: 'circle', r: 'radius', x: 't*distance', y: '10*t', mask: 'M0 0H10V10Z',
    keys: [{at: 0, rotate: 0, easing: 'out'}, {at: 1, rotate: 'radius'}]}]};

test('a parameter rebuild preserves manual edits and a focused revision to the proposed scene', async () => {
  const brief = defaultMotion('Draw a yellow sun.');
  const program = {params: {radius: 30}, layers: [{id: 'sun', type: 'circle', r: 'radius', fill: '#ffd900'}]};
  const {after: proposal} = await compileFilm({edit: emptyEdit(), brief}, {scenes: [program]}, signal);
  const scene = proposal.scenes![0];
  scene.layers[0].x = 153;
  const revision = {...brief, mode: 'revise' as const, target: {scene: scene.id, layer: 'sun'}, message: 'Make it orange.'};
  const {after} = await compileFilm({edit: proposal, brief: revision}, {layer: {fill: '#ff6600'}}, signal);
  const revised = after.scenes![0];
  const saved = structuredClone(revised);
  const rebuilt = await changeParameters(revised, {radius: 48}, signal);
  assert.deepEqual(rebuilt.layers[0], {...saved.layers[0], r: 48});
  assert.deepEqual(revised, saved);
  const reopened = JSON.parse(JSON.stringify(rebuilt));
  const second = await changeParameters(reopened, {radius: 52}, signal);
  assert.deepEqual(second.layers[0], {...saved.layers[0], r: 52});
  assert.deepEqual(JSON.parse(second.source!).params, {radius: 52});
});

test('a split, duplication and retime keep the new anchor, identity, edited animation and sample the new duration', async () => {
  const scene = await compileScene({...drawing, clip: 'first', from: 45, background: '#ffcc00'});
  const edit = {...emptyEdit(), fps: 30, scenes: [scene], clips: [{id: 'first', src: 'raw/a.mp4', in: 0, out: 4}]};
  const split = splitClip(edit, 'first', 30, 'second', () => 'split');
  const copied = duplicateClip(split, 'second', 'third', () => 'copy');
  const copy = structuredClone(copied.scenes![1]);
  copy.name = 'Retime';
  copy.frames = 9;
  copy.width = 1280;
  copy.height = 720;
  delete copy.background;
  copy.layers[0].samples!.y![2] = 74;
  const result = await changeParameters(copy, {distance: 80}, signal);
  assert.equal(result.id, 'copy');
  assert.equal(result.clip, 'third');
  assert.equal(result.from, 15);
  assert.deepEqual(sceneSpans({...copied, scenes: [result]}).map(({from, len}) => [from, len]), [[135, 9]]);
  assert.deepEqual(result.layers[0].samples!.x, [0, 10, 20, 30, 40, 50, 60, 70, 80]);
  assert.deepEqual(result.layers[0].samples!.y, copy.layers[0].samples!.y);
  const {source, layers, ...settings} = result;
  const {layers: instructions, ...savedSettings} = JSON.parse(source!);
  assert.deepEqual(settings, savedSettings);
  assert.deepEqual(instructions, drawing.layers);
  assert.equal(settings.name, 'Retime');
  assert.equal(settings.width, 1280);
  assert.equal(settings.height, 720);
  assert.ok(!('background' in settings));
  const standalone = {...result};
  delete standalone.clip;
  const rebuilt = await changeParameters(standalone, {radius: 50}, signal);
  assert.ok(!('clip' in rebuilt));
  assert.deepEqual(rebuilt.layers[0].samples, layers[0].samples);
});

test('per-key changes, new keys, edited curves and removed masks survive changes to unrelated properties', async () => {
  const scene = await compileScene(drawing);
  const orb = scene.layers[0];
  delete orb.mask;
  orb.keys![1].opacity = .5;
  orb.keys![0].easing = 'inOut';
  orb.keys!.splice(1, 0, {at: .35, rotate: 8, easing: 'linear'});
  orb.samples!.y = [0, 1, 4, 9, 16];
  const result = await changeParameters(scene, {radius: 48, distance: 20}, signal);
  assert.deepEqual(result.layers[0], {
    ...orb, r: 48, samples: {x: [0, 5, 10, 15, 20], y: orb.samples!.y},
    keys: [orb.keys![0], orb.keys![1], {at: 1, opacity: .5, rotate: 48}],
  });
});

test('a formula can retime a key without removing its manually edited easing', async () => {
  const scene = await compileScene({...drawing, layers: [
    {...drawing.layers[0], keys: [{at: 'distance/100', scale: .9}, {at: 1, scale: 1}]},
  ]});
  scene.layers[0].keys![0].easing = 'inOut';
  const result = await changeParameters(scene, {distance: 65}, signal);
  assert.deepEqual(result.layers[0].keys![0], {at: .65, scale: .9, easing: 'inOut'});
});

test('editing rebuilt animation arrays does not mutate the prior cut', async () => {
  const scene = await compileScene(drawing);
  scene.layers[0].keys![0].rotate = 32;
  scene.layers[0].samples!.y![1] = 25;
  const before = structuredClone(scene);
  const result = await changeParameters(scene, {distance: 80}, signal);
  result.layers[0].samples!.y![1] = 29;
  result.layers[0].keys![0].rotate = 47;
  assert.deepEqual(scene, before);
});

test('a repeated group keeps each copy’s own edits and fails if a rebuild would remove an edited copy', async () => {
  const scene = await compileScene({...drawing, params: {...drawing.params, count: 2}, layers: [
    {type: 'group', id: 'family', repeat: 'count', layers: drawing.layers},
  ]});
  const orb = allLayers(scene.layers).find(layer => layer.id === 'orb.2')!;
  orb.hidden = true;
  orb.mask = 'M0 0L4 6H0Z';
  const expanded = await changeParameters(scene, {count: 3}, signal);
  assert.deepEqual(allLayers(expanded.layers).map(layer => layer.id), ['family.1', 'orb.1', 'family.2', 'orb.2', 'family.3', 'orb.3']);
  assert.deepEqual(allLayers(expanded.layers)[3], orb);
  assert.equal(allLayers(expanded.layers)[5].hidden, undefined);
  const shrunk = await changeParameters(expanded, {count: 2}, signal);
  assert.deepEqual(shrunk.layers, scene.layers);
  await assert.rejects(changeParameters(expanded, {count: 1}, signal), /family.2.*removing/);
  expanded.layers.reverse();
  const changed = await changeParameters(expanded, {radius: 18}, signal);
  assert.deepEqual(changed.layers.map(layer => layer.id), ['family.3', 'family.2', 'family.1']);
  assert.deepEqual(allLayers(changed.layers)[3].mask, orb.mask);
  await assert.rejects(changeParameters(changed, {count: 4}, signal), /stacking order/);
});

test('changing a parameter preserves a replaced picture and cannot restore the old one on a new copy', async () => {
  const earlier = 'pictures/image-11111111.png';
  const replacement = 'pictures/new-22222222.png';
  const scene = await compileScene({...drawing, params: {count: 1, size: 64}, layers: [{
    type: 'group', id: 'group', layers: [{id: 'art', type: 'image', repeat: 'count', src: earlier, width: 'size', height: 72}],
  }]}, {assets: [earlier]});
  const picture = allLayers(scene.layers)[1];
  assert.equal(picture.type, 'image');
  picture.src = replacement;
  const result = await changeParameters(scene, {size: 80}, signal);
  assert.deepEqual(sceneAssets(result), [replacement]);
  assert.deepEqual(allLayers(result.layers)[1], {...picture, width: 80});
  await assert.rejects(changeParameters(result, {count: 2}, signal), /picture/);
});

for (const [name, edit, changes] of [
  ['shape geometry', scene => Object.assign(scene.layers[0], {r: 88}), {radius: 60}],
  ['sampled position', scene => { scene.layers[0].samples!.x![2] = 200; }, {distance: 60}],
  ['key value', scene => { scene.layers[0].keys![1].rotate = 90; }, {radius: 60}],
  ['removed key', scene => { scene.layers[0].keys!.pop(); }, {radius: 60}],
  ['changed layer ID', scene => { scene.layers[0].id = 'different'; }, {radius: 60}],
] satisfies [string, (scene: MotionScene) => void, Record<string, number>][]) {
  test('conflicting ' + name + ' leaves the approved scene intact', async () => {
    const scene = await compileScene(drawing);
    edit(scene);
    const before = structuredClone(scene);
    await assert.rejects(changeParameters(scene, changes, signal), /would overwrite/);
    assert.deepEqual(scene, before);
  });
}

test('invalid or stale programs, locked descendants and unsupported controls fail before changing the scene', async () => {
  const scene = await compileScene({...drawing, layers: [{id: 'family', type: 'group', layers: drawing.layers}]});
  const missing = {...scene};
  delete missing.source;
  const locked = structuredClone(scene);
  allLayers(locked.layers)[1].locked = true;
  for (const invalid of [locked, {...scene, locked: true}, missing, {...scene, source: '{'},
    {...scene, params: {unknown: 2}}, {...scene, source: JSON.stringify({...drawing, layers: []})},
    {...scene, source: JSON.stringify({...drawing, layers: [{...drawing.layers[0], r: 'fetch(1)'}]})}]) {
    await assert.rejects(changeParameters(invalid, {radius: 20}, signal), SceneError);
  }
  for (const changes of [{wrong: 1}, {radius: '20'}, {distance: Infinity}, {constructor: 1}, [], null,
    {get radius(): number { throw new Error('unexpected getter'); }}]) {
    await assert.rejects(changeParameters(scene, changes, signal), SceneError);
  }
  await assert.rejects(changeParameters(scene, {radius: 21}, AbortSignal.abort()), {name: 'AbortError'});
});
