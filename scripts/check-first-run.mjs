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
  // Wait for import to finish writing its thumbnail before replacing it twice at the same path.
  await page.waitFor('!!document.querySelector(".bin-thumb img")?.naturalWidth', {what: 'the imported thumbnail'});
  const thumb = path.join(dir, 'thumbs', 'Sample reel.jpg');
  const originalThumb = fs.readFileSync(thumb);
  const frame = colour => {
    const file = path.join(output, colour + '.jpg');
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=' + colour + ':size=240x426', '-frames:v', '1', file]);
    return file;
  };
  const trigger = () => page.evaluate(`document.querySelector('.pp-trigger img')?.getAttribute('src') ?? null`);
  const shows = test => page.waitFor(`(async () => {
    const img = document.querySelector('.pp-trigger img');
    await img?.decode().catch(() => {});
    if (!img?.naturalWidth) return false;
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 1, 1);
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
    return ${test};
  })()`, {what: 'picker thumbnail with ' + test});
  const cardShows = () => page.evaluate(`(() => {
    const css = document.querySelector('.pp-card .pp-cover')?.style.backgroundImage ?? '';
    const img = document.querySelector('.pp-trigger img');
    return !!css && !!img && new URL(css.slice(4, -1).replace(/^"|"$/g, ''), location.href).href === img.src;
  })()`);
  try {
    fs.copyFileSync(frame('red'), thumb);
    await click('.pp-trigger');
    await shows('r > 200 && gr < 60 && b < 60');
    assert.ok(await cardShows(), 'picker card does not show the trigger thumbnail');
    const before = await trigger();
    await click('.pp-trigger');
    fs.renameSync(frame('lime'), thumb);
    await click('.pp-trigger');
    await page.waitFor(`document.querySelector('.pp-trigger img')?.getAttribute('src') !== ${JSON.stringify(before)}`, {what: 'a new picker thumbnail URL'});
    await shows('gr > 200 && r < 60 && b < 60');
    assert.ok(await cardShows(), 'picker card does not show the new thumbnail');
    await click('.pp-trigger');
    console.log('ok    Picker thumbnail and card show a replaced cover image under a new URL');
  } finally {
    fs.writeFileSync(thumb, originalThumb);
  }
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
  // Replace the imported file at its path with a same-length lime-green clip: Rescan must show it in the preview,
  // the Source preview reopened from the bin and Saved versions, each playing the editor's versioned URL.
  // Samples the centre pixel of a video's decoded frame; null until the video has data.
  const centreRgb = selector => `(() => {
    const v = document.querySelector(${JSON.stringify(selector)});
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
  // Polls one player until its decoded centre pixel is lime (or not), up to 30 s; returns the last sample with its URL minus any #t hash.
  const poll = async (selector, lime) => {
    let result;
    for (let i = 0; i < 150; i++) {
      const rgb = await page.evaluate(centreRgb(selector));
      const src = await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.currentSrc ?? null`);
      result = {rgb, src: src?.split('#')[0]};
      if (rgb && isLime(rgb) === lime) break;
      await sleep(200);
    }
    return result;
  };
  // Opens the imported recording's Source preview from the bin, then closes it.
  const sourceCheck = async lime => {
    if (await page.evaluate('!!document.querySelector("dialog[open].source-monitor")')) {
      await click('.source-monitor [aria-label="Close source"]');
      await page.waitFor('!document.querySelector("dialog[open].source-monitor")');
    }
    await click('.bin-item');
    await page.waitFor('document.querySelector(".source-monitor video")?.readyState >= 2', {what: 'the source preview'});
    const result = await poll('.source-monitor video', lime);
    await click('.source-monitor [aria-label="Close source"]');
    await page.waitFor('!document.querySelector("dialog[open].source-monitor")');
    return result;
  };
  // Opens Saved versions, where the temporary version below is the selected row, then closes it.
  const versionsCheck = async lime => {
    await click('.version-trigger');
    await page.waitFor('document.querySelector(".versions video")?.readyState >= 2', {what: 'the saved version preview'});
    const result = await poll('.versions video', lime);
    await click('[aria-label="Close versions"]');
    await page.waitFor('!document.querySelector("dialog[open].versions")');
    return result;
  };
  await page.waitFor('(' + centreRgb('.player-wrap video') + ') !== null', {what: 'the imported clip shown in the preview'});
  const originalRgb = await page.evaluate(centreRgb('.player-wrap video'));
  assert.equal(isLime(originalRgb), false, 'The imported clip must not already be lime green');
  const savedCut = read();
  const undoDepth = await page.evaluate('__studio.undoDepth');
  // A temporary automatic version of the same recording with another note; removed again below.
  const tempVersion = path.join(dir, '.studio', 'history', 'edit-1899999999999.json');
  fs.mkdirSync(path.dirname(tempVersion), {recursive: true});
  fs.writeFileSync(tempVersion, JSON.stringify({...savedCut, notes: 'versions check'}));
  try {
    const sourceBefore = await sourceCheck(false);
    const versionsBefore = await versionsCheck(false);
    assert.equal(isLime(sourceBefore.rgb), false, 'The Source preview must not already be lime green');
    assert.equal(isLime(versionsBefore.rgb), false, 'Saved versions must not already be lime green');
    const replacement = path.join(output, 'Lime reel.mp4');
    const target = path.join(dir, 'raw', path.basename(sample));
    const original = fs.statSync(target);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=lime:size=270x480:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', replacement]);
    fs.utimesSync(replacement, original.atime, original.mtime);
    fs.renameSync(replacement, target);
    await click('[aria-label="Rescan raw/"]');
    // Wait for the decoded frame to be lime, polling until Rescan's replacement reaches the preview.
    await page.waitFor('(' + isLime.toString() + ')(' + centreRgb('.player-wrap video') + ')', {timeout: 30000, what: 'the lime-green replacement in the preview'});
    assert.deepEqual(read(), savedCut, 'Rescan must leave the saved cut unchanged');
    assert.equal(await page.evaluate('__studio.undoDepth'), undoDepth, 'Rescan must leave the undo depth unchanged');
    const editorAfter = await poll('.player-wrap video', true);
    const sourceAfter = await sourceCheck(true);
    const versionsAfter = await versionsCheck(true);
    assert.equal(isLime(sourceAfter.rgb), true, 'The Source preview reopened after Rescan still shows the old frame');
    assert.equal(isLime(versionsAfter.rgb), true, 'Saved versions reopened after Rescan still shows the old frame');
    assert.ok(editorAfter.src?.includes('?v='), 'The editor preview URL is not versioned: ' + editorAfter.src);
    assert.equal(sourceAfter.src, editorAfter.src, 'The Source preview URL is not the editor\'s versioned URL');
    assert.equal(versionsAfter.src, editorAfter.src, 'The Saved versions URL is not the editor\'s versioned URL');
  } finally {
    fs.rmSync(tempVersion, {force: true});
  }
  console.log('ok    Rescan showed a replaced file of the same length in the preview, cut and undo unchanged');
  console.log('ok    Picked and imported a file, marked it into a cut and loaded its filmstrip');
  // The saved cut's project is the real one; the missing name must not win the reload.
  await page.evaluate(`localStorage.setItem('studio.project', ${JSON.stringify(missing)})`);
  await page.goto(origin);
  await page.waitFor('window.__studio?.edit?.clips.length === 1');
  assert.equal(await page.evaluate('__studio.edit.clips[0].src'), 'raw/Sample reel.mp4');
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
  await page.evaluate('[...document.querySelectorAll(".tabs button")].find(b => b.textContent === "Ideas").click(); true');
  await page.waitFor('document.querySelectorAll(".card").length === 4'); // all but the null
  await page.evaluate('[...document.querySelectorAll(".card")].at(-1).click(); true');
  await page.waitFor('document.querySelector(".title-input")?.value === "Fix me"');
  assert.deepEqual(page.errors, []);
  await page.evaluate('localStorage.setItem("studio.tab", "edit"); true');
  console.log('ok    A malformed idea and a cut with a missing clip leave the library and the Ideas board open');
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
