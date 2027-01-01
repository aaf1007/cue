// Exercise the real saved cut, agent review and local chat without a desktop window.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {desktopSample,makeCueRoot,pressText,startCue} from './desktop-test.mjs';

const root=await makeCueRoot();
const bin=path.join(root,'.local/bin');
const shots=await mkdtemp(path.join(tmpdir(),'hook-review-'));
const log=path.join(root,'calls.jsonl');
const calls=async()=> (await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(c=>!c.status);
const message='[aria-label="Message Cue"]';
const dialog='.cue-hook[open]';
const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const ready='window.__studio?.edit?.clips.length===2 && !__studio.dirty && !__studio.saving';
let page;
async function launch() {
  page=await startCue({root,headless:true,staged:!process.argv.includes('--packaged')});
  await page.viewport(1320,815);
}
const capture=async name=>writeFile(path.join(shots,name+'.png'),await page.screenshot());
const open=async()=>{
  await page.press('.cue-direction-bar [aria-label^="Skills"]');
  await pressText(page,'.direction-menu:popover-open button','Review opening…');
  await page.waitFor('!!'+q(dialog));
};
try {
  await mkdir(bin,{recursive:true});
  await writeFile(log,'');
  const recording=desktopSample(root);
  await launch();
  await page.choose('.nv-add',recording);
  await page.waitFor('document.body.innerText.includes("Numbered source.mp4")');
  await page.press('.nv-create');
  await page.waitFor('!!window.__studio?.edit');
  const video=await page.evaluate('fetch("/api/desktop/library").then(r=>r.json()).then(r=>r.videos[0])');
  const file=path.join(root,'videos',video.id,'edit.json');
  const src=await page.evaluate('fetch("/api/project/'+video.id+'").then(r=>r.json()).then(r=>r.media[0].src)');
  await page.close();
  const edit={version:2,width:1080,height:1920,fps:30,texts:[],clips:[
    {id:'first',src,in:0,out:1},{id:'second',src,in:5,out:8},
  ]};
  await writeFile(file,JSON.stringify(edit));
  await launch();
  await page.waitFor(ready);
  await page.press(message);
  await page.type('Save this thought');
  const depth=await page.evaluate('__studio.undoDepth');
  await open();
  await page.evaluate(q(dialog+' input[type=range]')+'.focus()');
  await page.key('Home');
  await page.waitFor(q(dialog)+'.innerText.includes("One shot fills")');
  await page.key('Escape');
  await page.waitFor('!'+q(dialog));
  assert.equal(await page.evaluate(q('.cue-hook-note')),null);
  await open();
  assert.match(await page.evaluate(q(dialog)+'.innerText'),/first cut lands at 1\.00s/);
  await capture('local');
  await pressText(page,dialog+' button','Add note to chat');
  await page.waitFor('!!'+q('.cue-hook-note'));
  assert.equal(await page.evaluate(q(message)+'.value'),'Save this thought');
  assert.equal((await calls()).length,0);
  await page.press('.cue-hook-note .cue-watch');
  await page.waitFor('__studio.frame===30');
  assert.equal(await page.evaluate('__studio.undoDepth'),depth);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),edit.clips);
  console.log('Local review without an account preserved the draft and undo stack and jumped to frame 30.');
  await capture('note');
  assert.deepEqual(page.errors,[]);
} catch(error) {
  await capture('failure').catch(()=>{});
  console.error(await page?.evaluate('document.body.innerText.slice(-1200)').catch(()=>''));
  throw error;
} finally {
  await page?.close().catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:5});
  console.log('Screenshots',shots);
}
