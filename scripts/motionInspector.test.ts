import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';
import {scenePose} from '../shared/scene.ts';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const fixture = `
  import React, {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {MotionInspector} from './src/desktop/MotionInspector.tsx';
  const input = {
    version:1, id:'opening', name:'Opening', frames:61, from:0, params:{radius:20},
    layers:[{id:'parent', type:'group', layers:[
      {id:'title', type:'text', text:'Cue', size:32, x:100, y:40},
      {id:'dot', type:'circle', r:20, x:200, y:40}
    ]}]
  };
  function Fixture() {
    const [scene, change] = useState({...input, source:JSON.stringify(input)});
    const [selected, select] = useState();
    const [disabled, busy] = useState(false);
    window.scene = scene;
    window.busy = busy;
    return <MotionInspector scene={scene} selected={selected} onSelect={select} onChange={change}
      onCompile={params => {window.rebuild = params}} disabled={disabled}/>;
  }
  const host = document.body.appendChild(document.createElement('div'));
  host.className = 'cue-desktop';
  host.style.cssText = 'width:320px;display:block;padding:0;overflow:auto';
  window.host = host;
  window.field = text => [...host.querySelectorAll('label')].find(label => label.firstChild.textContent === text)
    ?.querySelector('input,textarea,select') ?? host.querySelector('[aria-label="'+text+'"]');
  window.button = text => [...host.querySelectorAll('button')].find(button => button.textContent === text);
  window.choose = (label, id) => {
    const select = field(label);
    select.value = id;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  };
  window.openAll = () => host.querySelectorAll('details').forEach(item => {item.open=true});
  createRoot(host).render(<Fixture/>);
`;

test('the inspector handles keyboard changes, nested locks, key timing, cancellation and rebuilds in 320 px', {
  skip: !existsSync(CHROME) && 'Set STUDIO_CHROME for the motion inspector fixture',
}, async () => {
  const result = await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, jsx: 'automatic', loader: {'.css': 'empty'},
  });
  const css = ['theme.css', 'styles.css', 'desktop/shell.css', 'desktop/motionInspector.css'].map(name =>
    readFileSync(new URL('../src/' + name, import.meta.url), 'utf8').replace(/@font-face\s*\{[^}]*\}/g, '')).join('\n');
  const page = await launch();
  const {evaluate, waitFor} = page;
  const tap = (label: string) => evaluate('button(' + JSON.stringify(label) + ').click()');
  const choose = (label: string, value: string) => evaluate('choose(' + JSON.stringify(label) + ',' + JSON.stringify(value) + ')');
  const edit = async (label: string, value: string, key = 'Enter') => {
    const input = 'field(' + JSON.stringify(label) + ')';
    await evaluate(input + '.focus();' + input + '.select()');
    await page.type(value);
    await page.key(key);
  };
  try {
    await evaluate('document.head.appendChild(document.createElement("style")).textContent = ' + JSON.stringify(css) + ';void 0');
    await evaluate(result.outputFiles[0].text);
    await waitFor('!!field("Frames")');
    await edit('Frames', '0');
    assert.equal(await evaluate('scene.frames'), 61);
    assert.match(await evaluate('host.querySelector("[role=alert]").textContent'), /Duration/);
    await edit('Background', '#2468ab');
    assert.equal(await evaluate('scene.background'), '#2468ab');
    await choose('Layer', 'title');
    await evaluate('openAll()');
    await edit('Text', 'Discard', 'Escape');
    await page.key('Tab');
    assert.equal(await evaluate('scene.layers[0].layers[0].text'), 'Cue');
    await edit('Text', 'Studio');
    await edit('Fill', '#b04817');
    await choose('Fill style', 'linear');
    await edit('Angle °', '90');
    await edit('Stop 2', '#fecb3080');
    await tap('Add stop');
    assert.deepEqual(await evaluate('scene.layers[0].layers[0].gradient'),
      {type:'linear',angle:90,colors:['#b04817','#fecb3080','#b04817']});
    await tap('Remove last');
    await choose('Fill style', 'radial');
    assert.deepEqual(await evaluate('scene.layers[0].layers[0].gradient'),
      {type:'radial',colors:['#b04817','#fecb3080']});
    assert.equal(await evaluate('button("Remove last").disabled && host.scrollWidth <= 320'), true);
    await choose('Fill style', 'solid');
    assert.equal(await evaluate('"gradient" in scene.layers[0].layers[0]'), false);
    await edit('Font size', '66');
    await tap('Hide layer');
    assert.equal(await evaluate('scene.layers[0].layers[0].hidden'), true);
    await tap('Show layer');
    await tap('Lock layer');
    assert.equal(await evaluate('field("X").matches(":disabled") && button("Rebuild scene").matches(":disabled")'), true);
    await choose('Layer', 'parent');
    assert.equal(await evaluate('field("X").matches(":disabled") && button("Hide layer").disabled'), true);
    await tap('Lock scene');
    await choose('Layer', 'title');
    assert.equal(await evaluate('button("Unlock layer").disabled'), true);
    await tap('Unlock scene');
    await tap('Unlock layer');
    await evaluate('openAll()');
    await tap('Add key');
    await choose('Easing', 'out');
    await tap('Add key');
    await edit('Key X', '300');
    const title = await evaluate('scene.layers[0].layers[0]');
    assert.equal(title.text, 'Studio');
    assert.equal(title.fill, '#b04817');
    assert.equal(title.size, 66);
    assert.equal(scenePose(title, 0.5).x, 250);
    await edit('Time (%)', '80');
    assert.equal(await evaluate('scene.layers[0].layers[0].keys[1].at'), 0.8);
    await edit('X', '200');
    assert.equal(await evaluate('scene.layers[0].layers[0].keys[1].x'), 400);
    for (const theme of ['light', 'dark']) {
      await evaluate('document.documentElement.dataset.theme=' + JSON.stringify(theme));
      assert.equal(await evaluate('host.scrollWidth <= 320 && host.querySelector("section").scrollWidth <= 320'), true);
    }
    await tap('Delete key');
    await tap('Delete key');
    assert.equal(await evaluate('"keys" in scene.layers[0].layers[0]'), false);
    await edit('radius', '35');
    await tap('Rebuild scene');
    assert.deepEqual(await evaluate('window.rebuild'), {radius: 35});
    assert.deepEqual(await evaluate('scene.layers[0].layers[1]'), {id: 'dot', type: 'circle', r: 20, x: 200, y: 40});
    await evaluate('busy(true)');
    await waitFor('field("Layer").disabled');
    assert.equal(await evaluate('host.querySelectorAll("input:enabled,textarea:enabled,select:enabled,button:enabled").length'), 0);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
