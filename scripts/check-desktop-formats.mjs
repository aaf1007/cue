// Run after build:desktop. The synthetic source and saved copies live in an isolated profile.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cueRequest, makeCueRoot, pressText, startCue} from './desktop-test.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const root = await makeCueRoot();
const screenshots = process.argv.includes('--screenshots') && await mkdtemp(path.join(tmpdir(),'cue-format-'));
const staged = !process.argv.includes('--packaged');
let page;
const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const ready = '!!window.__studio?.edit && !__studio.dirty && !__studio.saving';
const width = '[aria-label="Width in pixels"]';
const height = '[aria-label="Height in pixels"]';
async function capture(name) {
  if (!screenshots) return;
  await page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
  await writeFile(path.join(screenshots,name+'.png'),await page.screenshot());
}
async function choose(label, option) {
  const el = q('[aria-label="'+label+'"]');
  await page.waitFor('!!'+el);
  await page.evaluate('(()=>{const e='+el+';e.value='+JSON.stringify(option)+';e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  await page.waitFor(el+'.value==='+JSON.stringify(option));
}
async function enter(selector,n) {
  await page.press(selector);
  await page.key('a',4,['selectAll']);
  await page.send('Input.insertText',{text:String(n)});
  await page.waitFor(q(selector)+'.value==="'+n+'"');
}
async function size(w,h) {
  await page.waitFor(ready+' && __studio.edit.width==='+w+' && __studio.edit.height==='+h,
    {timeout:30000,what:'saved '+w+' × '+h});
}
async function render(w,h,project) {
  await size(w,h);
  const video = await exportDesktopCut(page,'/api/project/'+project,path.join(root,'videos',project));
  const data = JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries',
    'stream=width,height,nb_frames','-of','json',video],{encoding:'utf8'}));
  const stream = data.streams[0];
  assert.deepEqual([stream.width,stream.height,Number(stream.nb_frames)],[w,h,18]);
  const pixels = execFileSync('ffmpeg',['-v','error','-i',video,'-frames:v','1','-vf','scale=64:64:flags=area',
    '-pix_fmt','gray','-f','rawvideo','pipe:1']);
  const row = i => pixels.subarray(i*64,(i+1)*64);
  assert.ok(Math.max(...row(32))>160);
  if (w/h<16/9) {
    assert.ok(Math.max(...row(1),...row(62))<8,'Fit should preserve the entire clip with black bars');
  } else assert.ok(Math.max(...row(1),...row(62))>160,'The matching canvas should have no bars');
  console.log('ok    Export '+w+' × '+h+' with all 18 frames');
}
async function launch() {
  page = await startCue({root,staged});
  await page.viewport(1330,870);
  await page.waitFor('!!document.querySelector(".cue-desktop")');
}
try {
  if (screenshots) console.log('Evidence',screenshots);
  const file = path.join(root,'Canvas.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=640x360:r=30:d=0.6',
    '-c:v','libx264','-pix_fmt','yuv420p',file]);
  await launch();
  await page.waitFor('!!'+q('.nv-add'));
  await page.press('.cue-nav-footer .cue-nav-link');
  await pressText(page,'.cue-settings-nav button','New videos');
  await choose('Default canvas','custom');
  await enter('.pref-content '+width,1280);
  await enter('.pref-content '+height,720);
  await capture('settings');
  await pressText(page,'.cue-bar button','Done');
  await page.waitFor(q('[aria-label="Format"]')+'?.value==="custom"');
  assert.equal(await page.evaluate(q(width)+'.value'),'1280');
  await choose('Format','feed');
  await choose('Format','custom');
  await enter(width,641);
  assert.equal(await page.evaluate(q('.nv-manual')+'.disabled'),true);
  await enter(width,512);
  await enter(height,640);
  await page.press('[aria-label="Swap width and height"]');
  assert.equal(await page.evaluate(q(width)+'.value'),'640');
  await page.choose('.nv-add',file);
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Canvas.mp4")');
  await capture('new');
  await page.press('.nv-manual');
  await size(640,512);
  await page.press('.bin-add');
  await page.waitFor(ready+' && __studio.edit.clips.length===1');
  await page.press('[aria-label="Transform"]');
  await pressText(page,'[aria-label="Clip framing"] button','Fit');
  await page.waitFor(ready+' && __studio.edit.clips[0].fit==="fit"');
  await page.waitFor('document.querySelector(".player-wrap video")?.readyState>=2');
  await capture('fitted');
  const {videos:[video]} = await cueRequest(page,'/api/desktop/library');
  const saved = () => readFile(path.join(root,'videos',video.id,'edit.json'),'utf8').then(JSON.parse);
  const original = await saved();
  await page.press('.tb-frame');
  await capture('editor');
  await page.press('.frame-match');
  await page.press('.frame-apply');
  await size(640,360);
  await page.key('z',4);
  await size(640,512);
  assert.deepEqual(await saved(),original);
  await page.key('z',12);
  await size(640,360);
  await page.press('.tb-frame');
  await choose('Canvas format','square');
  await page.press('.frame-apply');
  await size(1080,1080);
  assert.deepEqual(await saved(),{...original,width:1080,height:1080});
  await page.press('.tb-frame');
  await enter('.frame-options '+width,720);
  await enter('.frame-options '+height,480);
  await page.press('.frame-apply');
  await size(720,480);
  assert.deepEqual(page.errors,[]);
  await page.close();
  await launch();
  await size(720,480);
  assert.deepEqual(await saved(),{...original,width:720,height:480});
  await capture('reopen');
  console.log('ok    Settings, custom pixels, validation, swap, match clip, undo, redo, presets and reopen');
  if (process.argv.includes('--export')) {
    await render(720,480,video.id);
    for (const [format,w,h] of [['feed',1080,1350],['square',1080,1080],['landscape4k',3840,2160]]) {
      await page.press('.tb-frame');
      await choose('Canvas format',format);
      await page.press('.frame-apply');
      await render(w,h,video.id);
    }
  }
  assert.deepEqual(page.errors,[]);
} catch (error) {
  if (page) {
    await capture('failure').catch(()=>{});
    console.log(await page.evaluate('document.body.innerText.slice(0,600)').catch(()=>''),page.errors.slice(0,2));
  }
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true});
}
