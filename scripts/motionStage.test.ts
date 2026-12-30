import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const fixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {MotionStage} from './src/desktop/MotionStage.tsx';
  import {emptyEdit} from './shared/types.ts';
  const base = {...emptyEdit(),texts:[],width:960,height:540};
  const media = [];
  const film = {...base, scenes:Array.from({length:8}, (_,i)=>({
    version:1,id:'take-'+i,name:'Scene '+(i+1),from:i*12,frames:12,width:960,height:540,
    background:'#101022', locked:i===2,
    layers:[{id:'dot',type:'circle',r:100,x:480,y:270,fill:'#ff5577'}]
  }))};
  const renderer={id:'letterpress',version:'1.0.0',skill:'print',pin:'a'.repeat(40),digest:'c'.repeat(64)};
  film.scenes[0].rendering={by:renderer,index:0,count:8,mode:'prefer'};
  film.scenes[1].rendering={by:'cue',preference:renderer,index:1,count:8,mode:'prefer'};
  const before = {...base, scenes:[{...film.scenes[0],id:'prior',frames:96}]};
  function Fixture() {
    const player = useRef(null);
    const [selected, select] = useState();
    const [empty, clear] = useState(false);
    const [disabled, busy] = useState(false);
    window.controls = {selected, clear, busy, player};
    return <MotionStage project="test" edit={empty ? base : film} before={empty ? base : before}
      media={media} player={player} selected={selected} start={0} onSelect={select} disabled={disabled}/>;
  }
  const host = document.body.appendChild(document.createElement('div'));
  host.className = 'cue-desktop';
  host.style.cssText = 'width:480px;height:560px;display:block;padding:0;';
  window.host = host;
  window.shot = index => host.querySelectorAll('.ms-strip button')[index];
  window.view = name => [...host.querySelectorAll('.ms-switch button')].find(el => el.textContent===name);
  window.playhead = () => controls.player.current?.getCurrentFrame();
  window.stageScene = () => host.querySelector('.ms-screen svg[data-motion-scene]')?.dataset.motionScene;
  createRoot(host).render(<Fixture/>);
`;

test('the motion stage picks real rendered layers, seeks both views and scrolls the keyboard selection into view', {
  skip: !existsSync(CHROME) && 'Set STUDIO_CHROME for the motion stage fixture',
}, async () => {
  const result = await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, jsx: 'automatic', loader: {'.css': 'empty'},
    plugins: [{name: 'local-font', setup(builder) {
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents:
        'export const bundledFont = family => ({family, weights:[400,600], italic:false})'}));
    }}],
  });
  const css = ['theme.css', 'styles.css', 'assistant.css', 'desktop/shell.css', 'desktop/motionStage.css'].map(name =>
    readFileSync(new URL('../src/' + name, import.meta.url), 'utf8').replace(/@font-face\s*\{[^}]*\}/g, '')).join('\n');
  const page = await launch();
  const {evaluate, waitFor} = page;
  try {
    await evaluate('document.head.appendChild(document.createElement("style")).textContent = ' + JSON.stringify(css) + ';void 0');
    await evaluate(result.outputFiles[0].text);
    await waitFor('stageScene() === "take-0"', {timeout: 8000});
    assert.equal(await evaluate('view("Proposed").getAttribute("aria-pressed")'), 'true');
    assert.match(await evaluate('shot(0).textContent'),/letterpress/);
    assert.match(await evaluate('shot(1).textContent'),/Cue/);
    assert.match(await evaluate('shot(1).ariaLabel'),/Cue.*letterpress/);
    assert.equal(await evaluate('shot(1).scrollWidth<=shot(1).clientWidth'),true);
    const point = await evaluate(`(() => {const r = host.querySelector(".ms-screen circle").getBoundingClientRect();
      return [r.left+r.width/2, r.top+r.height/2]})()`);
    await page.click(...point);
    await waitFor('controls.selected?.layer === "dot"', {timeout: 3000});
    assert.equal(await evaluate('controls.player.current.isPlaying()'), false);
    await evaluate('shot(2).click()');
    await waitFor('playhead() === 24 && stageScene() === "take-2"');
    assert.match(await evaluate('shot(2).textContent'), /Locked/);
    assert.deepEqual(await evaluate('controls.selected'), {scene: 'take-2'});
    await evaluate('view("Before").click()');
    await waitFor('playhead() === 24 && stageScene() === "prior"');
    await evaluate('controls.player.current.seekTo(57)');
    await waitFor('playhead() === 57');
    await evaluate('view("Proposed").click()');
    await waitFor('stageScene() !== "prior"');
    assert.equal(await evaluate('playhead()'), 57);
    await evaluate('view("Before").click()');
    await waitFor('playhead() === 57 && stageScene() === "prior"');
    await evaluate('shot(3).focus()');
    await page.key('ArrowRight');
    await waitFor('playhead() === 48 && stageScene() === "take-4"');
    await evaluate('host.style.width="300px"; document.documentElement.dataset.theme="dark"');
    await page.key('End');
    await waitFor('playhead() === 84 && stageScene() === "take-7"');
    assert.equal(await evaluate('host.scrollWidth <= 300 && host.querySelector(".ms-strip").scrollLeft > 0'), true);
    await page.key('Home');
    await waitFor('playhead() === 0 && stageScene() === "take-0"');
    await evaluate('controls.player.current.play()');
    await waitFor('playhead() > 3');
    await evaluate('controls.busy(true)');
    await waitFor('shot(0).disabled && !controls.player.current.isPlaying()');
    await evaluate('controls.clear(true)');
    await waitFor('!!host.querySelector(".ms-empty")');
    assert.equal(await evaluate('!!host.querySelector(".ms-strip")'), false);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
