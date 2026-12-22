// Give this check its own empty sandbox with STUDIO_CHAT_STUB=1.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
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
try {
  await page.goto(origin);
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
  await page.goto(origin);
  await page.waitFor('window.__studio?.edit?.clips.length === 1');
  assert.equal(await page.evaluate('__studio.edit.clips[0].src'), 'raw/Sample reel.mp4');
  assert.deepEqual(page.errors, []);
  console.log('ok    Saved cut restored on reload');
  // Subtitle files on the restored cut: a preview leaves it alone, Add places the timed captions, the SRT
  // download says the same, and one Undo removes them all. The SRT is generated here, not a real file.
  const srt = path.join(output, 'Captions.srt');
  fs.writeFileSync(srt, '1\n00:00:00,500 --> 00:00:01,500\nHello there\n\n2\n00:00:02,000 --> 00:00:02,600\nSecond line\n');
  await click('.asset-tabs button:nth-child(2)');
  const cut = read();
  await page.send('Page.setInterceptFileChooserDialog', {enabled: true});
  let subtitlePicker;
  const detachPicker = page.on('Page.fileChooserOpened', e => {subtitlePicker = e;});
  await click('.subtitles > .subtitles-actions button');
  for (let i = 0; !subtitlePicker && i < 50; i++) await sleep(20);
  detachPicker();
  assert.ok(subtitlePicker?.backendNodeId, 'Subtitle Import did not open a file picker');
  await page.send('DOM.setFileInputFiles', {files: [srt], backendNodeId: subtitlePicker.backendNodeId});
  await page.waitFor('document.querySelector(".subtitles-status")?.textContent.includes("2 captions ready from Captions.srt")');
  assert.deepEqual(read(), cut, 'previewing subtitles must leave the cut untouched');
  await click('.subtitles-review button.primary');
  await page.waitFor('__studio.edit.texts.length === ' + (cut.texts.length + 2) + ' && !__studio.dirty && !__studio.saving');
  await page.waitFor('document.querySelector(".subtitles-status")?.textContent.includes("Added 2 captions")');
  await page.send('Page.setDownloadBehavior', {behavior: 'allow', downloadPath: output});
  await click('button[aria-label="Download SRT"]');
  const downloaded = path.join(output, id + '.srt');
  for (let i = 0; !fs.existsSync(downloaded) && i < 150; i++) await sleep(100);
  const text = fs.existsSync(downloaded) ? fs.readFileSync(downloaded, 'utf8') : '';
  assert.equal((text.match(/-->/g) || []).length, 2, 'the SRT download should hold the two added captions');
  assert.ok(text.includes('00:00:00,500 --> 00:00:01,500\nHello there'), 'first caption timing: ' + text);
  assert.ok(text.includes('00:00:02,000 --> 00:00:02,600\nSecond line'), 'second caption timing: ' + text);
  await page.key('z', 4);
  await page.waitFor('__studio.edit.texts.length === ' + cut.texts.length + ' && !__studio.dirty && !__studio.saving');
  assert.deepEqual(read(), cut, 'one Undo must remove every subtitle added');
  assert.deepEqual(page.errors, []);
  console.log('ok    Subtitle files: preview leaves the cut untouched, Add places 2 timed captions, SRT download matches, one Undo restores');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error('Check evidence in ' + output, page.errors.slice(-2));
  throw error;
} finally {
  await page.close();
  fs.rmSync(dir, {force: true, recursive: true, maxRetries: 4});
  fs.rmSync(sample, {force: true});
}
