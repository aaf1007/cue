// Run with node scripts/check-recovery.mjs. A real renderer, throwaway profile and synthetic reports only.
// Pass a folder to keep screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const shots = process.argv[2];
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-recovery-'));
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './src/theme.css';
import './src/styles.css';
import './src/desktop/shell.css';
import './src/desktop/desktop.css';
import {HttpError} from './src/api.ts';
import {Recovery} from './src/desktop/Recovery.tsx';
import {desktopApi} from './src/desktop/api.ts';

let root;
let renders = 0;
window.broken = (id, change) => ({
  id, title: 'Video ' + id, files: [{path: 'edit.json', problem: 'damaged'}, {path: '.studio/history/edit-1700000000009.json', problem: 'damaged'}],
  action: 'restore', revision: {stamp: 1700000000002, kind: 'history', clips: 4, texts: 2, seconds: 24.5},
  masksUncertain: true, token: 'first-' + id, ...change,
});
window.report = (...videos) => ({projectId: 'p', videos, ...(videos.length ? {damage: {message: 'Cue can’t verify this project’s privacy masks.'}} : {})});
window.failure = (message, status) => status ? new HttpError(message, status) : new TypeError(message);
const answer = (reply, signal) => new Promise((resolve, reject) => {
  const settle = () => reply instanceof Error ? reject(reply) : resolve(structuredClone(reply));
  if (!window.hold) return settle();
  window.release = settle;
  signal?.addEventListener('abort', () => {window.aborted = true; reject(signal.reason);});
});
Object.assign(desktopApi, {
  recovery: (id, signal) => {window.checks++; return answer(window.onCheck, signal);},
  repair: (id, input) => {window.posts.push(input); return answer(window.onRepair);},
  reviewDraft: (id, input, signal) => {window.reviews.push(input); return answer(window.onReview, signal);},
});
// As in DesktopApp: every refresh renders the parent again with new callbacks.
const render = () => root.render(<div className="cue-desktop"><Recovery projectId="p" title="Off Script"
  onClose={() => {window.closes++; root.render(<div className="cue-desktop"/>);}}
  onRefresh={async () => {window.refreshes++; render(); if (window.refreshFails) throw new Error('Offline');}}
  onOpen={id => window.opens.push(id)}/></div>);
window.start = (check, repair) => {
  root?.unmount();
  root = createRoot(document.querySelector('#root'));
  Object.assign(window, {onCheck: check, onRepair: repair, checks: 0, posts: [], reviews: [], refreshes: 0, closes: 0, opens: [], hold: false, aborted: false, refreshFails: false});
  render();
};
window.rerender = render;
window.$ = selector => document.querySelector(selector);
window.button = label => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label);
window.press = label => button(label).click();
window.text = () => $('dialog')?.innerText ?? '';
window.head = () => $('dialog h2')?.textContent;
window.focused = () => document.activeElement === $('dialog h2');
`;

let page;
try {
  await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, outfile: path.join(dir, 'fixture.js'),
    bundle: true, jsx: 'automatic', loader: {'.woff2': 'file'}, define: {'process.env.NODE_ENV': '"production"'},
  });
  const html = path.join(dir, 'index.html');
  await fs.writeFile(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
  page = await launch({width: 1100, height: 800});
  const {evaluate: run, waitFor: wait, key} = page;
  const shot = async name => { if (shots) await fs.writeFile(path.join(shots, name + '.png'), await page.screenshot()); };
  const ready = heading => wait(`head()===${JSON.stringify(heading)} && !$('dialog progress')`, {timeout: 5000});
  const requests = [];
  page.on('Network.requestWillBeSent', ({request}) => requests.push(request.url));
  await page.send('Network.enable');
  await page.goto(pathToFileURL(html).href);

  // One check, however often the parent renders. Nothing is sent until the masks are accepted and the repair confirmed.
  await run("start(report(broken('a')), report())");
  await ready('This project needs repair');
  await run('rerender(); rerender(); rerender()');
  assert.deepEqual(await run('[checks, refreshes, posts.length, focused()]'), [1, 1, 0, true]);
  await shot('list');
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  assert.equal(await run('focused()'), true);
  assert.deepEqual(await run("[$('dialog input').checked, button('Restore version').disabled, posts.length]"), [false, true, 0]);
  assert.match(await run('text()'), /4 clips · 2 texts · 0:25[\s\S]*Some privacy masks may be lost[\s\S]*other videos/);
  await run("$('dialog input').click()");
  await shot('review');
  await run("press('Back')");
  await ready('This project needs repair');
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  assert.equal(await run("$('dialog input').checked"), false, 'going back withdraws consent');

  // A repair is sent once, and the dialog stays open until it answers.
  await run("$('dialog input').click(); hold=true");
  await run("const go=button('Restore version'); go.click(); go.click()");
  await wait("head()==='Repairing…'");
  assert.equal(await run('focused()'), true);
  assert.equal(await run("!!button('Close')"), false);
  const text = await run("(({x, y}) => ({x, y}))($('.cue-recovery-title').getBoundingClientRect())");
  await page.click(text.x + 4, text.y + 4);
  for (let press = 0; press < 3; press++) await key('Escape');
  assert.deepEqual(await run("[closes, $('dialog').open]"), [0, true]);
  assert.deepEqual(await run('posts'), [{videoId: 'a', token: 'first-a', acceptUnverifiedMasks: true}]);
  await run('hold=false; release()');
  await ready('Project available');
  assert.match(await run('text()'), /“Video a” was repaired\. Check the project’s footage for missing masks/);
  assert.deepEqual(await run('[checks, refreshes]'), [1, 2]);
  await shot('repaired');
  await run("press('Open video')");
  assert.deepEqual(await run('opens'), ['a']);

  // A stale offer is checked again and never repeated.
  await run("start(report(broken('a')), failure('Stale', 409))");
  await ready('This project needs repair');
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  await run("$('dialog input').click(); onCheck=report(broken('a', {token:'second'})); press('Restore version')");
  await ready('This project needs repair');
  assert.match(await run("$('dialog [role=alert]').textContent"), /nothing was repaired/);
  assert.deepEqual(await run('[checks, posts.length]'), [2, 1]);
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  assert.equal(await run("$('dialog input').checked"), false);
  await run("$('dialog input').click(); onRepair=report(); press('Restore version')");
  await ready('Project available');
  assert.equal(await run('posts[1].token'), 'second');

  // A refused repair keeps its reason in view.
  await run("start(report(broken('a', {masksUncertain:false})), failure('The disk is full.', 500))");
  await ready('This project needs repair');
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  assert.equal(await run("$('dialog input')"), null);
  await run("press('Restore version')");
  await ready('This project needs repair');
  assert.match(await run("$('dialog [role=alert]').textContent"), /The disk is full\./);
  assert.deepEqual(await run('[checks, posts.length, "acceptUnverifiedMasks" in posts[0]]'), [2, 1, false]);

  // An unreadable video leaves the report, which must not pass for a repair.
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  await run("onCheck={...report(), damage:{message:'Closed.'}}; onRepair=failure('Check permissions.', 500); press('Restore version')");
  await ready('Cue can’t repair this automatically');
  assert.match(await run('text()'), /Check permissions\. The project is still closed/);
  assert.doesNotMatch(await run('text()'), /was repaired/);

  // Two broken videos: neither opens until both are repaired.
  await run("start(report(broken('a'), broken('b', {action:'set-aside', revision:undefined})), report(broken('b', {action:'set-aside', revision:undefined})))");
  await ready('This project needs repair');
  await run("press('Review repair for Video a')");
  await ready('Restore this version?');
  await run("$('dialog input').click(); press('Restore version')");
  await ready('This project needs repair');
  assert.match(await run('text()'), /was repaired\.[\s\S]*It opens once/);
  assert.equal(await run("!!button('Open video')"), false);
  await run("press('Review repair for Video b')");
  await ready('Set damaged versions aside?');
  assert.match(await run('text()'), /current cut stays as it is/);
  await run("$('dialog input').click(); onRepair=report(); refreshFails=true; press('Set aside')");
  await ready('Project available');
  // The repair worked but the library didn't update. Only the update is tried again.
  assert.match(await run("$('dialog [role=alert]').textContent"), /couldn’t update the library/);
  assert.equal(await run("!!button('Open video')"), false);
  await run("refreshFails=false; press('Update library')");
  await wait("!!button('Open video')");
  assert.deepEqual(await run('[checks, posts.length]'), [1, 2]);

  // Damage Cue has no repair for is neither offered one nor called healthy.
  await run("start({...report(), damage:{message:'Masks can’t be verified.'}})");
  await ready('Cue can’t repair this automatically');
  assert.deepEqual(await run("[...document.querySelectorAll('dialog button')].map(b=>b.textContent)"), ['Close', 'Check again']);
  await run("start(report(broken('a', {action:null, revision:undefined})))");
  await ready('Cue can’t repair this automatically');
  assert.equal(await run("!!button('Review repair for Video a')"), false);
  await run("onCheck=report(); press('Check again')");
  await ready('Project available');
  assert.equal(await run("!!button('Open video')"), false);

  // A draft is offered only for the video it was kept for, sent only when asked, and left in storage.
  const draft = {project: 'a', base: 'h1', edit: {version: 2, fps: 30, width: 1080, height: 1920, clips: [], texts: []}};
  const lost = "report(broken('a', {action:null, revision:undefined, files:[{path:'edit.json', problem:'missing'}]}), broken('b', {action:null, revision:undefined}))";
  await run(`sessionStorage.setItem('studio.recovery.a', ${JSON.stringify(JSON.stringify(draft))}); start(${lost}, report())`);
  await ready('This project needs repair');
  assert.deepEqual(await run("[!!button('Review draft for Video a'), !!button('Review draft for Video b'), reviews.length]"), [true, false, 0]);
  await run("onReview=failure('This draft is incomplete.', 422); press('Review draft for Video a')");
  await ready('This project needs repair');
  assert.match(await run("$('dialog [role=alert]').textContent"), /incomplete\. The draft stays on this Mac/);
  await run("onReview={videoId:'a', token:'first-a', receipt:'r1', clips:3, texts:1, seconds:9, masks:0}; press('Review draft for Video a')");
  await ready('Restore this draft?');
  assert.deepEqual(await run('reviews[1]'), {videoId: 'a', token: 'first-a', draft: {project: 'a', edit: draft.edit}});
  assert.deepEqual(await run("[focused(), $('dialog input').checked, button('Restore draft').disabled, posts.length]"), [true, false, true, 0]);
  assert.match(await run('text()'), /3 clips · 1 text · 0:09 · 0 privacy masks[\s\S]*Some privacy masks may be lost/);
  await shot('draft');
  await run("press('Back')");
  await ready('This project needs repair');
  await run("press('Review draft for Video a')");
  await ready('Restore this draft?');
  await run("$('dialog input').click(); press('Restore draft')");
  await ready('Project available');
  assert.deepEqual(await run('posts'), [{videoId: 'a', token: 'first-a', draftReceipt: 'r1', acceptUnverifiedMasks: true}]);
  assert.equal(await run("!!sessionStorage.getItem('studio.recovery.a')"), true, 'only the editor drops it');
  await run('sessionStorage.clear()');

  // A failed check can be tried again, and closing during one cancels it.
  await run("start(failure('Unknown project.', 400))");
  await ready('Couldn’t check this project');
  assert.deepEqual(await run('[refreshes, document.querySelector("dialog [role=alert]").textContent]'), [1, 'Unknown project.']);
  await run("hold=true; press('Check again')");
  await wait("head()==='Checking files…'");
  await key('Escape');
  await wait("!$('dialog')");
  assert.deepEqual(await run('[closes, aborted, refreshes]'), [1, true, 1]);

  // Small and dark, with long names.
  await page.viewport(340, 520);
  await run(`document.documentElement.dataset.theme='dark';
    start(report(broken('a', {title:'VeryLongUnbrokenVideoTitle'.repeat(6), files:[{path:'folder/'.repeat(30), problem:'missing'}]})))`);
  await ready('This project needs repair');
  await run("$('summary').click()");
  const fits = "$('dialog').scrollWidth<=$('dialog').clientWidth && document.documentElement.scrollWidth<=innerWidth";
  assert.equal(await run(fits), true);
  await shot('narrow-list');
  await run("$('li button').click()");
  await ready('Restore this version?');
  assert.equal(await run(fits), true);
  assert.doesNotMatch(await run('text()'), /keeps the damaged files/, 'a missing file can’t be kept');
  await shot('narrow-review');

  assert.equal(await run("document.querySelectorAll('img, video, audio').length"), 0);
  assert.deepEqual(requests.filter(url => !url.startsWith('file:') && !url.startsWith('data:')), []);
  assert.deepEqual(page.errors, []);
  console.log('Recovery screen passed with synthetic reports.');
} finally {
  await page?.close();
  await fs.rm(dir, {recursive: true, force: true});
}
