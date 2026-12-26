// node scripts/check-moments.mjs [--screenshots] — generated footage, no server, accounts or speech services.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './src/theme.css';
import './src/styles.css';
import './src/desktop/shell.css';
import {releaseFocusAfterMouse} from './src/focusRelease.ts';
import {desktopApi} from './src/desktop/api.ts';
import {MomentPicker} from './src/desktop/MomentPicker.tsx';

const root = createRoot(document.querySelector('#root'));
releaseFocusAfterMouse();
const source = id => ({id,src:'raw/'+id+'.webm',duration:9,width:320,height:180,hdr:false,rotation:0,
  projectId:'project',revision:'a',proxy:null,thumb:null});
const take = source('Interview');
const manual = source('Second take');
const rows = [take,manual,{...source('Private'),protected:true},{...source('Missing'),missing:true},source('Sibling')];
const video = {id:'video',projectId:'project',title:'Off Script',mediaIds:rows.slice(0,4).map(m=>m.id)};
const edit = {version:2,width:1080,height:1920,fps:30,clips:[],texts:[]};
const words = ['My','first','ten','users.','We','found','our','first','ten','users!'].map((text,i)=>
  ({text,from:i*.5,to:i*.5+.35}));
window.$ = s=>document.querySelector(s);
window.all = s=>Array.from(document.querySelectorAll(s));
window.press = name=>all('button').find(b=>!b.disabled && (b.ariaLabel===name||b.innerText.trim()===name)).click();
window.calls=[]; window.applied=[]; window.escapedKeys=[];
window.addEventListener('keydown',e=>escapedKeys.push(e.key));
window.live = structuredClone(rows);
Object.assign(desktopApi,{
  media:async id=>id==='project'?structuredClone(live):[],
  library:async()=>({videos:[video]}),
  transcript:async(project,id,{action,signal})=>{
    const transcribe=action==='transcribe';
    calls.push([project,id,transcribe]);
    if (window.delay===id) await new Promise(resolve=>{
      window.release=resolve; signal.addEventListener('abort',()=>window.aborted=true);
    });
    if (transcribe && !window.model) throw new Error('No speech model');
    return id===take.id||transcribe?words:[];
  }
});
window.render=(media=rows)=>root.render(<div className="app cue-desktop" data-view="agent">
  <MomentPicker video={video} edit={edit} media={media} initialQuery="first ten"
    onApply={async(next,focus)=>{
      if(window.stale) throw new Error('The cut changed during review.');
      applied.push({next,focus});
      if(window.hold)await new Promise(r=>window.finish=r);
    }}
    onClose={()=>root.render(null)}/>
</div>);
window.protect=()=>render([{...take,protected:true},...rows.slice(1)]);
render();
`;

const {outputFiles} = await build({stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},
  bundle:true,write:false,outdir:'unused',jsx:'automatic',loader:{'.woff2':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}});
const dir = await mkdtemp(path.join(tmpdir(),'cue-moments-'));
const screenshots = process.argv.includes('--screenshots');
let page;
try {
  const file = path.join(dir,'source.webm');
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24:duration=9',
    '-f','lavfi','-i','sine=frequency=440:duration=9','-c:v','libvpx','-deadline','realtime','-c:a','libopus',file]);
  const data = await readFile(file);
  page = await launch({width:1440,height:855});
  const {evaluate:run,waitFor:wait,key,type} = page;
  const shot = async name=>{if(screenshots) await writeFile(path.join(dir,name+'.png'),await page.screenshot())};
  const text = label=>wait('document.body.innerText.includes('+JSON.stringify(label)+')');
  const requests = [];
  await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused',({requestId,request})=>{
    const url = new URL(request.url);
    const media = url.pathname.startsWith('/media/');
    if (!['/','/favicon.ico'].includes(url.pathname)||url.host!=='synthetic.invalid') requests.push(url.pathname+url.search);
    const start = Number(request.headers.Range?.match(/bytes=(\d+)/)?.[1]??0);
    const body = media?data.subarray(start):Buffer.from('<!doctype html><div id="root"></div>');
    const headers = media?{'Content-Type':'video/webm','Accept-Ranges':'bytes','Content-Range':'bytes '+start+'-'+(data.length-1)+'/'+data.length}
      :{'Content-Type':'text/html'};
    void page.send('Fetch.fulfillRequest',{requestId,responseCode:media?206:200,body:body.toString('base64'),
      responseHeaders:Object.entries(headers).map(([name,value])=>({name,value}))});
  });
  const fits = async()=>assert.ok(await run(`all('dialog,dialog section,dialog footer,dialog button,dialog input').every(el=>
    el.scrollWidth<=el.clientWidth+2 || el.getBoundingClientRect().width===0) &&
    all('label:has(input[type=number])').every(el=>el.clientHeight<=32)`));
  const choose = async index=>{
    await run("all('mark')["+index+"].closest('button').focus()");
    await key('Enter');
    await wait("$('video')?.readyState>=2 && !$('video').seeking");
  };
  await page.goto('https://synthetic.invalid/');
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await run('document.head.appendChild(document.createElement("style")).textContent='+JSON.stringify(file.text)+';void 0');
    else await run(file.text);
  }
  await wait("all('mark').length===2");
  assert.ok(await run(`document.activeElement===$('input[type=search]') && !$('video') && !$('img')`));
  assert.deepEqual(await run('calls'),[['project','Interview',false],['project','Second take',false]]);
  assert.deepEqual(requests,[]);
  await choose(0);
  await wait("$('video').currentTime===0.5");
  await run("press('Play range')");
  await wait("!$('video').paused && $('video').currentTime>0.65");
  await run("$('video').currentTime=4.8");
  await wait("$('video').paused && Math.abs($('video').currentTime-4.85)<.01");
  await choose(1);
  await wait("$('video').currentTime===3.5");
  await run("press('Play range');$('video').currentTime=5.25");
  await wait("!$('video').paused && !$('video').seeking && $('video').currentTime>5.25");
  await key('o');
  await wait("$('video').paused");
  await text('after the words');
  await run("$('input[type=checkbox]').click()");
  await fits();
  await shot('match');
  assert.deepEqual(await run('[applied,escapedKeys]'),[[],[]]);
  await run("window.hold=true;press('Add clip')");
  await wait("!!window.finish");
  await key('Escape');
  assert.ok(await run("!!$('dialog[open]') && applied.length===1"));
  await run("finish();window.hold=false");
  await wait("!$('dialog')");
  const [{next,focus}] = await run('applied');
  assert.equal(next.clips.length,1);
  assert.equal(next.clips[0].in,3.5);
  assert.ok(next.clips[0].out>=5.25 && next.clips[0].out<7.85);
  assert.deepEqual(focus,{kind:'clip',id:next.clips[0].id});
  assert.equal(next.texts.length,1);
  assert.equal(next.texts[0].clip,focus.id);
  assert.deepEqual(next.texts[0].follow.at,[0,.5,1]);

  await page.viewport(375,650);
  await run("document.documentElement.dataset.theme='dark'; render()");
  await wait("all('mark').length===2");
  await run("$('input[type=search]').select()");
  await type('no such phrase');
  await text('No matches');
  await run("press('Set range for Second take.webm')");
  await wait("$('video')?.readyState>=2");
  await text('Apple may download');
  assert.ok(await run('calls.every(c=>!c[2])'));
  await run("press('Transcribe on this Mac')");
  await text('Speech unavailable');
  await fits();
  await shot('manual');
  await run(`$('input[aria-label="In seconds"]').select()`);
  await type('1.75');
  await key('Tab');
  await run(`$('input[aria-label="Out seconds"]').select()`);
  await type('4.5');
  await key('Tab');
  await run("press('Add clip')");
  await wait("!$('dialog')");
  const manual = await run('applied[1].next');
  assert.deepEqual([manual.clips[0].src,manual.clips[0].in,manual.clips[0].out,manual.texts],['raw/Second take.webm',1.75,4.5,[]]);

  await run('window.model=true;render()');
  await wait("all('mark').length===2");
  await run("press('Set range for Second take.webm')");
  await text('Apple may download');
  await run("press('Transcribe on this Mac')");
  await wait("all('mark').length===4");
  await fits();
  await choose(0);
  await run("window.player=$('video');press('Play range')");
  await wait("!player.paused");
  await run('protect()');
  await wait("!$('video') && player.paused && !$('mark')");
  await run('render()');
  await text('changed');
  assert.equal(await run("!!$('video')"),false);
  await key('Escape');
  await wait("!$('dialog')");

  await run("window.delay='Interview';render()");
  await wait('!!window.release');
  await key('Escape');
  await wait("!$('dialog') && window.aborted");
  await run("release();window.delay=null;render()");
  await wait("all('mark').length===2");
  await choose(0);
  await run("window.stale=true;press('Add clip')");
  await text('The cut changed during review.');
  assert.equal(await run("!!$('video') || !!$('mark')"),false);
  await key('Escape');
  await wait("!$('dialog')");
  await run("window.stale=false;render()");
  await wait("all('mark').length===2");
  await run("live[0].revision='replacement';$('mark').click()");
  await text('changed');
  assert.equal(await run("!!$('video') || !!$('mark')"),false);
  assert.equal(await run('applied.length'),2);
  assert.deepEqual(await run('calls.filter(c=>c[2])'),Array(2).fill(['project','Second take',true]));
  assert.deepEqual([...new Set(requests)].sort(),['/media/video/raw/Interview.webm?v=a','/media/video/raw/Second%20take.webm?v=a']);
  assert.deepEqual(page.errors,[]);
  console.log('Moment picker passed playback, marking, approval, manual fallback, stale access, keyboard and narrow checks.');
  if(screenshots) console.log(dir);
} finally {
  await page?.close();
  if (!screenshots) await rm(dir,{recursive:true,force:true});
}
