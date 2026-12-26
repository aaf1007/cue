// Run with node scripts/check-removal.mjs. A real renderer, throwaway profile and synthetic answers only.
// Pass a folder to keep screenshots.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const shots = process.argv[2];
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-removal-screen-'));
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './src/theme.css';
import './src/styles.css';
import './src/desktop/shell.css';
import './src/desktop/desktop.css';
import {HttpError} from './src/api.ts';
import {RecordingRemoval} from './src/desktop/RecordingRemoval.tsx';
import {desktopApi} from './src/desktop/api.ts';

let root;
window.video = (id, change) => ({id, title: 'Video ' + id, selected: true, current: false, versions: 0, named: [], chats: 0,
  exporting: false, unverified: [], ...change});
window.usage = (videos = [], change) => ({projectId: 'p', mediaId: 'm', filename: 'Take.mov', size: 1234567890, blockers: [], videos,
  detachVideoIds: videos.filter(v => v.selected).map(v => v.id), token: 'first', ...change});
window.row = (id, change) => ({mediaId: id, filename: id + '.mov', size: 1500000000, removedAt: 1700000000000, available: true, ...change});
window.failure = (message, status) => status ? new HttpError(message, status) : new TypeError(message);
// Every call is logged. One named in \`hold\` waits for release().
const answer = (name, signal) => new Promise((resolve, reject) => {
  calls.push(name);
  const settle = () => {
    const reply = window.replies[name];
    if (reply instanceof Error) reject(reply); else resolve(structuredClone(reply));
  };
  if (window.hold !== name) return settle();
  window.release = () => {window.hold = ''; settle();};
  signal?.addEventListener('abort', () => {aborted.push(name); reject(signal.reason);});
});
Object.assign(desktopApi, {
  usage: (project, media, signal) => answer('usage', signal),
  removed: (project, signal) => answer('removed', signal),
  remove: (project, media, request) => {posts.push([project, media, request]); return answer('remove');},
  restore: (project, media) => {posts.push([project, media]); return answer('restore');},
  revealRemoved: (project, media) => {posts.push(['reveal', media]); return answer('reveal');},
});
// As in DesktopApp: every refresh renders the parent again with new objects and callbacks.
const render = () => root.render(<div className="cue-desktop"><RecordingRemoval project={{...window.project}}
  recording={window.source && {id: 'm', projectId: 'p', src: 'raw/' + window.source}}
  onFlush={() => answer('flush')} localBlocker={() => window.localUse}
  onRefresh={async () => {render(); await answer('refresh');}}
  onClose={() => {window.closes++; root.render(<div className="cue-desktop"/>);}}/></div>);
window.start = (replies, options = {}) => {
  root?.unmount();
  root = createRoot(document.querySelector('#root'));
  Object.assign(window, {project: {id: 'p', title: 'Off Script', createdAt: 1}, source: 'Take.mov', hold: '',
    replies: {removed: [], ...replies}, localUse: null, calls: [], posts: [], aborted: [], closes: 0, ...options});
  render();
};
window.rerender = render;
window.$ = selector => document.querySelector(selector);
window.button = label => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label);
window.labels = () => [...document.querySelectorAll('dialog button')].map(b => b.getAttribute('aria-label') ?? b.textContent);
window.press = label => button(label).click();
window.text = () => $('dialog')?.innerText ?? '';
window.head = () => $('dialog h2')?.textContent;
window.alerts = () => [...document.querySelectorAll('dialog [role=alert]')].map(p => p.textContent).join(' ');
window.focused = () => document.activeElement === $('dialog h2');
`;

const REMOVE = 'Remove this recording?';
const BLOCKED = 'This recording can’t be removed yet';
const REMOVED = 'Recording removed';
const FOLDER = 'Recovery folder';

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
  const open = async (heading, replies, options = '{}') => {
    await run(`start(${replies}, ${options})`);
    await ready(heading);
  };
  const requests = [];
  page.on('Network.requestWillBeSent', ({request}) => requests.push(request.url));
  await page.send('Network.enable');
  await page.goto(pathToFileURL(html).href);

  // One review, however often the parent renders. Nothing is sent until the listed videos are agreed to.
  await open(REMOVE, "{usage: usage([video('a', {title:'Vlog'}), video('b', {title:'Vlog'}), video('c')])}");
  await run('rerender(); rerender()');
  assert.deepEqual(await run('[calls, focused()]'), [['flush', 'usage'], true]);
  assert.match(await run('text()'), /these 3 videos[\s\S]*Vlog\s+ID a\s+Vlog\s+ID b\s+Video c\s[\s\S]*1\.2 GB stay on this Mac[\s\S]*doesn’t free disk space/);
  assert.doesNotMatch(await run('text()'), /ID c/);
  assert.deepEqual(await run("[$('dialog input').checked, button('Remove recording').disabled]"), [false, true]);
  await run("press('Remove recording')");
  assert.deepEqual(await run('posts'), []);
  await run("$('dialog input').click()");
  await shot('review');

  // Sent once, and the dialog stays open until it answers.
  await run("hold='remove'; const go=button('Remove recording'); go.click(); go.click()");
  await wait("head()==='Removing…'");
  assert.deepEqual(await run('[labels(), focused()]'), [[], true]);
  for (let press = 0; press < 3; press++) await key('Escape');
  assert.deepEqual(await run("[closes, $('dialog').open]"), [0, true]);
  await shot('removing');
  await run('release()');
  await ready(REMOVED);
  assert.deepEqual(await run('posts'), [['p', 'm', {token: 'first', detachVideoIds: ['a', 'b', 'c']}]]);
  assert.deepEqual(await run('calls.slice(-2)'), ['remove', 'refresh']);
  assert.match(await run('text()'), /recovery folder for “Off Script”/);
  assert.deepEqual(await run('labels()'), ['Close']);
  await shot('removed');

  // A quick Undo can leave a shot only in Redo, out of sight of the saved-cut scan.
  const held = 'Undo or Redo in “First cut” needs this recording.';
  await run(`start({usage: usage([video('a')])}, {localUse: ${JSON.stringify(held)}})`);
  await wait('calls.includes("usage") && !document.querySelector("dialog progress")');
  assert.ok((await run('text()')).includes(held), 'Show the video with an in-memory use');
  assert.ok((await run('text()')).includes('Video a'));
  assert.equal(await run("!!button('Remove recording')"), false);
  await run("localUse=null; replies.usage=usage(); press('Check again')");
  await ready(REMOVE);
  await run(`localUse=${JSON.stringify(held)}; press('Remove recording')`);
  await wait('calls.at(-1)==="flush" && !document.querySelector("dialog progress")');
  assert.deepEqual(await run('posts'), []);
  assert.ok((await run('text()')).includes(held));

  // Unsaved edits stop both the review and the removal.
  await run("start({usage: usage(), flush: failure('Disk full')})");
  await ready('Couldn’t check this recording');
  assert.deepEqual(await run('calls'), ['flush']);
  assert.match(await run('alerts()'), /couldn’t save your latest changes/);
  await run("replies.flush=undefined; press('Check again')");
  await ready(REMOVE);
  await run("replies.flush=failure('Disk full'); press('Remove recording')");
  await wait('alerts()!==""');
  assert.deepEqual(await run('[posts, calls.slice(-2)]'), [[], ['usage', 'flush']]);

  // Closing while edits are being saved sends nothing afterwards.
  await open(REMOVE, '{usage: usage()}');
  await run("hold='flush'; press('Remove recording')");
  await wait("head()==='Saving your changes…'");
  await key('Escape');
  await wait("!$('dialog')");
  await run('release()');
  await run('new Promise(done => setTimeout(done, 50))');
  assert.deepEqual(await run('[closes, posts]'), [1, []]);

  // A stale review is replaced by the new list. Its agreement doesn't carry over, and nothing is sent again.
  await open(REMOVE, "{usage: usage([video('a')]), remove: failure('Where this recording is used has changed.', 409)}");
  await run("$('dialog input').click(); replies.usage=usage([video('a'), video('b')], {token:'second'}); press('Remove recording')");
  await ready(REMOVE);
  assert.match(await run('alerts()'), /has changed\. The recording was not removed/);
  assert.deepEqual(await run("[posts.length, $('dialog input').checked, button('Remove recording').disabled]"), [1, false, true]);
  assert.equal(await run("calls.includes('refresh')"), false);
  await shot('stale');
  await run("replies.remove=undefined; $('dialog input').click(); press('Remove recording')");
  await ready(REMOVED);
  assert.deepEqual(await run('posts[1][2]'), {token: 'second', detachVideoIds: ['a', 'b']});

  // Lost answers: it worked, it didn't, and nobody can tell.
  await open(REMOVE, "{usage: usage(), remove: failure('Failed to fetch')}");
  await run("replies.usage=failure('Unknown recording.', 400); replies.removed=[row('m')]; press('Remove recording')");
  await ready(REMOVED);
  assert.deepEqual(await run('[posts.length, alerts(), calls.at(-1)]'), [1, '', 'refresh']);
  await open(REMOVE, "{usage: usage(), remove: failure('Failed to fetch')}");
  await run("press('Remove recording')");
  await wait('alerts()!==""');
  assert.match(await run('alerts()'), /still in the project/);
  assert.equal(await run('posts.length'), 1);
  await run("replies.usage=replies.removed=failure('Failed to fetch'); press('Remove recording')");
  await ready('Couldn’t check this recording');
  assert.match(await run('alerts()'), /couldn’t confirm the removal/);
  assert.deepEqual(await run('[posts.length, labels()]'), [2, ['Close', 'Check again']]);
  await run("replies.removed=[row('m')]; press('Check again')");
  await ready(REMOVED);
  assert.equal(await run('posts.length'), 2);

  // Blocked: every reason, and no way to remove.
  await open(BLOCKED, `{usage: usage([
    video('a', {title:'Day in the life', current:true, versions:3, named:['Final']}),
    video('b', {title:'Day in the life', selected:false, chats:1}), video('c', {exporting:true}),
    video('d', {selected:false, unverified:['edit.json']}), video('e')], {blockers:['in-use','exporting','unverified']})}`);
  assert.deepEqual(await run("[labels(), !!$('dialog input')]"), [['Close', 'Check again'], false]);
  assert.match(await run('text()'), /still uses[\s\S]*export is running[\s\S]*can’t read every saved cut[\s\S]*ID a[\s\S]*current cut[\s\S]*3 automatic[\s\S]*“Final”[\s\S]*ID b[\s\S]*1 cut saved[\s\S]*Export running[\s\S]*Can’t verify: Current cut[\s\S]*not used in a saved cut/);
  await shot('blocked');
  for (const [blocker, reason] of [['protected', /privacy mask/], ['unavailable', /Relink/]]) {
    await open(BLOCKED, `{usage: usage([], {blockers:['${blocker}']})}`);
    assert.match(await run('text()'), reason);
    assert.equal(await run("!!button('Remove recording')"), false);
  }

  // The removal worked but the library didn't update. Only the update is tried again.
  await open(REMOVE, "{usage: usage(), refresh: failure('Offline')}");
  await run("press('Remove recording')");
  await ready(REMOVED);
  assert.match(await run('alerts()'), /couldn’t update the library/);
  await run("replies.refresh=undefined; press('Update library')");
  await wait("!button('Update library') && !$('dialog progress')");
  assert.deepEqual(await run('[posts.length, alerts(), head()]'), [1, '', REMOVED]);

  // Closing during a review cancels it.
  await run("start({usage: usage()}, {hold:'usage'})");
  await wait("head()==='Checking…'");
  await key('Escape');
  await wait("!$('dialog')");
  assert.deepEqual(await run('[aborted, closes]'), [['usage'], 1]);

  // The recovery folder. A file that isn't there can't be restored or shown.
  const folder = "{removed: [row('Take'), row('Gone', {available:false}), row('Other')]}";
  await open(FOLDER, folder, '{source: undefined}');
  assert.deepEqual(await run('[calls, focused()]'), [['removed'], true]);
  assert.deepEqual(await run('labels()'), ['Show Take.mov in Finder', 'Restore Take.mov', 'Show Other.mov in Finder', 'Restore Other.mov', 'Close', 'Check again']);
  assert.match(await run('text()'), /2 recordings here take up 3\.0 GB[\s\S]*Gone\.mov[\s\S]*not in the recovery folder/);
  await shot('folder');
  await run("replies.reveal=failure('This recording is no longer in the recovery folder.', 400); press('Show Take.mov in Finder')");
  await wait('alerts()!==""');
  assert.deepEqual(await run("[posts, document.querySelectorAll('dialog li').length]"), [[['reveal', 'Take']], 3]);

  await run("posts.length=0; hold='restore'; const back=button('Restore Take.mov'); back.click(); back.click()");
  await wait("head()==='Restoring…'");
  for (let press = 0; press < 3; press++) await key('Escape');
  assert.deepEqual(await run("[closes, $('dialog').open, labels()]"), [0, true, []]);
  await run("replies.removed=[row('Other')]; release()");
  await ready(FOLDER);
  assert.deepEqual(await run('[posts, calls.slice(-4)]'), [[['p', 'Take']], ['flush', 'restore', 'removed', 'refresh']]);
  assert.match(await run('text()'), /“Take\.mov” is back in the project/);

  // An error can follow a restore that finished.
  await run("replies.restore=failure('Cue couldn’t check or move this recording.', 500); replies.removed=[]; press('Restore Other.mov')");
  await ready(FOLDER);
  assert.match(await run('text()'), /“Other\.mov” is back[\s\S]*No removed recordings/);
  assert.equal(await run('alerts()'), '');

  // One that was refused stays listed, and one nobody can confirm leaves only a new check.
  await open(FOLDER, "{removed: [row('Take')], restore: failure('Another file is already in this recording’s place.', 400)}", '{source: undefined}');
  await run("press('Restore Take.mov')");
  await wait('alerts()!==""');
  assert.deepEqual(await run("[alerts(), !!button('Restore Take.mov'), calls.includes('refresh'), posts.length]"),
    ['Another file is already in this recording’s place.', true, false, 1]);
  await run("replies.restore=replies.removed=failure('Failed to fetch'); press('Restore Take.mov')");
  await wait("alerts().includes('couldn’t confirm the restore')");
  assert.deepEqual(await run('labels()'), ['Close', 'Check again']);
  await run("replies.removed=[row('Take')]; replies.flush=failure('Disk full'); press('Check again')");
  await wait("!!button('Restore Take.mov')");
  await run("press('Restore Take.mov')");
  await wait("alerts().includes('couldn’t save')");
  assert.deepEqual(await run("[posts.length, !!button('Restore Take.mov')]"), [2, true]);

  // Small and dark, with long names.
  await page.viewport(340, 520);
  await run("document.documentElement.dataset.theme='dark'");
  const long = "'VeryLongUnbrokenName'.repeat(6)";
  const fits = "$('dialog').scrollWidth<=$('dialog').clientWidth && document.documentElement.scrollWidth<=innerWidth";
  await open(REMOVE, `{usage: usage([video('a', {title:${long}}), video('b', {title:${long}})])}`, `{source: ${long}+'.mov'}`);
  assert.equal(await run(fits), true);
  await shot('narrow-review');
  await run("$('dialog').scrollTo(0, 9999)");
  await shot('narrow-review-end');
  await open(BLOCKED, `{usage: usage([video('a', {named:[${long}], unverified:['.studio/history/'+${long}]})], {blockers:['in-use']})}`);
  assert.equal(await run(fits), true);
  await shot('narrow-blocked');
  await open(FOLDER, `{removed: [row(${long}), row('Take')]}`, '{source: undefined}');
  assert.equal(await run(fits), true);
  await shot('narrow-folder');

  assert.equal(await run("document.querySelectorAll('img, video, audio').length"), 0);
  assert.deepEqual(requests.filter(url => !url.startsWith('file:') && !url.startsWith('data:')), []);
  assert.deepEqual(page.errors, []);
  console.log('Recording removal passed with synthetic answers.');
} finally {
  await page?.close();
  await fs.rm(dir, {recursive: true, force: true});
}
