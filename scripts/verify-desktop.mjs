// Launch the actual app with a throwaway profile, videos and PATH. No development server or provider.
import assert from 'node:assert/strict';
import {readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {bindMotion} from '../shared/originalMotion.ts';
import {parseArgs} from 'node:util';
import {defaultApp, desktopSample, makeCueRoot, verifyCut, startCue} from './desktop-test.mjs';
import {assertDisconnected, installedMiB, RSS_LIMITS, sampleMemory} from './desktopMetrics.ts';
import {checkDesktopMotion} from './desktop-motion.mjs';
import {cameraSample, checkCameraProxy, checkCameraPreview, checkCameraOutput} from './desktop-camera.mjs';

const {values} = parseArgs({options:{
  app:{type:'string'}, keep:{type:'boolean'}, staged:{type:'boolean'}, offline:{type:'boolean'}, camera:{type:'boolean'},
}});
const {keep, staged, offline, camera, app = defaultApp} = values;
assert.ok(!staged || values.app === undefined, 'Choose either --staged or --app.');
const root = await makeCueRoot();
const launch = () => startCue({root, staged, offline, app, welcome:true});

async function exercise() {
  const sample = camera ? cameraSample(root) : desktopSample(root);
  console.log(offline ? 'Checking non-loopback interfaces at both ends of the run' : 'Network interfaces unrestricted');
  console.log(RSS_LIMITS);
  let page = await launch();
  try {
    assert.equal(await page.evaluate('typeof window.require + "/" + typeof window.process'), 'undefined/undefined');
    assert.deepEqual(await page.evaluate('fetch("/api/projects").then(r=>r.json())'), []);
    await page.press('[data-shot=Swell]');
    await page.press('[data-seek=Swell]');
    await page.press('.welcome-skill');
    await page.waitFor('document.querySelector(".welcome-postcard")?.textContent === "One more wave"');
    await page.press('[data-tool=Direct]');
    await page.press('.welcome-direct');
    await page.press('[data-tool=Trim]');
    await page.press('.welcome-trim input');
    await page.key('End');
    await page.waitFor('document.querySelector(".welcome-trim output")?.textContent === "2s"');
    await page.press('[data-tool=Draw]');
    await page.press('.welcome-stamp');
    await page.waitFor('!!document.querySelector(".welcome-ink [data-ink-stroke]")');
    await page.press('.welcome-primary');
    await page.press('.welcome-link');
    await page.press('.welcome-switches [aria-label="Add stills"]');
    await page.waitFor('document.querySelector(".welcome-receipt")?.innerText.includes("1 still")');
    await page.press('.welcome-skip');
    await page.waitFor('!!document.querySelector("[data-view=new] .nv-page")');
    assert.equal(await page.evaluate('localStorage.getItem("cue.desktop.preferences.v1")'), null);
    assert.deepEqual(await page.evaluate('fetch("/api/projects").then(r=>r.json())'), []);
    console.log('ok    Practice and sharing example left projects and account preferences untouched');
    assert.equal(await page.evaluate('document.querySelector(".cue-desktop")?.dataset.view'), 'new');
    await page.press('[aria-label="Describe your video"]');
    await page.type('Find the laugh');
    await page.choose('.nv-add', sample);
    await page.waitFor(`document.querySelector(".nv-page").innerText.includes(${JSON.stringify(path.basename(sample))})`);
    await page.press('.nv-manual');
    await page.waitFor('window.__studio?.edit && document.querySelector("[data-view=timeline]") != null');
    const {projects, videos} = await page.evaluate('fetch("/api/desktop/library").then(r=>r.json())');
    assert.equal(projects.length,1);
    assert.equal(videos.length,1);
    const {id:project, projectId, brief} = videos[0];
    assert.equal(projectId, projects[0].id);
    assert.notEqual(projectId, project);
    assert.equal(brief,'Find the laugh');
    const folder = path.join(root, 'videos', project);
    const endpoint = '/api/project/' + project;
    const saved = async () => JSON.parse(await readFile(path.join(folder, 'edit.json'), 'utf8'));
    await page.waitFor('document.querySelector(".bin-thumb img")?.naturalWidth', {timeout: 45000});
    const src = 'raw/' + path.basename(sample);
    assert.deepEqual(await readFile(path.join(root, 'videos', projectId, src)), await readFile(sample));
    if (camera) await checkCameraProxy({page, root, projectId, src});
    const partial = await page.evaluate(`(async () => {
      const r = await fetch(${JSON.stringify('/media/' + project + '/' + src)}, {headers:{Range:'bytes=0-7'}});
      return [r.status,(await r.arrayBuffer()).byteLength];
    })()`);
    assert.deepEqual(partial, [206,8]);
    console.log('ok    Created project, imported recording, decoded thumbnail and served media ranges');

    // Exercise a cut with real gaps in the source. Magenta frames in the gaps must never reach the export.
    const caption = {id:'words', kind:'caption', text:'one by one', clip:'hook', dur:3, enter:'none', exit:'none',
      follow:{type:'highlight', at:[0,0.4,0.8]}};
    caption.originalMotion = bindMotion(caption, {
      version:1, timing:{relativeTo:'caption', offset:0, duration:2},
      layers:[{path:[['M',0,1.1],['Q',0.5,1.4,1,1.05]], color:'#00ffef', width:10,
        keys:[{at:0,draw:0},{at:0.25,draw:1},{at:1,draw:1}]}],
    }, {first:0,count:3,fps:30});
    const edit = {...await saved(), texts:[caption], clips:[
      {id:'hook',src,in:0,out:4}, {id:'story',src,in:5,out:13}, {id:'laugh',src,in:14,out:17},
    ]};
    const response = await page.evaluate(`fetch('${endpoint}/edit', {method:'PUT',headers:{'Content-Type':'application/json',
        'X-Base-Hash':__studio.savedHash},body:JSON.stringify(${JSON.stringify(edit)})}).then(async r=>r.ok?'saved':r.text())`);
    assert.equal(response, 'saved');
    await page.send('Page.reload');
    const ready = 'window.__studio?.edit?.clips?.length === 3 && document.querySelector(".player-wrap video")?.readyState >= 2';
    await page.waitFor(ready, {timeout:30000});
    await page.waitFor('!!document.querySelector("[data-film=strip]")', {what:'packaged FFmpeg timeline filmstrip',timeout:35000});
    const before = await saved();
    const clean = '!__studio.dirty && !__studio.saving';
    const edge = await page.point('[data-clip-id="hook"] .handle.r');
    await page.mouse('mouseMoved', edge.x, edge.y);
    await page.mouse('mousePressed', edge.x, edge.y);
    await page.mouse('mouseMoved', edge.x - 30, edge.y);
    await page.waitFor('__studio.dirty && __studio.holding');
    const canClose = 'dispatchEvent(new Event("beforeunload", {cancelable:true}))';
    assert.equal(await page.evaluate(canClose), false, 'Closing during a trim must warn about the pending save');
    await page.mouse('mouseReleased', edge.x - 30, edge.y);
    await page.waitFor('__studio.edit.clips[0].out < 4 && '+clean);
    await page.press('button[aria-label="Undo"]');
    await page.waitFor('__studio.edit.clips[0].out === 4 && '+clean);
    assert.equal(await page.evaluate(canClose), true, 'Clean edits should close without a warning');
    await page.press('[data-clip-id="laugh"]');
    await page.key('Backspace');
    await page.waitFor('__studio.edit.clips.length === 2 && '+clean);
    assert.deepEqual((await saved()).clips, before.clips.slice(0,2));
    await page.press('button[aria-label="Undo"]');
    await page.waitFor('__studio.edit.clips.length === 3 && '+clean);
    assert.deepEqual(await saved(), before);
    console.log('ok    Trim, undo, remove 90 frames and restore all 450 frames');
    await page.close();
    page = await launch();
    assert.equal(await page.evaluate('!!document.querySelector(".cue-welcome")'), false);
    await page.waitFor(ready, {timeout:30000});
    assert.deepEqual(await page.evaluate('__studio.edit'), before);
    assert.equal(await page.evaluate('document.querySelector(".cue-desktop").dataset.view'), 'agent');
    const playback = sampleMemory(page.pid);
    try {
      await page.evaluate('__studio.player.seekTo(0); __studio.player.play()');
      await page.waitFor('__studio.frame >= 45', {what: 'playback to advance 45 frames'});
      await page.evaluate('__studio.player.pause()');
    } finally {
      console.log('Playback', playback());
    }
    if (camera) await checkCameraPreview(page, root);
    await page.evaluate('__studio.player.seekTo(30)');
    await page.waitFor('__studio.frame === 30');
    await page.evaluate('window.testPlayer = __studio.player');
    await writeFile(path.join(root,'preview.png'), await page.screenshot());
    await page.press('.cue-video-bar [aria-label="Show tracks"]');
    await page.waitFor('!!document.querySelector("[data-clip-id=hook]")');
    assert.equal(await page.evaluate('testPlayer === __studio.player && __studio.frame === 30'), true);
    console.log('ok    Reopened the same edit with motion');
    const renderStart = performance.now();
    const exporting = sampleMemory(page.pid);
    try {
      await page.press('[data-render]');
      await page.press('[data-confirm-export]');
      const result = await page.waitFor(`(async () => {
        const status = await fetch('${endpoint}/render').then(r=>r.json());
        return status && ['done','error','cancelled'].includes(status.stage) && status;
      })()`, {timeout:240000, interval:400, what:'the packaged renderer to complete the MP4'});
      assert.equal(result.stage,'done', JSON.stringify(result));
      await page.press('dialog[aria-label="Export complete"] [aria-label="Close export"]');
    } finally {
      console.log('Export', exporting());
    }
    console.log('ok    Packaged export in', Math.round(performance.now()-renderStart), 'ms');
    const list = await page.evaluate(`fetch('${endpoint}/exports').then(r=>r.json())`);
    assert.equal(list.exports.length,1);
    const output = path.join(folder,list.exports[0].file);
    verifyCut(output);
    if (camera) checkCameraOutput(output);
    assert.deepEqual(page.errors, []);
    console.log('ok    MP4 frames, motion and audio');
    await checkDesktopMotion({page, root, project, folder, src});
    assert.deepEqual(page.errors, []);
    if (!staged) console.log('Installed MiB', installedMiB(app));
  } catch (error) {
    const text = await page.evaluate('document.body.innerText.slice(-600)').catch(()=>null);
    if (text) console.error(text);
    console.error(page.errors.slice(-4));
    if (keep) await page.screenshot().then(png=>writeFile(path.join(root,'failure.png'),png)).catch(()=>{});
    throw error;
  } finally {
    await page.close();
    if (offline) await assertDisconnected();
  }
}

try {
  await exercise();
} finally {
  if (keep) console.log('Isolated check:', root);
  else await rm(root, {recursive:true,force:true,maxRetries:5});
}
