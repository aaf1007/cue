// node scripts/check-mask-corrections.mjs — synthetic review, disposable Chrome, no app server or media.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './src/theme.css';
import './src/styles.css';
import './src/desktop/shell.css';
import './src/desktop/desktop.css';
import {HttpError} from './src/api.ts';
import {desktopApi} from './src/desktop/api.ts';
import {MaskCorrections} from './src/desktop/MaskCorrections.tsx';

const root = createRoot(document.querySelector('#root'));
const old = {width:1080,height:1920,zoom:null,box:{x:.1,y:.2,w:.4,h:.3,from:61.125,to:62}};
const moved = {...old,zoom:{scale:1.2,x:.5,y:.5},box:{...old.box,x:.101}};
const change = {shot:3,token:'grant-a',previous:[old],current:[moved],stillProtected:true,remainingProblem:'Shot 8 still needs a mask.'};
const removal = {shot:8,token:'grant-b',previous:[old,{...old,box:{...old.box,from:73,to:undefined}}],current:[],stillProtected:false,remainingProblem:null};
const review = {base:'first',choices:[change,removal],warning:'Check old MP4s and linked copies.',limitation:'Unknown masks stay protected.'};
window.$ = selector => document.querySelector(selector);
window.text = () => $('dialog')?.innerText ?? '';
window.press = name => [...document.querySelectorAll('button')].find(b => b.innerText === name).click();
window.pick = index => {
  $('select').selectedIndex = index;
  $('select').dispatchEvent(new Event('change',{bubbles:true}));
};
const delay = () => new Promise(resolve => state.finish = resolve);
Object.assign(desktopApi,{
  reviewMasks: async (id,base,signal) => {
    state.reviews.push([id,base]);
    state.signal = signal;
    if (state.holdReview) await delay();
    return state.review;
  },
  correctMask: async (...args) => {
    state.posts.push(args);
    render(); // Protection updates may reach the editor before the response.
    if (state.holdPost) await delay();
    if (state.refused) throw new HttpError('Expired',409);
    if (state.lost) throw new Error('private-file.mov');
    return state.result;
  },
});
window.render = () => root.render(<div className="cue-desktop" data-view="timeline">
  <MaskCorrections videoId={state.id} onFlush={async () => {
    state.flushes++;
    if (state.failSave) throw new Error('private-file.mov');
    if (state.holdSave) await delay();
    return state.base;
  }} onChanged={async () => {
    state.changes++;
    render();
    if (state.failRefresh) throw new Error('Offline');
  }} onClose={() => root.render(null)}/>
</div>);
let sequence = 0;
window.start = (options={}) => {
  window.state = {id:'video-' + ++sequence,base:'first',review:structuredClone(review),
    result:{base:'first',stillProtected:true,remainingProblem:'Shot 8 still needs a mask.'},
    flushes:0,reviews:[],posts:[],changes:0,...options};
  render();
};
`;

// Only compile the fixture in memory. Nothing is written to the app or its output folders.
const {outputFiles} = await build({
  stdin: {contents: fixture, loader: 'tsx', resolveDir: process.cwd()},
  bundle: true, write: false, outdir: 'fixture', loader: {'.woff2':'dataurl'},
  jsx: 'automatic', define: {'process.env.NODE_ENV':'"production"'},
});
const page = await launch({width: 1050, height: 820});
const {evaluate: run, key} = page;
const wait = expression => page.waitFor(expression, {timeout: 3000});
const ready = () => wait("!!$('dialog input') && state.reviews.length === 1");
const check = () => run("$('input').click()");
const confirm = () => run("press('Release earlier masks')");
const fits = async () => assert.equal(await run("document.querySelector('dialog').scrollWidth <= $('dialog').clientWidth"), true);
try {
  const requests = [];
  page.on('Network.requestWillBeSent', ({request}) => { if (!request.url.startsWith('data:')) requests.push(request.url); });
  await page.send('Network.enable');
  await run(`document.body.innerHTML = '<button id="opener">Review</button><div id="root"></div>';
    document.querySelector('button').focus();`);
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await run('document.head.appendChild(document.createElement("style")).textContent=' + JSON.stringify(file.text) + ';void 0');
    else await run(file.text);
  }
  await run('start()');
  await ready();
  await run('render(); render()');
  assert.deepEqual(await run('[state.flushes,state.reviews,state.posts,document.activeElement.tagName]'), [1,[['video-1','first']],[],'H2']);
  assert.match(await run('text()'), /61.125–62 s[\s\S]*10.1%[\s\S]*1.2× zoom/);
  assert.deepEqual(await run(`[...document.querySelectorAll('dialog svg')].map(svg => [
    svg.viewBox.baseVal.width, svg.viewBox.baseVal.height, svg.querySelector('rect').x.baseVal.value.toFixed(2)
  ])`), [[1080,1920,'108.00'],[1080,1920,'109.08']]);
  for (const phrase of ['Check old MP4s', 'Unknown masks', 'Shot 8 still needs a mask.']) assert.ok((await run('text()')).includes(phrase));
  assert.equal(await run("!!$('dialog :is(video,img,canvas,audio,iframe)')"), false);
  assert.equal(await run("$('dialog button.cue-primary').disabled"), true);
  await confirm();
  await key('Enter');
  assert.deepEqual(await run('state.posts'), []);
  await fits();

  await check();
  await run('pick(1)');
  await wait("text().includes('From 73 s onward')");
  assert.match(await run('text()'), /No saved masks[\s\S]*last protection/);
  assert.deepEqual(await run("[$('input').checked,$('dialog button.cue-primary').disabled]"), [false,true]);
  await page.viewport(340, 480);
  await run('document.documentElement.dataset.theme="dark"');
  await fits();
  await check();
  await run('pick(0)');
  await wait("!$('input').checked");
  await fits();
  await check();
  await run("state.holdPost=true; const button=$('dialog .cue-primary'); button.click(); button.click()");
  await wait('!!state.finish');
  for (let i = 0; i < 3; i++) await key('Escape');
  assert.deepEqual(await run("[state.flushes,state.reviews.length,state.posts,$('dialog').open]"), [2,1,[['video-1','first','grant-a']],true]);
  await run('state.finish()');
  await wait("text().includes('Shot 3 updated')");
  assert.match(await run('text()'), /still protected[\s\S]*Shot 8 still needs a mask/);
  assert.deepEqual(await run("[state.changes,state.posts.length,$('input')]"), [1,1,null]);
  await key('Escape');
  await wait("!$('dialog') && document.activeElement.id==='opener'");

  // The saved shot may have no masks even when another shot owns an identical mark.
  await run('start(); state.review.choices=[{...state.review.choices[0],current:[]}]');
  await ready();
  assert.match(await run('text()'), /Shot 3[\s\S]*No saved masks[\s\S]*stay protected[\s\S]*Shot 8 still needs a mask/);
  await run("$('input').focus()");
  await key(' ');
  await key(' ');
  await confirm();
  assert.deepEqual(await run("[state.posts,$('input').checked]"), [[],false]);

  for (const options of [{failSave:true}, {review:{base:'different'}}, {review:{base:'first',choices:[]}}]) {
    await run('start(' + JSON.stringify(options) + ')');
    await wait("!!$('[role=alert]') && state.flushes===1");
    assert.deepEqual(await run("[state.posts,state.reviews.length,$('input')]"), [[],options.failSave ? 0 : 1,null]);
    assert.doesNotMatch(await run('text()'), /private-file/);
  }

  for (const [options, count, message] of [
    [{base:'next'}, 0, 'changed'], [{failSave:true}, 0, 'save'], [{refused:true}, 1, 'expired'],
    [{lost:true}, 1, 'may have'], [{result:{}}, 1, 'may have'],
  ]) {
    await run('start()');
    await ready();
    await check();
    await run('Object.assign(state,' + JSON.stringify(options) + '); void 0');
    await confirm();
    await wait("!!$('[role=alert]')");
    assert.match(await run('text()'), new RegExp(message, 'i'));
    assert.doesNotMatch(await run('text()'), /private-file/);
    assert.deepEqual(await run("[state.posts.length,state.reviews.length,$('input')]"), [count,1,null]);
    await run("state.base='first'; state.failSave=false; state.review.choices[0].token='fresh'; press('Review again')");
    await wait("state.reviews.length===2 && !!$('input')");
    assert.deepEqual(await run("[state.posts.length,$('input').checked]"), [count,false]);
    if (options.refused) {
      await run('state.refused=false');
      await check();
      await confirm();
      await wait('state.changes===1');
      assert.deepEqual(await run('state.posts.map(post => post[2])'), ['grant-a','fresh']);
    }
  }

  await run('start({failRefresh:true,result:{base:"first",stillProtected:false,remainingProblem:null}})');
  await ready();
  await run('pick(1)');
  await check();
  await confirm();
  await wait("text().includes('Refresh editor')");
  assert.match(await run('text()'), /Shot 8 updated/);
  await run("state.failRefresh=false; press('Refresh editor')");
  await wait("state.changes===2 && !$('[role=alert]')");
  assert.deepEqual(await run('state.posts'), [[await run('state.id'),'first','grant-b']]);

  await run('start({holdReview:true})');
  await wait('!!state.finish');
  await run('window.before=state; start(); state.review.choices=[]');
  await wait("text().includes('Unknown masks')");
  await run('before.finish()');
  assert.deepEqual(await run("[before.signal.aborted,$('input'),state.posts]"), [true,null,[]]);
  assert.match(await run('text()'), /No earlier masks/);
  await run('start()');
  await ready();
  await check();
  await run('state.holdSave=true');
  await confirm();
  await wait('!!state.finish');
  await run('window.before=state; start()');
  await ready();
  await run('before.finish()');
  assert.deepEqual(await run("[state.posts,before.posts,$('input').checked]"), [[],[],false]);
  assert.deepEqual(requests, []);
  assert.deepEqual(page.errors, []);
  console.log('Mask review passed in an isolated renderer.');
} finally {
  await page.close();
}
