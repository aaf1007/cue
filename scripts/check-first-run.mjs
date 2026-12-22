// Give this check its own empty sandbox with STUDIO_CHAT_STUB=1.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, IDEAS, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {launch, sleep} from './cdp.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const origin = 'http://' + HOST + ':' + PORT;
assert.equal((await fetch(origin + '/api/chat/stub').then(r => r.json())).stub, true);
assert.deepEqual(await fetch(origin + '/api/projects').then(r => r.json()), [], 'Use an empty test library.');
const id = 'first-' + randomUUID().slice(0, 8);
const dir = path.join(VIDEOS, id);
assert.equal(fs.existsSync(dir), false);
const output = path.join(VIDEOS, '..', 'checks', id);
fs.mkdirSync(output, {recursive: true});
const sample = path.join(output, 'Sample reel.mp4');
execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=270x480:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', sample]);
const page = await launch();
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const click = async selector => {
  await page.waitFor(q(selector) + '?.offsetWidth>0');
  const {x, y, covered} = await page.evaluate(`(() => {
    const el = ${q(selector)};
    el.scrollIntoView({block: 'nearest'});
    const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return {x, y, covered: !el.contains(document.elementFromPoint(x,y))};
  })()`);
  assert.ok(!covered, selector + ' is covered');
  await page.click(x, y);
  await sleep(90);
};
const shot = name => page.screenshot().then(bytes => fs.writeFileSync(path.join(output, name + '.png'), bytes));
const missing = 'gone-' + randomUUID().slice(0, 8);
const broken = path.join(VIDEOS, 'broken-' + randomUUID().slice(0, 8));
const ideasBefore = fs.existsSync(IDEAS) ? fs.readFileSync(IDEAS) : null;
try {
  // Remember a project that is not in the library, as an old session might.
  await page.goto(origin + '/api/chat/stub');
  await page.evaluate(`localStorage.setItem('studio.project', ${JSON.stringify(missing)})`);
  await page.goto(origin);
  await page.waitFor('document.body.innerText.includes("Start your first video")');
  assert.equal(await page.evaluate('!!window.__studio?.edit'), false, 'A missing saved project must not open an editor');
  console.log('ok    Missing saved project shows the empty library welcome');
  await click('.library-start .primary');
  await click('.pp-new input');
  await page.type(id);
  await page.key('Enter');
  await page.waitFor('!!window.__studio?.edit && !document.querySelector(".pp-new")');
  assert.ok(fs.existsSync(path.join(dir, 'edit.json')));
  await shot('empty');
  console.log('ok    Empty library to a new project, with the import panel open');
  // The creator may have been looking at a different tab when choosing Import.
  await click('.asset-tabs button:nth-child(2)');
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  let input;
  const detach = page.on('Page.fileChooserOpened', e => {input = e;});
  await click('.player-empty .primary');
  for (let i = 0; !input && i < 50; i++) await sleep(20);
  detach();
  assert.ok(input?.backendNodeId, 'Import did not open a file picker');
  await page.send('DOM.setFileInputFiles', {files: [sample], backendNodeId: input.backendNodeId});
  await page.waitFor('!!document.querySelector(".bin-item")');
  await page.waitFor('!!document.querySelector(".bin-thumb img, .bin-thumb [data-ready=true]")');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'raw', path.basename(sample))), fs.readFileSync(sample));
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'edit.json'), 'utf8'));
  const empty = read();
  await page.waitFor('document.querySelector(".chat-chips button")?.textContent.includes("first cut")');
  await click('.chat-chips button');
  await click('.chat-send');
  await click('[data-proposal] button:not([aria-label]):not(.primary)');
  await page.waitFor('document.querySelector("dialog[open] video")?.readyState >= 2');
  assert.deepEqual(read(), empty, 'viewing a proposed first cut must leave the empty timeline intact');
  await click('dialog[open] button.primary');
  await page.waitFor('__studio.edit.clips.length === 1 && !__studio.dirty && !__studio.saving');
  assert.equal(read().clips[0].src, 'raw/Sample reel.mp4');
  await click('.msg.turn button');
  await page.waitFor('__studio.edit.clips.length === 0 && !__studio.dirty && !__studio.saving');
  assert.deepEqual(read(), empty);
  console.log('ok    Chat suggests a first cut from imported media, Preview leaves it untouched, Apply and Undo restore the empty project');
  await click('.bin-item');
  await page.waitFor('document.querySelector(".source-monitor video")?.readyState >= 2');
  await click('.source-monitor .primary');
  await page.waitFor('__studio.edit.clips.length === 1 && !__studio.dirty && !__studio.saving');
  await page.waitFor('!!document.querySelector("[data-film=strip]")');
  await shot('imported');
  console.log('ok    Picked and imported a file, marked it into a cut and loaded its filmstrip');
  // The saved cut's project is the real one; the missing name must not win the reload.
  await page.evaluate(`localStorage.setItem('studio.project', ${JSON.stringify(missing)})`);
  await page.goto(origin);
  await page.waitFor('window.__studio?.edit?.clips.length === 1');
  assert.equal(await page.evaluate('__studio.edit.clips[0].src'), 'raw/Sample reel.mp4');
  console.log('ok    Saved cut restored on reload');
  // One bad entry written by hand must not hide the library.
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, 'edit.json'), JSON.stringify({...empty, clips: [null]}));
  fs.writeFileSync(IDEAS, JSON.stringify({version: 1, ideas: [
    null, 'idea', {project: 3}, {project: 'videos/' + id, title: {}, status: []}, {project: 'videos/' + path.basename(broken), title: 'Fix me', status: 'idea'},
  ]}));
  const listed = await fetch(origin + '/api/projects').then(r => r.json());
  assert.deepEqual(listed.map(p => [p.name, p.title, p.status, p.clips]).sort(), [[path.basename(broken), null, null, 0], [id, null, null, 1]].sort());
  await page.goto(origin);
  await page.waitFor('window.__studio?.edit?.clips.length === 1');
  assert.deepEqual(page.errors, []);
  console.log('ok    A malformed idea and a cut with a missing clip leave the library open');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error('Check evidence in ' + output, page.errors.slice(-2));
  throw error;
} finally {
  await page.close();
  fs.rmSync(dir, {force: true, recursive: true, maxRetries: 4});
  fs.rmSync(broken, {force: true, recursive: true});
  if (ideasBefore) fs.writeFileSync(IDEAS, ideasBefore);
  else fs.rmSync(IDEAS, {force: true});
  fs.rmSync(sample, {force: true});
}
