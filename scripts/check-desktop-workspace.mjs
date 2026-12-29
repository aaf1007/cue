// Drive the same Mac shell used by creators. A new isolated profile never sees an installed agent or a real library.
import assert from 'node:assert/strict';
import {readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {desktopSample, makeCueRoot, pressText, startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const keep = process.argv.includes('--keep');
const launch = () => startCue({root, staged:process.argv.includes('--staged')});
const file = desktopSample(root);
const html = name => JSON.stringify(name);
const view = name => 'document.querySelector(".cue-desktop")?.dataset.view === ' + html(name);
const clean = '!__studio.dirty && !__studio.saving';
let page;
const button = (scope, text) => pressText(page,scope,text);
async function shot(name) {
  await page.evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
  const width = await page.evaluate('document.documentElement.scrollWidth-innerWidth');
  assert.ok(width <= 1, name + ' overflowed the window by ' + width);
  if (keep) await writeFile(path.join(root, name+'.png'), await page.screenshot());
}
const rect = selector => page.evaluate(`document.querySelector(${html(selector)}).getBoundingClientRect().toJSON()`);

const sidebarHandle = '[aria-label="Resize sidebar"]';
const sidebarWidth = () => page.evaluate('document.querySelector(".cue-sidebar").offsetWidth');
async function resizeSidebar(width) {
  const {x,y} = await page.point(sidebarHandle);
  const delta = width - await sidebarWidth();
  await page.drag(x, y, x + delta, y);
  assert.equal(await sidebarWidth(), width);
  assert.equal(await page.evaluate('Number(localStorage.getItem("cue.sidebarWidth"))'), width);
}

async function checkEditorLayout() {
  const tabs = await page.evaluate(`[...document.querySelectorAll('.asset-tabs [role="tab"]')].map(tab => ({
    name: tab.innerText, icon: !!tab.querySelector('svg[aria-hidden="true"]'),
    overflow: tab.scrollWidth - tab.clientWidth, selected: tab.ariaSelected === 'true'
  }))`);
  assert.equal(tabs.length, 9);
  assert.equal(tabs.filter(tab => tab.selected).length, 1);
  for (const tab of tabs) assert.ok(tab.icon && tab.overflow <= 1, tab.name + ' fits beside its icon');
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.tick > span')).backgroundColor ===
    getComputedStyle(document.querySelector('.ruler')).backgroundColor`), true, 'Timestamps blend into the ruler');
  const [editor, timeline, canvas, playback, side] = await Promise.all(
    ['.edit', '.timeline', '.stage .canvas', '.cue-stage-playback', '.ws-chat-slot'].map(rect));
  assert.ok(Math.abs(timeline.width - editor.width) < 2, 'The timeline spans the editor');
  assert.ok(side.bottom <= timeline.top, 'The right panel stays clear of the tracks');
  assert.ok(canvas.height >= 420 && canvas.bottom <= playback.top && playback.bottom <= timeline.top,
    'The portrait preview and playback controls fit above the tracks');
  assert.ok((await rect('.track-add')).right <= timeline.right, 'A short cut fits on opening');

  const handle = await page.point('.tl-resize');
  await page.drag(handle.x, handle.y, handle.x, handle.y - 60);
  const larger = await rect('.timeline');
  assert.ok(Math.abs(larger.height - timeline.height - 60) <= 1);
  assert.equal(await page.evaluate('Number(localStorage.getItem("studio.tlHeight"))'), larger.height);
  const moved = await page.point('.tl-resize');
  await page.dblclick(moved.x, moved.y);
  assert.equal((await rect('.timeline')).height, timeline.height);
  assert.equal(await page.evaluate('localStorage.getItem("studio.tlHeight")'), null);

  await page.press('.tl-zoom [aria-label="Zoom out"]');
  const zoom = 'document.querySelector(".tl-zoom input").value';
  const manual = await page.evaluate(zoom);
  for (const [width, height] of [[760,610], [390,720], [1240,769]]) {
    await page.viewport(width, height);
    await shot('timeline-' + width);
    for (const control of ['.tp-input', '.cue-preview-speed select', '.tp-full', '.tl-add-text', '.tl-size',
      '.tl-bar [aria-label="Undo"]', '.studio-open', '.cue-back-to-agent', '.cue-export-button']) await page.point(control);
    assert.equal(await page.evaluate(zoom), manual, 'Resizing preserves the manual time scale');
  }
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
  await page.viewport(1240,769);
  await page.waitFor('document.querySelector(".nv-page")?.offsetWidth > 0');
  await shot('new');
  const composer = await rect('.nv-composer');
  const panel = await rect('.nv-page');
  assert.ok(composer.width <= 620 && Math.abs(composer.left + composer.right - panel.left - panel.right) < 4,
    'The prompt stays centered at laptop size');
  await type(brief,draft);
  await resizeSidebar(300);
  await button(nav,'Library');
  await page.waitFor(view('library'));
  await button(nav,'Saved looks');
  await page.waitFor('document.querySelectorAll(".style-cover").length === 6');
  await shot('styles');
  await page.press('.cue-nav-footer .cue-nav-link');
  await page.waitFor('!!document.querySelector(".cue-settings-nav")');
  assert.equal(await sidebarWidth(), 300);
  await resizeSidebar(268);
  await shot('settings');
  const settings = await rect('.cue-settings-scroll');
  assert.ok((await rect('.pref-content')).bottom <= settings.bottom + 1, 'General settings fit without scrolling');
  await page.press('.pref-swatches [data-swatch="purple"]');
  await button('.cue-bar button','Done');
  await page.waitFor(view('styles'));
  await page.key('n',4);
  await page.waitFor(view('new'));
  assert.equal(await sidebarWidth(), 268);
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
  // Hold back the real completed file until the picker is open, independent of encoder speed.
  const recording = `fetch('/api/desktop/projects/${project.id}/media').then(r=>r.json()).then(rows=>rows[0])`;
  const prepared = await page.waitFor(recording + '.then(row=>row.proxy && row)', {timeout:40000});
  const proxy = path.join(root,'videos',project.id,prepared.proxy);
  const pending = path.join(root,'pending.mp4');
  await rename(proxy,pending);
  const original = await page.evaluate(recording);
  assert.equal(original.proxy,null);
  assert.ok(original.sourceRevision);
  await page.press('button[aria-label="Find a moment"]');
  await type('.cm-query input','wave');
  await page.press('.cm-source');
  await type('[aria-label="In seconds"]','5');
  await type('[aria-label="Out seconds"]','13');
  await rename(pending,proxy);
  const refreshed = await page.waitFor(recording + '.then(row=>row.proxy && row)');
  assert.equal(refreshed.sourceRevision,original.sourceRevision);
  assert.notEqual(refreshed.revision,original.revision);
  assert.equal(await page.evaluate('document.querySelector(".cm-query input").value'),'wave');
  await page.press('.cm-play button');
  await page.waitFor(`(() => {
    const audition = document.querySelector('.cm-audition video');
    return audition?.readyState >= 2 && !audition.paused && !audition.seeking &&
      audition.currentTime > 5.15 && audition.currentTime < 13;
  })()`, {what:'Play range starts inside the selected source interval'});
  await page.evaluate('document.querySelector(".cm-audition video").pause()');
  // A proxy disappearing after playback must block even a previously approved range.
  await rename(proxy,pending);
  await page.press('.cm-audition .cue-primary');
  await page.waitFor('!!document.querySelector(".cue-moments [role=alert]")');
  assert.equal(await page.evaluate('__studio.edit.clips.length'),0);
  await page.press('.cue-moments [aria-label="Close"]');

  // Reproduce #43 with the first manual selection after the proxy becomes available.
  await page.press('button[aria-label="Find a moment"]');
  await type('.cm-query input','wave');
  await rename(pending,proxy);
  await page.waitFor(recording + '.then(row=>row.proxy)');
  await page.press('.cm-source');
  await page.waitFor('document.querySelector(".cm-audition video")?.currentSrc.includes("/proxies/")');
  assert.equal(await page.evaluate('document.querySelector(".cm-query input").value'),'wave');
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
  await page.waitFor('document.querySelector(".shot-picture video")?.readyState >= 2');
  await page.press('.shot-jump');
  await page.waitFor('__studio.selection?.id===__studio.edit.clips[0].id && __studio.frame===0');
  await page.waitFor('document.querySelector(".cue-target-still video")?.readyState >= 2', {what:'Saved shot in the message composer'});
  await page.press('[aria-label="Lock shot 1"]');
  await page.waitFor(`!!document.querySelector('[aria-label="Unlock shot 1"]')`);
  await page.press('[aria-label="Unlock shot 1"]');
  assert.deepEqual(await page.evaluate('__studio.edit.clips[0]'),clip);
  console.log('ok    Storyboard loads the shot, targets chat and toggles its lock without changing the cut');
  await page.evaluate('__studio.player.seekTo(56); window.originalPlayer = __studio.player; true');
  await page.waitFor('__studio.frame === 56');
  await shot('agent');
  const projectLink = '.cue-path button:first-child';
  const folder = await rect(projectLink + ' svg');
  const link = await rect(projectLink);
  assert.ok(Math.abs(folder.top + folder.bottom - link.top - link.bottom) < 5, 'Project icon stays on the title line');
  const previewRect = await rect('.stage .canvas');
  assert.ok(previewRect.height >= 495 && previewRect.bottom < (await rect('.cue-transport')).top,
    'The preview fills the space between the header and playback controls');
  await button('.cue-range-tools button','Select range');
  await page.evaluate('__studio.player.seekTo(90)');
  await page.waitFor('__studio.frame === 90');
  await button('.cue-range-tools button','Set end here');
  await page.waitFor('document.querySelector(".cue-chat-target").innerText.includes("0:03")');
  await button('.cue-cut-head button','Draw');
  const pad = await page.point('.ink-frame');
  await page.drag(pad.x - 50, pad.y, pad.x + 50, pad.y + 10);
  await page.waitFor('!!document.querySelector(".ink-pad path")');
  await shot('drawing');
  await button('.freehand button','Done');
  await page.waitFor('__studio.edit.texts.some(t => t.kind === "drawing") && ' + clean);
  const mark = await page.evaluate('__studio.edit.texts.find(t => t.kind === "drawing")');
  assert.equal(Math.round(mark.start * 30), 56);
  assert.equal(Math.round(mark.dur * 30), 35);
  assert.equal(mark.ink.strokes.length, 1);
  await page.key('z',4);
  await page.waitFor('!__studio.edit.texts.some(t => t.kind === "drawing") && ' + clean);
  console.log('ok    Drew over the selected range in Agent and undid it in one step');
  await button('.cue-range-tools button','Comment here');
  await page.waitFor('document.activeElement.matches("[data-placing]")');
  assert.equal(await page.evaluate('!!document.querySelector(".comment-new")'),false);
  await shot('placing');
  const picture = await rect('[data-placing]');
  await page.click(picture.left + .35 * picture.width, picture.top + .6 * picture.height);
  await page.waitFor('document.activeElement.matches(".comment-box textarea")');
  await page.type('Keep this reaction.');
  assert.ok(await page.evaluate('document.querySelector(".cue-range-tools button:last-child").disabled'));
  await shot('on-picture');
  await page.key('Enter');
  await page.waitFor('__studio.edit.comments?.length === 1 && ' + clean);
  const point = await page.evaluate('__studio.edit.comments[0]');
  assert.ok(Math.abs(point.x-.35) < .01 && Math.abs(point.y-.6) < .01);
  await page.press('.cue-cut-head [aria-label="Show comments"]');
  await page.waitFor('document.querySelector(".comments")?.innerText.includes("Comments")');
  await button('.cue-cut-head button','Back to chat');
  console.log('ok    Comment here kept chat in place. The clicked point was saved and available under Show comments');
  await type(message,'A private second draft');
  const editState = () => page.evaluate('[__studio.frame,__studio.selection,__studio.undoDepth,__studio.savedHash]');
  const state = await editState();
  const sameState = async () => {
    assert.equal(await page.evaluate('__studio.player === originalPlayer'),true);
    assert.deepEqual(await editState(), state);
  };
  for (const mode of ['Light', 'Dark']) {
    await page.press('.cue-nav-footer .cue-nav-link');
    await page.waitFor('!!document.querySelector(".pref-themes")');
    await button('.pref-themes button', mode);
    await page.waitFor('document.documentElement.dataset.theme === ' + html(mode.toLowerCase()));
    await button('.cue-settings-bar button', 'Done');
    await page.waitFor(view('agent') + ' && ' + preview);
    await sameState();
    assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A private second draft');
  }
  console.log('ok    The player, edit history and unsent message survive switching appearance');
  await resizeSidebar(292);
  await page.evaluate(`document.querySelector('${sidebarHandle}').focus()`);
  await page.key('ArrowLeft');
  assert.equal(await sidebarWidth(), 276);
  await page.press('.cue-video-bar [aria-label="Show tracks"]');
  await page.waitFor('!!document.querySelector(".timeline")');
  assert.equal(await page.evaluate('document.querySelector(".cue-sidebar-resize")'), null);
  await sameState();
  await shot('timeline');
  await checkEditorLayout();
  await page.press('.tp-mute');
  await page.waitFor('__studio.player.isMuted() && document.querySelector(".tp-mute").ariaLabel === "Unmute"');
  await page.press('[aria-label="Back to Agent"]');
  await page.waitFor(view('agent'));
  assert.equal(await sidebarWidth(), 276);
  assert.equal(await page.evaluate('__studio.player.isMuted()'), true);
  await page.press('[aria-label="Unmute preview"]');
  await page.waitFor('!__studio.player.isMuted()');
  await sameState();
  assert.equal(await page.evaluate(`document.querySelector('${message}').value`),'A private second draft');
  await page.press('[aria-label="Saved versions"]');
  await page.waitFor('!!document.querySelector(".versions")');
  await page.press('[aria-label="Close versions"]');
  await page.press('[aria-label="Lock shot 1"]');
  const lockedEdit = await page.evaluate('__studio.edit');
  await button(nav,'Saved looks');
  await page.press('[aria-label="Customize Serif"]');
  await button('.style-bar button','Apply look');
  await page.waitFor('document.body.innerText.includes("would change a locked shot")');
  assert.deepEqual(await page.evaluate('__studio.edit'),lockedEdit);
  await page.press('[aria-label="Back to saved looks"]');
  await page.press('[aria-label="Back to video"]');
  await page.press('[aria-label="Unlock shot 1"]');
  await button(nav,'Saved looks');
  await page.press('[aria-label="Customize Serif"]');
  await page.waitFor('document.querySelector(".style-studio video")?.readyState >= 2');
  await shot('style-edit');
  await button('.style-bar button','Apply look');
  await page.waitFor(view('agent') + ' && __studio.edit.preset?.id==="serif" && ' + clean);
  await page.key('z',4);
  await page.waitFor('__studio.edit.preset?.id!=="serif" && '+clean);
  console.log('ok    Auditioned a manual moment, selected a range, commented, switched views with the same player, applied a style and undid it');
  await page.press('.cue-video-bar [aria-label="Show tracks"]');
  await page.press('.tl-add-text');
  await page.waitFor("document.activeElement?.dataset?.typing?.endsWith(':text')");
  await page.type('A new caption');
  await page.press('.tp-input');
  await page.waitFor('__studio.edit.texts[0]?.text === "A new caption" && ' + clean);
  await page.press('.tl-bar [aria-label="Undo"]');
  await page.waitFor('__studio.edit.texts.length === 0 && ' + clean);
  await page.press('.tl-bar [aria-label="Redo"]');
  await page.waitFor('__studio.edit.texts[0]?.text === "A new caption" && ' + clean);
  await page.press('.tl-bar [aria-label="Undo"]');
  await page.waitFor('__studio.edit.texts.length === 0 && ' + clean);
  await page.press('[aria-label="Back to Agent"]');
  await page.waitFor(view('agent'));
  console.log('ok    Added text from the timeline toolbar, then undid, redid and removed it');
  await page.viewport(760,610);
  await shot('narrow');
  await page.point('.cue-cut-head .tb-frame');
  await page.point('.cue-cut-head [aria-haspopup="dialog"]');
  await page.viewport(1240,769);
  await button(nav,'Library');
  await page.waitFor('!!document.querySelector(".cl-still")');
  await shot('library');
  assert.equal(await page.evaluate('getComputedStyle(document.querySelector(".cl-grid")).gridTemplateColumns.split(" ").length'),4);
  await page.viewport(1440,855);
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
  assert.equal(await sidebarWidth(), 276, 'Relaunch keeps the sidebar width');
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark');
  const handle = await page.point(sidebarHandle);
  await page.dblclick(handle.x, handle.y);
  assert.equal(await page.evaluate('localStorage.getItem("cue.sidebarWidth")'), null);
  console.log('ok    Sidebar resizing preserved the draft, player and playhead, survived relaunch and reset');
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
