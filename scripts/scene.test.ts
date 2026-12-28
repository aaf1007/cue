import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compileScene} from '../server/sceneCompiler.ts';
import {createOrbitScene, SceneError, sceneAssets, scenePose, validateScene, type SceneLayer} from '../shared/scene.ts';

const picture = 'pictures/approved-mark-abc01234.png';
const circle = {id: 'orbit', type: 'circle', r: 15};
const scene = {version: 1, id: 'logo', name: 'Orbit', frames: 21, from: 12, layers: [circle]};
const withLayer = (values: Record<string, unknown>) => ({...scene, layers: [{...circle, ...values}]});

test('gradients keep alpha, repeat-local angles and their solid fallback across saves and recompiles', async () => {
  const colors = ['#fff', '#abcd', '#fe8c66', '#fb060600'];
  const program = withLayer({repeat: 3, x: 'i * 30', fill: '#ffcb33',
    gradient: {type: 'linear', colors, angle: 'i * 90'}});
  const compiled = await compileScene(program);
  assert.deepEqual(compiled.layers.map(layer => layer.gradient?.angle), [0, 90, 180]);
  assert.deepEqual(compiled.layers[2].gradient?.colors, colors);
  assert.equal(compiled.layers[0].fill, '#ffcb33');
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(compiled))), compiled);
  assert.deepEqual(await compileScene(compiled.source), compiled);
  assert.deepEqual(sceneAssets(compiled), []);
  validateScene(withLayer({gradient: {type: 'radial', colors: Array(8).fill('#000')}}));
});

test('only bounded, declarative gradient fills can reach playback', async () => {
  const paint = {type: 'linear', colors: ['#000', '#fff']};
  for (const gradient of [null, '#000', {}, {...paint,type:'pattern'}, {...paint,href:'#other'},
    {...paint,angle:Infinity}, {...paint,angle:-36001}, {...paint,colors:['#fff']}, {...paint,colors:Array(9).fill('#fff')},
    ...[null,{},'red','none','transparent','#ffgg00','url(#other)','<stop/>','https://example.org/'].map(color =>
      ({...paint, colors: ['#fff', color]}))]) {
    assert.throws(() => validateScene(withLayer({gradient})), SceneError);
  }
  for (const layer of [{type:'group',layers:[circle]}, {type:'image',src:picture,width:8,height:8}]) {
    assert.throws(() => validateScene({...scene,layers:[{id:'art',...layer,gradient:paint}]}), /shape, text or logo/);
  }
  for (const angle of ['t*90', 'process.exit()', '1/0']) {
    await assert.rejects(compileScene(withLayer({gradient:{...paint,angle}})), SceneError);
  }
});

test('standalone and clip-relative examples keep their editable layers and asset references', () => {
  const film = createOrbitScene();
  const overlay = createOrbitScene({width: 1080, height: 1920, src: picture, clip: 'shot', from: 4});
  assert.equal(film.background, '#10142c');
  assert.equal(overlay.background, undefined);
  assert.equal(overlay.from, 4);
  assert.equal(overlay.clip, 'shot');
  assert.deepEqual(sceneAssets(film), []);
  assert.deepEqual(sceneAssets(overlay), [picture]);
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(overlay))), overlay);
  assert.equal(overlay.layers.at(-1)?.x, 540);
  assert.equal(overlay.layers.at(-1)?.y, 960);
});

test('a custom oscillator compiles to reproducible sampled poses, nested copies and a generated path', async () => {
  const program = {...scene, seed: 42, params: {radius: 230}, layers: [
    {type: 'group', id: 'orbit', repeat: 3, rotate: '360*i/n', x: 'w/2', y: 'h/2', layers: [
      {type: 'circle', id: 'dot', r: '4+rand(i)*6', x: 'radius*cos(2*pi*t)', y: 'radius*sin(2*pi*t)'},
      {type: 'rect', id: 'trail', width: 'max(1, 2+3*4)', height: 'sqrt(16)', keys: [
        {at: 0, opacity: 0, easing: 'out'}, {at: 1, opacity: 'clamp(lerp(0.1,1,i),0,1)'},
      ]},
    ]},
    {type: 'path', id: 'line', d: 'M0 0L{w/2} {h/2}', mask: 'M0 0 L{w} 0 L0 {h}Z'},
    {type: 'path', id: 'mountain', plot: {count: 3, x: 'u*100', y: '-sin(pi*u)*10', close: true}},
  ]};
  const compiled = await compileScene(program);
  assert.deepEqual(compiled, await compileScene(compiled.source));
  assert.deepEqual(JSON.parse(compiled.source!), program);
  assert.equal((compiled.layers[3] as {d: string}).d, 'M0 0L960 540');
  assert.equal((compiled.layers[4] as {d: string}).d, 'M0 0L50 -10L100 0Z');
  const group = compiled.layers[1];
  assert.ok(group.type === 'group');
  assert.equal(group.rotate, 120);
  assert.equal(group.layers[0].id, 'dot.2');
  const dot = group.layers[0];
  assert.equal(scenePose(dot, 0.25).y, 230);
  assert.equal(scenePose(dot, 0.5).x, -230);
  assert.equal(scenePose(dot, 0).y, 0);
  assert.equal(scenePose(dot, 0.25).y, 230);
  assert.equal(scenePose(group.layers[1], 0.5).opacity, 0.75);
  assert.equal((group.layers[1] as {width: number}).width, 14);
  const other = await compileScene({...program, seed: 43});
  assert.notDeepEqual(other.layers[0], compiled.layers[0]);
});

test('easing and sparse channels survive seeking and a save round trip', () => {
  const layer: SceneLayer = {type: 'path', id: 'path', d: 'M0 0Q100 0 100 50T150 80', x: 10,
    keys: [{at: 0, opacity: 0, draw: 0, easing: 'in'}, {at: 0.25, x: 20}, {at: 1, opacity: 1, draw: 1}]};
  const saved = validateScene(JSON.parse(JSON.stringify({...scene, layers: [layer]}))).layers[0];
  assert.equal(scenePose(saved, 1).draw, 1);
  assert.equal(scenePose(saved, 0.5).draw, 0.25);
  assert.equal(scenePose(saved, 0.25).opacity, 0.0625);
  assert.equal(scenePose(saved, 0.125).x, 15);
  assert.equal(scenePose(saved, -1).x, 10);
  assert.equal(scenePose(saved, 1.5).x, 20);
});

test('only approved project assets survive compilation, including inside groups', async () => {
  const photo = {type: 'image', id: 'mark', src: picture, width: 200, height: 100};
  const program = {...scene, layers: [{id: 'crop', type: 'group', layers: [photo, {...photo, id: 'copy'}]}]};
  await assert.rejects(compileScene(program), /logo.*unapproved picture/);
  await assert.rejects(compileScene(program, {assets: ['pictures/missing-12344321.png']}), /unapproved picture/);
  const result = await compileScene(program, {assets: [picture]});
  assert.deepEqual(sceneAssets(result), [picture]);
  for (const src of ['file:///secret', 'https://example.org/a.png', '../secret', 'data:image/svg+xml,', '__proto__']) {
    assert.throws(() => validateScene({...scene, layers: [{...photo, src}]}), /picture/);
  }
});

test('rejects unsafe or unbounded declarative output before playback', () => {
  const bad = [
    {...scene, version: 2}, {...scene, from: -1}, {...scene, frames: 7201}, {...scene, source: 'alert(1)'},
    {...scene, background: 'url(https://example.org)'}, {...scene, params: {pi: 0}},
    {...scene, layers: [circle, {type: 'group', id: 'shape', layers: [circle]}]},
    {...scene, layers: [{id: 'text', type: 'text', text: 'hello', size: 30, font: 'url(file:///secret)'}]},
    ...[{id: '<tag>'}, {id: ''}, {fill: 'url(#x)'}, {html: 'hello'}, {type: 'constructor'},
      {r: Infinity}, {scale: 65}, {x: NaN}, {mask: 'M 0 L 1'}, {mask: 'M0 0L40 40L20 10.2.5'},
      {mask: 'M0 0C1 2'}, {mask: 'M0 0A 1 2 3 0 2 0 0'}, {mask: 'M0 0<script/>'},
      {mask: 'M0 0L1e500 0'}, {keys: [{at: 0}, {at: 0}]}, {keys: [{at: 0, easing: 'bounce'}]},
      {keys: [{at: 0, scale: 0}], samples: {scale: [1]}}, {samples: {opacity: [1.1]}},
    ].map(withLayer),
  ];
  for (const value of bad) assert.throws(() => validateScene(value), SceneError, JSON.stringify(value));
});

test('the host never invokes program-provided code, even during serialization', async () => {
  let calls = 0;
  const probes = [
    {...scene, toJSON: () => { calls++; return scene; }},
    {...scene, get id() { calls++; return 'read'; }},
    new Proxy(scene, {get(target, key) { calls++; return Reflect.get(target, key); }}),
  ];
  for (const probe of probes) await assert.rejects(compileScene(probe), SceneError);
  assert.equal(calls, 0);
});

test('the procedural language cannot read globals, run JS, use the network or access files', async () => {
  for (const x of ['globalThis.process.env.HOME', 'fetch("https://example.org")', 'require("fs").readFileSync("/etc/passwd")',
    'constructor.constructor("return process")()', 'while(true){}', '1/0', '1 + )', '('.repeat(256) + '1']) {
    await assert.rejects(compileScene(withLayer({x})), {name: 'Error', message: /Scene "logo"/});
  }
});

test('resource bounds include nested expansion, aggregate samples, input size and hung jobs', async () => {
  await assert.rejects(compileScene({...scene, name: 'x'.repeat(65536)}), /64 KiB/);
  await assert.rejects(compileScene(withLayer({repeat: 129})), /Repeat/);
  await assert.rejects(compileScene({...scene, layers: [{type: 'group', id: 'group', repeat: 3, layers: [{...circle, repeat: 128}]}]}), /256 layers/);
  await assert.rejects(compileScene({...withLayer({repeat: 128, x: 't'}), frames: 300}), /animation samples/);
  await assert.rejects(compileScene(withLayer({x: 't'}), {timeoutMs: 1}), /timed out/);
  assert.equal((await compileScene(scene)).id, scene.id);
});

test('pre-cancelled, running and queued jobs reject without mutating the last good scene', async () => {
  const snapshot = structuredClone(scene);
  const controller = new AbortController();
  const options = {signal: controller.signal};
  const requests = Array.from({length: 6}, () => compileScene(scene, options));
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort();
  requests.push(compileScene(scene, options));
  for (const result of await Promise.allSettled(requests)) {
    assert.ok(result.status === 'rejected');
    assert.equal(result.reason.name, 'AbortError');
  }
  assert.deepEqual(scene, snapshot);
  assert.equal((await compileScene(scene)).id, scene.id);
});

test('small stretched shapes keep their footprint across keyframes and sampled expressions', async () => {
  const compiled = await compileScene({...scene, layers: [
    {type: 'circle', id: 'shadow', r: 1, keys: [
      {at: 0, scaleX: 312, scaleY: 7}, {at: 1, scaleX: 510, scaleY: 4},
    ]},
    {type: 'rect', id: 'wave', width: 11, height: 2, rx: 1, scaleY: '285-385*t'},
  ]});
  const [shadow, bar] = compiled.layers;
  assert.ok(shadow.type === 'circle' && bar.type === 'rect');
  for (const t of [0, .25, .5, 1]) {
    const a = scenePose(shadow, t);
    const b = scenePose(bar, t);
    assert.equal(shadow.r * a.scaleX, 312 + 198 * t);
    assert.equal(shadow.r * a.scaleY, 7 - 3 * t);
    assert.equal(bar.width * b.scaleX, 11);
    assert.equal(bar.height * b.scaleY, 570 - 770 * t);
    assert.equal(bar.rx! * b.scaleX, 1);
  }
  assert.deepEqual(compiled, await compileScene(compiled.source));
});

test('stretching does not bypass bounds on large, masked or unbounded artwork', async () => {
  for (const layer of [{r: 3200, scaleX: 150}, {r: 1, scaleY: 513}, {r: 1, scaleX: 240, mask: 'M0 0L30 30Z'}]) {
    await assert.rejects(compileScene(withLayer(layer)), /scale[XY]/);
  }
  assert.throws(() => validateScene(withLayer({r: 1, scaleX: 510})), /scaleX/);
});
