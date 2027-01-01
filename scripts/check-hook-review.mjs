// Exercise the real saved cut, agent review and local chat without a desktop window.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {exportDesktopCut} from './desktop-motion.mjs';
import {desktopSample,makeCueRoot,pressText,startCue,verifyNumberedShots} from './desktop-test.mjs';

const root=await makeCueRoot();
const bin=path.join(root,'.local/bin');
const shots=await mkdtemp(path.join(tmpdir(),'hook-review-'));
const log=path.join(root,'calls.jsonl');
const calls=async()=> (await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(c=>!c.status);
const message='[aria-label="Message Cue"]';
const dialog='.cue-hook[open]';
const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const action=name=>pressText(page,dialog+' button',name);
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
  await pressText(page,'.cue-chat-start button','Review opening');
  await page.waitFor('!!'+q(dialog));
  await action('Cancel');
  assert.equal((await calls()).length,0);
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

  const cli=await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(bin,'codex'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  await pressText(page,'.cue-agent-setup button','Check again');
  await page.waitFor(q('.cue-composer [aria-label="Codex"] [role=status]')+'?.textContent==="Signed in"');
  await page.press('.cue-composer button[aria-label="Model"]');
  await page.press('.cue-model-menu:popover-open button[value="gpt-6-luna"]');
  await page.waitFor('!'+q('.cue-agent-setup'));
  const reply={frame:45,observation:'The second shot arrives a second in.',alternative:'Try opening with the second color.'};
  const configure=gate=>writeFile(path.join(root,'reply.json'),JSON.stringify({reply,gate}));
  const send='Send to Codex';
  const check=async()=>{
    await action('What Cue sees');
    await page.waitFor('!!'+q(dialog+' .cue-outgoing pre'),{timeout:20000});
    return page.evaluate(q(dialog+' .cue-outgoing pre')+'.textContent');
  };
  await open();
  await action('Ask GPT-6 Luna');
  const question='Is the change clear?';
  await page.press(dialog+' textarea');
  await page.type(question);
  await capture('question');
  const timing=await check();
  assert.match(await page.evaluate(q(dialog)+'.innerText'),/Timing only/);
  assert.ok(timing.includes(question) && timing.includes('"shotStarts":[0,30]'));
  assert.doesNotMatch(timing,/Save this thought|Numbered source|The first cut lands/);
  assert.equal(await page.evaluate('!!'+q(dialog+' img')),false);
  await action('Back');
  await page.press(dialog+' [aria-label="Source stills"]');
  await page.press(dialog+' [aria-label="Transcript and captions"]');
  const prompt=await check();
  const images=await page.evaluate('[...document.querySelectorAll(".cue-hook .cue-request-frames img")].map(i=>i.src.split(",")[1])');
  assert.equal(images.length,4);
  assert.match(await page.evaluate(q(dialog)+'.innerText'),/No saved words/);
  assert.equal((await calls()).length,0);
  await capture('outgoing');
  await configure();
  await action(send);
  const answers='document.querySelectorAll(".cue-hook-note")';
  await page.waitFor(answers+'.length===2');
  const sent=await calls();
  assert.equal(sent.length,1);
  assert.equal(sent[0].input,prompt+'\n');
  assert.deepEqual(sent[0].images,images);
  assert.ok(sent[0].args.includes('gpt-6-luna'));
  assert.equal(await page.evaluate(q(message)+'.value'),'Save this thought');
  await page.press('.cue-chat-answer:last-of-type .cue-hook-note .cue-watch');
  await page.waitFor('__studio.frame===45');
  assert.equal(await page.evaluate('__studio.undoDepth'),depth);
  console.log('One request used the selected model, previewed prompt and four exact images. No prior messages went with it.');

  await open();
  await action('Ask GPT-6 Luna');
  assert.equal(await page.evaluate('!!'+q(dialog+' input:checked')),false);
  await check();
  const hold=path.join(root,'hold');
  await writeFile(hold,'');
  await configure('hold');
  await action(send);
  for (let i=0;i<160 && (await calls()).length<2;i++) await delay(50);
  assert.equal((await calls()).length,2);
  await action('Stop');
  await page.waitFor('!'+q(dialog));
  await rm(hold);
  await open();
  await action('Cancel');
  assert.equal(await page.evaluate(answers+'.length'),2);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),edit.clips);
  assert.equal(await page.evaluate(q(message)+'.value'),'Save this thought');
  console.log('Stopped a running request. No new note or edit was created.');

  const compare='dialog.cut-review[open]';
  const preview=async selector=>{
    await pressText(page,selector+' .cue-hook-note button','Preview shot 2 first');
    await page.waitFor('!!'+q(compare));
    assert.match(await page.evaluate(q(compare)+'.innerText'),/Show shot 2 for 0.60s/);
  };
  const reviewAction=name=>pressText(page,compare+' button',name);
  await preview('.cue-chat-answer:first-of-type');
  assert.equal(await page.evaluate(q(compare+' .review-moments button:last-of-type time')+'.innerText'),'0.60s');
  await reviewAction('Current');
  await reviewAction('Proposed');
  await reviewAction('Discard');
  assert.equal(await page.evaluate('__studio.undoDepth'),depth);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),edit.clips);
  await preview('.cue-chat-answer:last-of-type');
  await page.waitFor('[...document.querySelectorAll("dialog.cut-review video")].some(v=>v.readyState>=2)');
  await capture('preview');
  await reviewAction('Keep opening');
  await page.waitFor(ready+' && __studio.undoDepth==='+ (depth+1));
  const proposed=await page.evaluate('__studio.edit');
  const [{visuals,...one},two]=proposed.clips;
  assert.deepEqual(visuals,[{kind:'broll',src,in:5,from:0,frames:18}]);
  assert.deepEqual([one,two],edit.clips);
  await page.waitFor('!'+q('.cue-hook-note .cue-watch'));
  assert.doesNotMatch(await page.evaluate(q('.cue-work-state')+'?.innerText ?? ""'),/No changes/);
  await capture('kept');
  if (process.argv.includes('--export')) {
    const output=await exportDesktopCut(page,'/api/project/'+video.id,path.dirname(file));
    // Shot two supplies the opening picture, but its sound starts at the original cut.
    verifyNumberedShots(output,[
      {frames:18,channel:1,hz:420},
      {frames:12,channel:0,hz:420},
      {frames:90,channel:1,hz:640},
    ]);
    console.log('All 120 exported frames and audio intervals match the opening preview and original sound.');
  }
  await page.key('z',4);
  await page.waitFor(ready+' && __studio.undoDepth==='+depth);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),edit.clips);
  assert.equal(await page.evaluate(q(message)+'.value'),'Save this thought');
  assert.equal((await calls()).length,2);
  console.log('Discard preserved the original. Keep added one silent insert. Undo restored the original with no extra request.');
  await open();
  await page.evaluate(`{
    const length=document.querySelector('.cue-hook input[type=range]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(length,'27');
    length.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
  await page.waitFor(q(dialog)+'.innerText.includes("0.90s")');
  await action('Add note to chat');
  await page.waitFor(answers+'.length===3');
  await pressText(page,'.cue-chat-answer:last-of-type .cue-hook-note button','Preview closer start');
  await page.waitFor('!!'+q(compare));
  assert.match(await page.evaluate(q(compare)+'.innerText'),/Start 12% closer for 0.63s/);
  await reviewAction('Discard');
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),edit.clips);
  console.log('A shorter range offered only a closer crop inside shot 1.');
  await open();
  await action('Add note to chat');
  await page.waitFor(answers+'.length===4');
  await preview('.cue-chat-answer:last-of-type');
  const changed=JSON.parse(await readFile(file,'utf8'));
  changed.clips[0].note='Keep my newer direction';
  await writeFile(file,JSON.stringify(changed));
  await page.evaluate('document.querySelector("dialog.cut-review .cue-primary")?.click()');
  await page.waitFor('!'+q(compare));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),changed);
  assert.equal((await calls()).length,2);
  console.log('Changing the saved cut after preview stopped Keep from overwriting it.');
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
