// Run after build:desktop. Both providers and all media use a disposable Cue home.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cueRequest,desktopSample,makeCueRoot,pressText,startCue,verifyNumberedShots} from './desktop-test.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const root = await makeCueRoot();
const staged = !process.argv.includes('--packaged');
const shots = await mkdtemp(path.join(tmpdir(),'cue-directing-'));
const bin = path.join(root,'.local/bin');
const q = sel=>'document.querySelector('+JSON.stringify(sel)+')';
const ready = '!!window.__studio?.edit && !__studio.dirty && !__studio.saving';
const preview = '.draft-stage';
let page;
const start = async ()=>{
  page = await startCue({root,staged});
  await page.viewport(1360,825);
};
const capture = async name=>writeFile(path.join(shots,name+'.png'),await page.screenshot());
const click = (selector,text)=>pressText(page,selector+' button',text);
const model = async reply=>writeFile(path.join(root,'reply.json'),JSON.stringify({reply}));
const calls = async()=> (await readFile(path.join(root,'calls.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(c=>!c.status);
const wait = text=>page.waitFor('document.body.innerText.includes('+JSON.stringify(text)+')',{timeout:12000,what:text});
const post = (url,body)=>cueRequest(page,'/api/desktop/skills'+url,{method:'POST',body});
const pitch = {text:'Let the last shot pay off the opening.',question:'Reveal the blue shot early?',teaserShot:3,
  assumptions:['Keep the camera sound.'],operations:[1,2,3].map((n,i)=>({op:'addClip',id:'take'+n,src:'source'+n,in:0,out:[2,1,1][i]}))};
const screen = '.draft-screen .canvas';
try {
  await mkdir(bin,{recursive:true});
  const cli = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(bin,'claude'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  const main = desktopSample(root);
  const recordings = [0,5,14].map((start,n)=>{
    const file = path.join(root,'Private-'+n+'.mp4');
    execFileSync('ffmpeg',['-nostdin','-v','error','-ss',String(start),'-i',main,'-t','2.8','-c','copy',file]);
    return file;
  });
  await start();
  const text = '---\nname: quiet-story\ndescription: Quiet cinematic storytelling.\n---\nStart from a specific moment. Preserve pauses.';
  const {token,skill} = await post('/preview',{folder:'Quiet',files:[{path:'SKILL.md',text}]});
  await post('',{action:'install',token});
  await page.close();
  await start();
  const gate = path.join(root,'pause');
  await writeFile(gate,'');
  await writeFile(path.join(root,'reply.json'),JSON.stringify({reply:pitch,gate:'pause'}));
  await page.choose('.nv-add',recordings);
  await wait('Private-2.mp4');
  await page.press('.nv-options button[aria-label^="Editing mode"]');
  await page.press('.direction-menu:popover-open button:nth-of-type(2)');
  await page.press('[aria-label="Describe your video"]');
  await page.type('Make a quiet cinematic story.');
  await wait('quiet-story');
  await capture('new');
  await page.press('.nv-create');
  await page.waitFor(q('.cue-work-overlay')+'?.innerText.includes("Waiting for Claude Code")');
  await capture('working');
  await rm(gate);
  await wait(pitch.question);
  await page.waitFor(q(screen+' video')+'?.readyState>=2 && document.querySelectorAll(".draft-stage .shot-card").length===3');
  await capture('a');
  assert.equal(await page.evaluate(q('.cue-work-state')+'.innerText'),'Preview · Keep to save');
  assert.equal(await page.evaluate('!!'+q('.cue-export-button')+'?.offsetWidth'),false);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),[]);
  assert.match((await calls())[0].input,/Preserve pauses/);
  assert.doesNotMatch((await calls())[0].input,/Private-|observations":/);
  assert.deepEqual((await calls())[0].images,[]);
  assert.equal(JSON.parse((await calls())[0].input.trim().split('\n').at(-1)).edit.sources.length,3);
  await click(preview,'Opening B');
  await page.waitFor(q(screen+' video')+'?.readyState>=2 && '+q(preview+' footer')+'?.innerText.includes("Shot 3")');
  await capture('b');
  await page.press('[aria-label="Play preview"]');
  await page.waitFor(q('[aria-label="Preview playhead"]')+'.valueAsNumber>3');
  await page.press('.draft-stage .shot-card:nth-child(2) .shot-jump');
  await page.waitFor(q('[aria-label="Preview playhead"]')+'.valueAsNumber===60');
  await model({text:'More time for the middle shot.',operations:[{op:'clip',id:'clip2',set:{out:1.5}}]});
  await page.press(screen);
  await page.press('.comment-box textarea');
  await page.type('Let this shot breathe.');
  await capture('pin');
  await page.key('Enter',4);
  await wait('More time for the middle shot.');
  await wait('Compare previous');
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),[]);
  assert.equal((await calls()).length,2);
  assert.match((await calls())[1].input,/Edit only clip2/);
  await wait('Pinned at 0:02.00');
  assert.equal(await page.evaluate('document.body.innerText.includes("into the cut,")'),false);
  assert.equal(await page.evaluate('document.querySelectorAll(".draft-ruler i").length'),1);
  await capture('revised');
  await click(preview,'Keep & lock opening');
  await page.waitFor(ready+' && __studio.edit.clips.length===3 && !!'+q('[aria-label="Unlock shot 1"]'));
  const kept = await page.evaluate('__studio.edit');
  assert.equal(kept.clips[0].visuals[0].src,kept.clips[2].src);
  assert.equal(kept.clips[1].out,1.5);
  assert.equal(await page.evaluate('__studio.undoDepth'),1);
  assert.deepEqual(page.errors,[]);
  await page.waitFor(q('.cue-work-state')+'?.innerText.includes("Applied") && !!'+q('.cue-export-button')+'?.offsetWidth');
  await capture('kept');
  console.log('ok    Three recordings, automatic lead, A/B playback, scoped pin revision and one Keep');
} catch (error) {
  if (page) {
    console.error(await page.evaluate('document.body.innerText.slice(-1500)').catch(()=>''),page.errors);
    await capture('failure').catch(()=>{});
  }
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
  console.log('Screenshots',shots);
}
