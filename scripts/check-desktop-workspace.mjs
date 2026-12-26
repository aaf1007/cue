// Drive the same Mac shell used by creators. A new isolated profile never sees an installed agent or a real library.
import assert from 'node:assert/strict';
import {readdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {desktopSample, makeCueRoot, startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const keep = process.argv.includes('--keep');
const launch = () => startCue({root, staged:process.argv.includes('--staged')});
const file = desktopSample(root);
const html = name => JSON.stringify(name);
const view = name => 'document.querySelector(".cue-desktop")?.dataset.view === ' + html(name);
const clean = '!__studio.dirty && !__studio.saving';
const byText = (scope, text) => `Array.from(document.querySelectorAll(${html(scope)})).find(b=>b.offsetWidth && b.innerText.trim()===${html(text)})`;
let page;
async function button(scope, text) {
  const expression = byText(scope,text);
  const point = await page.waitFor(`(() => {
    const item = ${expression};
    if (!item || item.disabled) return;
    item.scrollIntoView({block:'nearest'});
    const r = item.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
    if (item.contains(document.elementFromPoint(x,y))) return {x, y};
  })()`, {what:scope + ' ' + text});
  await page.click(point.x, point.y);
}
async function shot(name) {
  await page.evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
  const width = await page.evaluate('document.documentElement.scrollWidth-innerWidth');
  assert.ok(width <= 1, name + ' overflowed the window by ' + width);
  if (keep) await writeFile(path.join(root, name+'.png'), await page.screenshot());
}
async function type(selector,text) {
  await page.press(selector);
  await page.key('a',4,['selectAll']);
  await page.type(text);
}
const library = () => page.evaluate('fetch("/api/desktop/library").then(r=>r.json())');
const editorReady = '!!window.__studio?.edit && !!document.querySelector(".cue-workspace .edit:not(.edit-loading)")';
const preview = 'document.querySelector(".player-wrap video")?.readyState >= 2';
const message = '[aria-label="Message Cue"]';
const title = '[aria-label="Video title"]';
const brief = '[aria-label="Describe your video"]';
const nav = '.cue-nav-list > button';
const draft = 'Find the laugh and hold it for a beat.';
const first = 'The ten users';
async function run() {
  page = await launch();
  await page.viewport(1440,855);
  await page.waitFor('document.querySelector(".nv-page")?.offsetWidth > 0');
  await shot('new');
  await type(brief,draft);
  await button(nav,'Library');
  await page.waitFor(view('library'));
  await button(nav,'Styles');
  await page.waitFor('document.querySelectorAll(".style-cover").length === 6');
  await shot('styles');
  await page.press('.cue-nav-footer .cue-nav-link');
  await page.waitFor('!!document.querySelector(".cue-settings-nav")');
  await shot('settings');
  await page.press('.pref-swatches [data-swatch="purple"]');
  await button('.cue-bar button','Done');
  await page.waitFor(view('styles'));
  await page.key('n',4);
  await page.waitFor(view('new'));
  assert.equal(await page.evaluate(`document.querySelector('${brief}').value`), draft);
  await page.choose('.nv-add',file);
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Numbered source.mp4")');
  await type(title,first);
  await page.press('.nv-create');
  await page.waitFor(editorReady);
  assert.equal(await page.evaluate(view('agent')),true);
  const {videos:[a], projects:[project]} = await library();
  assert.equal(a.title,first);
  assert.equal(a.brief,draft);
  assert.equal(a.mediaIds.length,1);
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),draft);
  await shot('agent-empty');
  console.log('ok    Preserved the brief through browsing and created a video without sending a request');
  await page.press('button[aria-label="Find a moment"]');
  await page.press('.cm-source');
  await type('[aria-label="In seconds"]','5');
  await type('[aria-label="Out seconds"]','13');
  await shot('find');
  await page.press('.cm-audition .cue-primary');
  await page.waitFor('__studio.edit.clips.length === 1 && ' + clean + ' && ' + preview);
  const clip = await page.evaluate('__studio.edit.clips[0]');
  assert.equal(clip.in,5);
  assert.equal(clip.out,13);
  await page.key('z',4);
  await page.waitFor('__studio.edit.clips.length === 0 && ' + clean);
  assert.equal(await page.evaluate('!!document.querySelector("dialog.cue-moments[open]")'),false,'Undo reopened Find a moment');
  await page.key('z',12);
  await page.waitFor('__studio.edit.clips.length === 1 && ' + clean + ' && ' + preview);
  assert.deepEqual(await page.evaluate('__studio.edit.clips[0]'),clip);
  console.log('ok    Moment approval is a single undo step and the picker stays closed');
  await page.evaluate('__studio.player.seekTo(56); window.originalPlayer = __studio.player; true');
  await page.waitFor('__studio.frame === 56');
  await shot('agent');
  await button('.cue-range-tools button','Select range');
  await page.evaluate('__studio.player.seekTo(90)');
  await page.waitFor('__studio.frame === 90');
  await button('.cue-range-tools button','Set end here');
  await page.waitFor('document.querySelector(".cue-chat-target").innerText.includes("0:03")');
  await button('.cue-range-tools button','Comment here');
  await type('.comment-new textarea','Keep this reaction.');
  await page.key('Enter',4);
  await page.waitFor('__studio.edit.comments?.length === 1 && ' + clean);
  await button('.cue-cut-head button','Back to chat');
  await type(message,'A private second draft');
  const state = await page.evaluate('[__studio.frame,__studio.selection,__studio.undoDepth,__studio.savedHash]');
  await page.press('[aria-label="Edit timeline"]');
  await page.waitFor('!!document.querySelector(".timeline")');
  const sameState = async () => {
    assert.equal(await page.evaluate('__studio.player === originalPlayer'),true);
    assert.deepEqual(await page.evaluate('[__studio.frame,__studio.selection,__studio.undoDepth,__studio.savedHash]'),state);
  };
  await sameState();
  await shot('timeline');
  await page.press('[aria-label="Back to Agent"]');
  await page.waitFor(view('agent'));
  await sameState();
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A private second draft');
  await page.press('[aria-label="Saved versions"]');
  await page.waitFor('!!document.querySelector(".versions")');
  await page.press('[aria-label="Close versions"]');
  await button(nav,'Styles');
  await page.press('[aria-label="Customize Serif"]');
  await page.waitFor('document.querySelector(".style-studio video")?.readyState >= 2');
  await shot('style-edit');
  await button('.style-bar button','Apply style');
  await page.waitFor(view('agent') + ' && __studio.edit.preset?.id==="serif" && ' + clean);
  await page.key('z',4);
  await page.waitFor('__studio.edit.preset?.id!=="serif" && '+clean);
  console.log('ok    Auditioned a manual moment, selected a range, commented, switched views with the same player, applied a style and undid it');
  await page.viewport(760,610);
  await shot('narrow');
  await page.viewport(1440,855);
  await button(nav,'Library');
  await page.waitFor('!!document.querySelector(".cl-still")');
  await shot('library');
  await page.press('.cl-still');
  await button('.cl-order ~ button, .cl-order + button, .cue-page button','New video');
  await page.waitFor(view('new'));
  await type(title,first);
  await type(brief,'A separate opening');
  await page.press('.nv-create');
  await page.waitFor(editorReady + ' && __studio.edit.clips.length === 0');
  const {videos} = await library();
  assert.equal(videos.length,2);
  const b = videos.find(v => v.id !== a.id);
  assert.equal(b.title,a.title);
  assert.equal(b.projectId,a.projectId);
  assert.deepEqual(b.mediaIds,a.mediaIds);
  assert.deepEqual(await readdir(path.join(root,'videos',project.id,'raw')), [path.basename(file)]);
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A separate opening');
  const firstButton = '.cue-recent button[aria-label*="00:08"]';
  await page.press(firstButton);
  await page.waitFor('__studio.edit.clips.length === 1 && ' + preview);
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A private second draft');
  assert.deepEqual(page.errors,[]);
  await page.close();
  page = await launch();
  await page.waitFor(editorReady + ' && ' + preview);
  assert.equal(await page.evaluate('document.querySelector(".cue-desktop").dataset.accent'), 'purple');
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A private second draft');
  assert.equal(await page.evaluate('__studio.edit.comments[0].text'),'Keep this reaction.');
  const other = JSON.parse(await readFile(path.join(root,'videos',b.id,'edit.json'),'utf8'));
  assert.deepEqual(other.clips,[]);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Two same-title videos keep independent edits and drafts, sharing one recording after relaunch');
}
try {
  await run();
} catch (error) {
  if (page) {
    console.error(await page.evaluate('document.body.innerText.slice(-1100)').catch(()=>''));
    console.error(page.errors);
    if (keep) await page.screenshot().then(image=>writeFile(path.join(root,'failure.png'),image)).catch(()=>{});
  }
  throw error;
} finally {
  await page?.close();
  if (keep) console.log('Evidence:',root);
  else await rm(root,{recursive:true,force:true,maxRetries:5});
}
