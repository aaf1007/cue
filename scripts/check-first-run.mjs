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
  // Replace the imported file at its path with a same-length lime-green clip: Rescan must show it in the preview.
  // Samples the centre pixel of the preview's decoded frame; null until the video has data.
  const centreRgb = `(() => {
    const v = document.querySelector('.player-wrap video');
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const x = c.getContext('2d');
    x.drawImage(v, 0, 0);
    const d = x.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
    return [d[0], d[1], d[2]];
  })()`;
  // The single colour test: lime green. Sent to the page as source so both sides use the same predicate.
  const isLime = rgb => Boolean(rgb) && rgb[1] > 200 && rgb[0] < 80 && rgb[2] < 80;
  await page.waitFor('(' + centreRgb + ') !== null', {what: 'the imported clip shown in the preview'});
  const originalRgb = await page.evaluate(centreRgb);
  assert.equal(isLime(originalRgb), false, 'The imported clip must not already be lime green');
  const savedCut = read();
  const undoDepth = await page.evaluate('__studio.undoDepth');
  const replacement = path.join(output, 'Lime reel.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=lime:size=270x480:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', replacement]);
  fs.renameSync(replacement, path.join(dir, 'raw', path.basename(sample)));
  await click('[aria-label="Rescan raw/"]');
  // Wait for the decoded frame to be lime, polling until Rescan's replacement reaches the preview.
  await page.waitFor('(' + isLime.toString() + ')(' + centreRgb + ')', {timeout: 30000, what: 'the lime-green replacement in the preview'});
  assert.deepEqual(read(), savedCut, 'Rescan must leave the saved cut unchanged');
  assert.equal(await page.evaluate('__studio.undoDepth'), undoDepth, 'Rescan must leave the undo depth unchanged');
  console.log('ok    Rescan showed a replaced file of the same length in the preview, cut and undo unchanged');
  console.log('ok    Picked and imported a file, marked it into a cut and loaded its filmstrip');
  await page.goto(origin);
  await page.waitFor('window.__studio?.edit?.clips.length === 1');
  assert.equal(await page.evaluate('__studio.edit.clips[0].src'), 'raw/Sample reel.mp4');
  assert.deepEqual(page.errors, []);
  console.log('ok    Saved cut restored on reload');
} catch (error) {
  await shot('failed').catch(() => {});
  console.error('Check evidence in ' + output, page.errors.slice(-2));
  throw error;
} finally {
  await page.close();
  fs.rmSync(dir, {force: true, recursive: true, maxRetries: 4});
  fs.rmSync(sample, {force: true});
}
