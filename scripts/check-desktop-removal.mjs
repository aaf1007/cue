// End-to-end guards that span the editor's unsaved history, the Library and the server.
// Temporary footage and pre-timed words only. Never request a speech model or contact a provider.
import assert from 'node:assert/strict';
import {readFile, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {cueRequest, desktopSample, makeCueRoot, pressText, shortDesktopSample, startCue} from './desktop-test.mjs';

const {values:{app,staged}} = parseArgs({options:{app:{type:'string'},staged:{type:'boolean'}}});
assert.ok(!app || !staged, 'Choose either an app path or the stage.');
const root = await makeCueRoot();
const filename = 'Numbered source.mp4';
const review = '[aria-label="Review usage of Numbered source.mp4"]';
const projectUrl = id => '/api/desktop/projects/' + id;
const editor = id => '/api/project/' + id;
const ready = 'document.querySelector(".cue-desktop")?.dataset.view';
let page;
const api = (route, options) => cueRequest(page,route,options);
const library = () => api('/api/desktop/library');
const click = (scope,label) => pressText(page,scope,label);
const heading = text => page.waitFor(`document.querySelector('.cue-removal h2')?.innerText === ${JSON.stringify(text)}`,
  {what:text});
async function openLibrary() {
  if (await page.evaluate(ready) === 'timeline') await page.press('[aria-label="Back to Agent"]');
  if (await page.evaluate(ready) !== 'library') await click('.cue-nav-list > button','Library');
  await page.waitFor('!!document.querySelector(".cl-shelf article")');
}
async function relaunch() {
  if (page) {
    assert.deepEqual(page.errors,[]);
    await page.close();
  }
  page = await startCue({root,app,staged});
  assert.equal((await api('/api/desktop/storage')).location,root);
  await page.viewport(1440,855);
}

async function run() {
  const source = desktopSample(root);
  const bytes = await readFile(source);
  await relaunch();
  await page.choose('.nv-add', source);
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Numbered source.mp4")');
  await page.press('.nv-manual');
  await page.waitFor('document.querySelector(".bin-thumb img")?.naturalWidth', {timeout:45000});
  const {videos:[first]} = await library();
  const {projectId,mediaIds:[main]} = first;
  const media = await api(projectUrl(projectId)+'/media');
  const original = path.join(root,'videos',projectId,media[0].src);
  assert.deepEqual(await readFile(original),bytes);

  // A click and its immediate Undo leave the sole reference to the recording in Redo.
  await page.press('.bin-add');
  await page.press('button[aria-label="Undo"]');
  await page.waitFor('__studio.edit.clips.length===0 && !__studio.dirty && !__studio.saving');
  await openLibrary();
  await page.press(review);
  await heading('This recording can’t be removed yet');
  const held = await page.evaluate('document.querySelector(".cue-removal").innerText');
  assert.ok(held.includes('Undo or Redo') && held.includes(first.title), held);
  const record = projectUrl(projectId)+'/media/'+main;
  assert.deepEqual((await api(record+'/usage')).blockers,[], 'A saved cut would mask a missing Redo guard');
  await click('.cue-removal button','Close');
  console.log('ok    Quick Undo kept its recording while Redo was available, before any saved cut used it');

  // A second recording gives the two videos different selection orders.
  const extra = shortDesktopSample(source);
  const {mediaId:other} = await api(editor(projectId)+'/import?scope=project&name=Other.mp4',
    {method:'POST',bytes:extra.toString('base64')});
  const list = '/api/desktop/videos';
  await api(list+'/'+first.id,{method:'PATCH',body:{mediaIds:[main,other]}});
  const second = await api(list,{method:'POST',body:{projectId,title:first.title,mediaIds:[other,main]}});
  await relaunch();
  await openLibrary();
  await page.press(review);
  await heading('Remove this recording?');
  assert.equal(await page.evaluate('document.querySelector(".cue-removal .cue-primary").disabled'),true);
  const names = await page.evaluate('document.querySelector(".cue-removal").innerText');
  assert.ok(names.includes(first.id) && names.includes(second.id));
  await page.press('.cue-removal input[type=checkbox]');
  await click('.cue-removal button','Remove recording');
  await heading('Recording removed');
  await assert.rejects(stat(original),{code:'ENOENT'});
  for (const video of (await library()).videos) assert.deepEqual(video.mediaIds,[other]);
  assert.deepEqual(await readFile(source),bytes);
  await relaunch();
  await openLibrary();
  await page.press('[aria-label="Removed recordings"]');
  await page.press('[aria-label="Restore Numbered source.mp4"]');
  await page.waitFor('document.querySelector(".cue-removal")?.innerText.includes("is back in the project")');
  await click('.cue-removal button','Close');
  const {videos} = await library();
  assert.deepEqual(videos.find(v=>v.id===first.id).mediaIds,[main,other]);
  assert.deepEqual(videos.find(v=>v.id===second.id).mediaIds,[other,main]);
  assert.deepEqual(await readFile(original),bytes);
  console.log('ok    Explicit removal and restore preserved the original, recording ID and both ordered selections');

  // The cache is synthetic and never reaches an agent. A protected source can be searched only in the private sheet.
  const saved = await api(editor(first.id));
  const src = 'raw/'+filename;
  const clip = {id:'first',src,in:0,out:2,blur:[{x:.1,y:.1,w:.25,h:.25,from:0,to:1}]};
  const {size,mtimeMs} = await stat(original);
  const entry = {key:'raw:'+size+':'+mtimeMs,words:[{text:'Juniper',from:.3,to:.75}]};
  await writeFile(path.join(root,'videos',projectId,'.studio/speech.json'),JSON.stringify({[src]:entry}),{flag:'wx'});
  await api(editor(first.id)+'/edit',{method:'PUT',base:saved.hash,body:{...saved.edit,clips:[clip]}});
  await relaunch();
  await openLibrary();
  await api(record+'/words',{status:409});
  await page.press('[aria-label="Select Numbered source.mp4"]');
  await click('.cl-library button','Search words locally');
  await page.press('dialog input[type=search]');
  await page.type('Juniper');
  await page.waitFor('document.querySelector("dialog mark")?.innerText==="Juniper"');
  assert.equal(await page.evaluate('!!document.querySelector("dialog :is(img,video,audio,source)")'),false);
  assert.equal(await page.evaluate('document.querySelector(".cl-search input").value'),'');
  // Close without clearing the input first. Escape on a search field clears its value in Chromium.
  await page.press('dialog.cl-sheet [aria-label="Close"]');
  await page.waitFor('!document.querySelector("dialog[open]")');
  assert.equal(await page.evaluate('/juniper/i.test(JSON.stringify([localStorage,sessionStorage]) + document.body.innerText)'),false);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Protected words were searchable in the private sheet only, with no media player or stored query');
}
try {
  await run();
} catch (error) {
  console.error(await page?.evaluate('document.body.innerText.slice(-800)').catch(()=>''));
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
