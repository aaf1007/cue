// Run after npm run build:desktop. The entire desktop profile, library and
// exported movie live under the harness's disposable root.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {makeCueRoot,startCue,pressText,cueRequest} from './desktop-test.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const root = await makeCueRoot();
const ffmpeg = path.resolve('dist/desktop/tools/ffmpeg');
let page;
const shot = async name => {
  if (process.env.CUE_STUDIO_SHOTS) await writeFile(path.join(process.env.CUE_STUDIO_SHOTS,name+'.png'),await page.screenshot());
};
const button = text => pressText(page,'.edit-studio button',text);
const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const scrub = (label,frame) => page.evaluate(`(() => {
  const slider = document.querySelector('input[aria-label="' + ${JSON.stringify(label)} + '"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,${frame});
  slider.dispatchEvent(new Event('input',{bubbles:true}));
})()`);
const clean = '!__studio.dirty && !__studio.saving && !document.querySelector(".edit-studio")';
const waitReady = () => page.waitFor(q('.edit-studio .studio-panel') + '?.offsetWidth && ' +
  q('.match-players figure video') + '?.readyState >= 2',{timeout:30000,what:'synchronized match preview'});
const create = (name,graph,frequency) => {
  const file = path.join(root,name+'.mp4');
  execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',graph,
    '-f','lavfi','-i','sine=frequency='+frequency+':duration=5','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file]);
  return file;
};
try {
  const host = create('Main','color=c=blue:s=360x640:r=30:d=5,drawbox=x=0:y=0:w=12:h=ih:color=white:t=fill',400);
  const insert = create('Screen','color=c=lime:s=640x360:r=30:d=4',1200);
  const ref = create('Example','color=c=red:s=360x640:r=30:d=0.5[a];color=c=white:s=360x640:r=30:d=0.5[b];'+
    'color=c=yellow:s=360x640:r=30:d=1[c];[a][b][c]concat=n=3:v=1:a=0',800);
  page = await startCue({root,staged:true});
  await page.viewport(1280,800);
  await page.choose('.nv-add',host);
  await page.choose('.nv-add',insert);
  await page.choose('.nv-example button',ref);
  await page.waitFor(q('.nv-example span') + '?.innerText === "Example.mp4"');
  await page.press('.nv-inner .cue-choices label:last-child input');
  await shot('setup');
  await page.press('.nv-create');
  await waitReady();
  const {videos:[video]} = await cueRequest(page,'/api/desktop/library');
  assert.equal(video.mediaIds.length,2);
  assert.equal(await page.evaluate('__studio.edit.clips.length'),0);
  await page.press('.match-lane button:nth-child(2)');
  await page.waitFor(q('.match-players figure video') + '?.currentTime > .4');
  await shot('match');
  await page.press('.match-player [aria-label="Play video"]');
  await page.waitFor(q('input[aria-label="Compare at time"]') + '.valueAsNumber >= 70');
  await page.press('.match-player [aria-label="Pause video"]');
  await page.waitFor(`(() => {
    const reference = document.querySelector('.match-players figure video');
    const frame = document.querySelector('input[aria-label="Compare at time"]').valueAsNumber;
    return reference.paused && reference.muted && reference.loop &&
      Math.abs(reference.currentTime/reference.duration - (frame%60)/60) < .02;
  })()`,{what:'paused reference aligned to the second repetition'});
  await page.press('.match-lane button:nth-child(5)');
  await page.waitFor(q('input[aria-label="Compare at time"]') + '.valueAsNumber === 75 && Math.abs(' +
    q('.match-players figure video') + '.currentTime - .5) < .04');
  console.log('ok    The muted reference loops with the same shot timing during playback and scrubbing');
  await page.press('[aria-label="Style name"]');
  await page.type('Local sample');
  await button('Save style');
  await page.waitFor(q('.studio-save') + '?.innerText.includes("Saved")');
  await button('Apply match');
  await page.waitFor(clean+' && __studio.edit.clips.length === 1');
  const clip = await page.evaluate('__studio.edit.clips[0]');
  assert.equal(clip.out,5);
  assert.deepEqual(clip.visuals.map(item => item.from),[15,75,135]);
  assert.ok(!clip.muted && clip.visuals.some(v => v.kind === 'screen' && v.src.endsWith('Screen.mp4')),JSON.stringify(clip));
  assert.ok(!JSON.stringify(clip).includes('Example'));
  console.log('ok    Local match aligned, saved as a style and applied over the full take',clip.visuals);
  await page.press('.studio-open');
  await button('Script');
  await page.press('.match-lane button');
  await page.waitFor(q('.studio-panel')+'.innerText.includes("Remove visual")');
  await shot('script');
  await button('Remove visual');
  await button('B-roll');
  await scrub('Script time',135);
  await button('Remove visual');
  await scrub('Script time',105);
  await button('Punch-in');
  await button('Cover');
  await button('Keep editing');
  await button('Apply changes');
  await page.waitFor(clean+' && __studio.edit.clips[0].visuals[0].kind === "broll"');
  // Seeking the camera video directly bypasses the timeline and never evaluates effects.
  const width = async frame => {
    await scrub('Playhead',frame);
    await page.waitFor('__studio.frame === ' + frame);
    await shot('workspace-'+frame);
    return page.evaluate('document.querySelector(".canvas video").getBoundingClientRect().width');
  };
  const beforePunch = await width(104);
  const duringPunch = await width(105);
  assert.ok(beforePunch > 0 && Math.abs(duringPunch / beforePunch - 1.12) < .005);
  await page.press('.cue-toggle-timeline');
  await page.waitFor(q('.tl-visuals button')+'?.offsetWidth > 0');
  await shot('timeline');
  const before = await page.evaluate('__studio.edit');
  await page.press('.studio-open');
  await button('Cover');
  await page.waitFor('document.querySelectorAll(".cover-choices:first-of-type canvas").length === 4 && !'+
    q('.edit-studio [role=status]'),{timeout:90000,what:'four rendered frames'});
  await scrub('Custom cover time',120);
  await button('Use 4.00 s');
  await page.waitFor('document.querySelectorAll(".cover-choices:first-of-type canvas").length === 5');
  await page.press('[aria-label="Cover headline"]');
  await page.key('a',4,['selectAll']);
  await page.type('My headline');
  await button('Editorial');
  await shot('cover');
  assert.ok(await page.evaluate(`(() => {
    const box = document.querySelector('.edit-studio .cue-request-content').getBoundingClientRect();
    const actions = document.querySelector('.studio-panel > .studio-actions:last-child');
    return actions.getBoundingClientRect().bottom <= box.bottom;
  })()`),'The custom frame should keep both PNG buttons visible');
  await button('Grid');
  await shot('grid');
  // Capture only the test window's PNGs before the native download dialog.
  await page.evaluate(`window.sizes = []; HTMLAnchorElement.prototype.click = async function() {
    const image = await createImageBitmap(await (await fetch(this.href)).blob());
    sizes.push([image.width,image.height]);image.close();
  }; true`);
  await button('Save portrait PNG');
  await page.waitFor('sizes.length===1',{timeout:45000});
  await button('Save feed PNG');
  await page.waitFor('sizes.length===2',{timeout:45000});
  assert.deepEqual(await page.evaluate('sizes'),[[1080,1920],[1080,1350]]);
  await page.press('.edit-studio [aria-label=Close]');
  assert.deepEqual(await page.evaluate('__studio.edit'),before);
  console.log('ok    Both PNGs decoded at target size with the timeline unchanged');
  const file = await exportDesktopCut(page,'/api/project/'+video.id,path.join(root,'videos',video.id));
  const rgb = execFileSync(ffmpeg,['-v','error','-i',file,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.equal(rgb.length,150*3);
  assert.ok(rgb[2]>170 && rgb[3*(clip.visuals[0].from+5)+1]>170, 'Expected the blue take and green cutaway');
  // The left white stripe of the camera frame is cropped only during the punch-in.
  const edge = execFileSync(ffmpeg,['-v','error','-i',file,'-vf','crop=10:10:8:500,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.ok(edge[3*104]>175 && edge[3*105]<80 && edge[3*105+2]>175,'Punch-in on the same frame as the editor');
  console.log('ok    Workspace and export both punch in at frame 105');
  const audio = execFileSync(ffmpeg,['-v','error','-i',file,'-ac','1','-ar','8000','-f','s16le','-']);
  const tone = hz => {
    let a=0,b=0;
    for(let i=0;i<audio.length/2;i++){
      const x = audio.readInt16LE(i*2);
      a+=x*Math.sin(2*Math.PI*hz*i/8000);b+=x*Math.cos(2*Math.PI*hz*i/8000);
    }
    return Math.hypot(a,b);
  };
  assert.ok(audio.length >= 4.98*16000 && tone(400)>tone(1200)*100 && tone(400)>tone(800)*100);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Rendered all 150 frames, found the silent cutaway and verified the main audio only');
  await page.press('[aria-label="Back to Agent"]');
  await page.press('.cue-nav-list > button:first-child');
  await page.waitFor(q('.nv-add')+'?.offsetWidth > 0');
  await page.choose('.nv-add',host);
  await page.evaluate(`(() => {
    const picker = document.querySelector('.nv-options select[aria-label="Style"]');
    picker.value = Array.from(picker.options).find(option => option.textContent === 'Local sample').value;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await page.waitFor(q('.nv-inner .cue-match-controls')+'?.offsetWidth > 0');
  await page.press('.nv-create');
  await page.waitFor(q('.studio-panel')+'?.innerText.includes("3 reference shots")');
  assert.equal(await page.evaluate('document.querySelectorAll(".match-players figure").length'),1);
  await button('Apply match');
  await page.waitFor(clean + ' && __studio.edit.clips[0]?.visuals[0]?.kind === "punch"');
  assert.deepEqual(await page.evaluate('__studio.edit.clips[0].visuals.map(v => v.from)'),[15,75,135]);
  await page.key('z',4);
  await page.waitFor(clean + ' && __studio.edit.clips.length === 0');
  assert.deepEqual(page.errors,[]);
  console.log('ok    Reused measurements in a new edit without the file and undid the entire match');
} catch (error) {
  if (page) {
    console.error(await page.evaluate('document.querySelector("dialog[open]")?.innerText || document.body.innerText'),page.errors);
    await shot('failure');
  }
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true});
}
