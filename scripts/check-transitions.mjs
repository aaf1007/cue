// Transitions between recordings that carry their own frame number, three ways.
// Export one: the video keeps its length, the shot before stays on its last frame with its blur box on, its sound stops at
// the cut, and the shot after plays from its first frame. Stop every transition at a few moments: the editor's preview and
// the export draw the same picture. And add, change and remove them in the editor.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-transitions.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {cachedBundle} from '../server/bundle.ts';
import {HOST, PORT, STUDIO, VIDEOS, checkStub} from '../server/paths.ts';
import {clipSpans} from '../shared/texts.ts';
import {transitionFrames} from '../shared/transitions.ts';
import {TRANSITION_TYPES, emptyEdit, totalFrames} from '../shared/types.ts';
import {CHROME, launch, sleep} from './cdp.mjs';
import {diffShare, readRgb} from './img.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const base = 'http://' + HOST + ':' + PORT;
const run = randomUUID().slice(0, 8);
const timeout = AbortSignal.timeout(300000);
const [W, H] = [270, 480]; // the recordings' size, and the size the export is read at
const BITS = 10; // the frame number, in bars down the left fifth. The rest is a checkerboard
const BOX = {x: 0.3, y: 0.3, w: 0.2, h: 0.4};

function record(folder, name, cb, cr, tone) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:size=${W}x${H}:rate=30`,
    '-f', 'lavfi', '-i', tone ? 'sine=frequency=440:sample_rate=48000' : 'anullsrc=channel_layout=mono:sample_rate=48000',
    '-vf', `geq=lum='if(lt(X,54),30+200*mod(floor(N/pow(2,floor(Y/${H / BITS}))),2),60+120*mod(floor(X/10)+floor(Y/10),2))':cb=${cb}:cr=${cr}`,
    '-t', '3', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'aac', path.join(folder, 'raw', name)]);
}

// Each of the three has a project of its own, so they can run at the same time.
async function makeProject(name) {
  const project = `zz-transitions-${name}-${run}`;
  const folder = path.join(VIDEOS, project);
  const api = base + '/api/project/' + project;
  fs.mkdirSync(path.join(folder, 'raw'), {recursive: true});
  record(folder, 'tone.mp4', 100, 165, true);
  record(folder, 'silent.mp4', 165, 100, false);
  const save = (clips) => {
    const edit = {...emptyEdit(), notes: project, texts: [], clips};
    fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(edit));
    return edit;
  };
  save([]);
  assert.equal((await fetch(api, {signal: timeout}).then(r => r.json())).edit.notes, project, 'Sandbox mismatch');
  return {project, folder, api, save};
}

async function render({api, folder}) {
  const started = await fetch(api + '/render', {method: 'POST', signal: timeout}).then(r => r.json());
  assert.equal(started.started, true);
  for (;;) {
    const status = await fetch(api + '/render', {signal: timeout}).then(r => r.json());
    if (status?.stage === 'done') return path.join(folder, status.out);
    if (status?.stage === 'error') throw new Error('Render failed: ' + status.error);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
}

async function checkExport(made) {
  // Shot 2 wipes in from the right, so the bars at the left stay the first shot's for its first half.
  const edit = made.save([
    {id: 'before', src: 'raw/tone.mp4', in: 0.5, out: 2, speed: 1.5, blur: [{...BOX, from: 1.9}]},
    {id: 'after', src: 'raw/silent.mp4', in: 1, out: 2, transition: {type: 'wipe-left'}},
  ]);
  const [before, after] = clipSpans(edit);
  const frames = transitionFrames(edit, 1);
  assert.equal(frames, 12);
  const out = await render(made);
  const gray = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-vf', `scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], {maxBuffer: 64 * 1024 * 1024});
  assert.equal(gray.length / (W * H), totalFrames(edit), 'the export keeps the length of its shots');
  const pixel = (frame, x, y) => gray[(frame * H + y) * W + x];
  const number = (frame) => Array.from({length: BITS}, (_, bit) => (pixel(frame, 27, (bit + 0.5) * H / BITS) > 130 ? 2 ** bit : 0)).reduce((sum, value) => sum + value, 0);
  const detail = (frame, left, right) => {
    let steps = 0;
    for (let y = 200; y < 280; y++) for (let x = left; x < right; x++) steps += Math.abs(pixel(frame, x + 1, y) - pixel(frame, x, y));
    return steps / (80 * (right - left));
  };
  const last = number(after.from - 1);
  assert.equal(last, Math.floor(15 + (before.len - 1) * 1.5), 'the first shot ends on its own last frame');
  for (let n = 0; n < 5; n++) assert.equal(number(after.from + n), last, `frame ${n} of the transition holds the first shot's last frame`);
  for (const n of [frames - 1, frames, frames + 5]) assert.equal(number(after.from + n), 30 + n, `the second shot has run since the cut at its frame ${n}`);
  for (let n = 0; n < 3; n++) {
    assert.ok(detail(after.from + n, 90, 128) < 3, `the held frame keeps its blur box: ${detail(after.from + n, 90, 128)}`);
    assert.ok(detail(after.from + n, 140, 170) > 8, 'and is sharp beside it');
  }
  const samples = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-vn', '-ac', '1', '-ar', '24000', '-f', 'f32le', '-'], {maxBuffer: 4 * 1024 * 1024});
  const level = (from, to) => {
    let sum = 0;
    const [start, end] = [from, to].map((seconds) => Math.round(seconds * 24000));
    for (let i = start; i < end; i++) sum += samples.readFloatLE(i * 4) ** 2;
    return Math.sqrt(sum / (end - start));
  };
  const cut = after.from / edit.fps;
  const heard = level(cut - 0.4, cut - 0.05);
  assert.ok(heard > 0.01, 'the first shot is heard up to the cut');
  assert.ok(level(cut + 0.05, cut + frames / edit.fps) < heard * 0.01, 'the held frame has no sound');
  console.log(`Export passed · ${totalFrames(edit)} frames, the first shot held on frame ${last} for ${frames} of them, blurred and silent`);
}

async function checkLooks({project, folder, save}) {
  const shots = ['raw/tone.mp4', 'raw/silent.mp4'];
  const edit = save([
    {id: 'first', src: shots[1], in: 0.5, out: 1},
    ...TRANSITION_TYPES.map((type, i) => ({id: type, src: shots[i % 2], in: 0.1 + i * 0.05, out: 0.6 + i * 0.05, transition: {type}, ...(i % 3 ? {} : {blur: [BOX], zoom: {scale: 1.3, x: 0.4, y: 0.6}})})),
  ]);
  const inputProps = {edit, urls: Object.fromEntries(shots.map((src) => [src, `${base}/media/${project}/${src}`]))};
  const serveUrl = await cachedBundle(STUDIO);
  const browserOpts = {browserExecutable: CHROME, chromeMode: 'chrome-for-testing'};
  const chrome = await openBrowser('chrome', browserOpts);
  const page = await launch({width: 1080, height: 1920});
  const pictures = path.join(folder, 'pictures');
  fs.mkdirSync(pictures);
  const wrong = [];
  const shares = [];
  try {
    const common = {serveUrl, inputProps, puppeteerInstance: chrome, logLevel: 'error', ...browserOpts};
    const composition = await selectComposition({...common, id: 'Vlog'});
    await page.goto(`${base}/__test/preview?project=${project}&frame=0`);
    await page.waitFor('window.__previewReady === true', {timeout: 30000, what: 'the preview page'});
    const moments = clipSpans(edit).filter(({clip}) => clip.transition).flatMap(({clip, from, index}) =>
      [2, 5, transitionFrames(edit, index) - 2].map((at) => ({frame: from + at, name: `${clip.id} at its frame ${at}`, file: path.join(pictures, `${clip.id}-${at}`)})));
    // Two export pages at a time, beside the preview's one.
    const left = [...moments];
    const exportStills = async () => {
      for (let one = left.shift(); one; one = left.shift()) await renderStill({...common, composition, frame: one.frame, output: `${one.file}-export.png`, imageFormat: 'png'});
    };
    const previews = async () => {
      for (const {frame, file} of moments) {
        await page.evaluate(`__previewSeek(${frame})`);
        fs.writeFileSync(`${file}-preview.png`, await page.screenshot({x: 0, y: 0, width: 1080, height: 1920}));
      }
    };
    await Promise.all([exportStills(), exportStills(), previews()]);
    for (const {name, file} of moments) {
      const share = diffShare(readRgb(`${file}-preview.png`), readRgb(`${file}-export.png`));
      shares.push(share);
      if (share > 0.002) wrong.push(`${name}: ${(share * 100).toFixed(2)}% of the picture`);
    }
  } finally {
    await page.close();
    await chrome.close({silent: true}).catch(() => {});
  }
  assert.deepEqual(wrong, [], 'the preview differs from the export');
  console.log(`Preview passed · ${shares.length} moments of ${TRANSITION_TYPES.length} transitions, at most ${(Math.max(...shares) * 100).toFixed(3)}% of a picture differs from the export`);
}

async function checkEditor({project, save}) {
  const edit = save(['raw/tone.mp4', 'raw/silent.mp4', 'raw/tone.mp4'].map((src, i) => ({id: 'shot' + (i + 1), src, in: 0.5, out: 2.5, muted: true})));
  const page = await launch({width: 1319, height: 902});
  const q = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const at = async (selector) => {
    await page.waitFor(q(selector) + '?.offsetWidth > 0', {what: selector});
    return page.evaluate(`(() => {
      const el = ${q(selector)};
      el.scrollIntoView({block: 'nearest'});
      const r = el.getBoundingClientRect(), [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      return {x, y, left: r.left, top: r.top, right: r.right, bottom: r.bottom, covered: !el.contains(document.elementFromPoint(x, y))};
    })()`);
  };
  const click = async (selector) => {
    const {x, y, covered} = await at(selector);
    assert.ok(!covered, selector + ' is covered');
    await page.click(x, y);
    await sleep(80);
  };
  const tile = async (name) => click(`.cut-tile:nth-child(${await page.evaluate(`[...document.querySelectorAll('.cut-tile')].findIndex(t => t.innerText === ${JSON.stringify(name)}) + 1`)})`);
  const into = (index) => page.evaluate(`window.__studio.edit.clips[${index}].transition ?? null`);
  const heading = () => page.evaluate(q('.cut-head h3') + '.innerText');
  const marks = () => page.evaluate(`[...document.querySelectorAll('.cut-mark')].map(m => [m.dataset.cutId, m.classList.contains('plain') ? 'plain' : 'set', m.classList.contains('on')].join(' '))`);
  // `late`: seconds the page hangs while it plays, so that playback skips past where it stops.
  const playsOnce = async (cut, late = 0) => {
    await page.waitFor('window.__studio.player.isPlaying()', {what: 'the cut to play'});
    await page.evaluate(`{const until = performance.now() + ${late * 1000}; while (performance.now() < until);}`);
    await page.waitFor('!window.__studio.player.isPlaying()', {what: 'the cut to stop'});
    await page.waitFor(`window.__studio.frame === ${cut}`, {what: 'the playhead back on the cut'});
  };
  try {
    await page.goto(base + '/api/chat/stub');
    await page.evaluate(`Object.entries(${JSON.stringify({'studio.tab': 'edit', 'studio.project': project, 'studio.assetTab': 'media'})}).forEach(([key, value]) => localStorage.setItem(key, value))`);
    await page.goto(base);
    await page.waitFor('!!window.__studio?.player && !!document.querySelector("[data-clip-id]")', {timeout: 30000, what: 'the editor'});
    assert.deepEqual(await marks(), [], 'plain cuts have no marker until the transitions are open');

    // The cut at the playhead is the one they are for.
    await click('.asset-tab:nth-child(5)');
    assert.deepEqual(await marks(), ['shot2 plain true', 'shot3 plain false']);
    assert.equal(await heading(), 'Shot 1 → 2');
    await click('[data-clip-id="shot3"]');
    assert.equal(await heading(), 'Shot 2 → 3');

    // One is added, plays once and stops back on its cut, and is the one picked: Delete takes it, not the shot.
    await tile('Whip');
    assert.deepEqual(await into(2), {type: 'whip-left'});
    await playsOnce(120, 2);
    assert.equal(await page.evaluate('window.__studio.selection'), null);
    assert.deepEqual(await marks(), ['shot2 plain false', 'shot3 set true']);
    await click('.cut-ways .to-up');
    assert.deepEqual(await into(2), {type: 'whip-up'});
    await playsOnce(120, 3); // past the end of the video
    await tile('Push');
    assert.deepEqual(await into(2), {type: 'push-up'}, 'another one goes the same way');
    await click('.num:has([data-field="transition"]) input[type="number"], input[type="number"][data-field="transition"]');
    await page.key('a', 4, ['selectAll']);
    await page.type('0.75');
    await page.key('Enter');
    assert.deepEqual(await into(2), {type: 'push-up', dur: 0.75});
    await tile('Spin');
    assert.deepEqual(await into(2), {type: 'spin', dur: 0.75}, 'and keeps its length');
    assert.equal(await page.evaluate(q('.cut-ways button') + '.disabled'), true, 'this one has no direction');
    await page.key('Delete');
    assert.equal(await into(2), null);
    assert.equal(await page.evaluate('window.__studio.edit.clips.length'), 3);
    await page.key('z', 4);
    assert.deepEqual(await into(2), {type: 'spin', dur: 0.75});

    // On every cut, and off one again from its marker.
    await click('.cut-all');
    assert.deepEqual([await into(0), await into(1), await into(2)], [null, {type: 'spin', dur: 0.75}, {type: 'spin', dur: 0.75}]);
    assert.equal(await page.evaluate(q('.cut-all') + '.disabled'), true);
    await click('[aria-label="Play this cut"]');
    await click('.asset-tab:nth-child(1)');
    assert.equal(await page.evaluate('window.__studio.player.isPlaying()'), true);
    await click('[data-cut-id="shot2"]');
    assert.equal(await page.evaluate(q('.asset-tab.on') + '.innerText'), 'Transitions');
    assert.equal(await heading(), 'Shot 1 → 2');
    await sleep(300);
    assert.deepEqual(await page.evaluate('[window.__studio.frame, window.__studio.player.isPlaying()]'), [60, false], 'going to another cut stops the one that plays');
    await tile('None');
    assert.deepEqual([await into(1), await into(2)], [null, {type: 'spin', dur: 0.75}]);

    // A shot that is selected shows alone: the playhead goes past its transition.
    await click('[data-clip-id="shot3"]');
    await page.waitFor(`window.__studio.frame === ${120 + 23}`, {what: 'the shot on its own'});

    // The marker leaves room over it to trim either shot, and moves with the cut.
    const mark = await at('[data-cut-id="shot3"]');
    const {right, top} = await at('[data-clip-id="shot2"]');
    assert.ok(mark.top - top > 12, 'there is room over the marker');
    await page.drag(right - 4, top + 6, right - 39, top + 6);
    await page.waitFor('window.__studio.edit.clips[1].out < 2.3', {what: 'the trim'});
    const moved = await at('[data-cut-id="shot3"]');
    assert.ok(Math.abs(mark.x - moved.x - 35) < 4, `the marker moved ${mark.x - moved.x} px with its cut`);

    // With one shot there is no cut.
    for (const id of ['shot2', 'shot3']) {
      await click(`[data-clip-id="${id}"]`);
      await page.key('Delete');
    }
    assert.match(await page.evaluate(q('[data-transitions]') + '.innerText'), /add another shot first/);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.cut-tile')].every(t => t.disabled)`), true);
    assert.deepEqual(page.errors, []);
    console.log(`Editor passed · transitions added, turned, timed, copied to ${edit.clips.length - 1} cuts and removed`);
  } catch (error) {
    const shot = path.join(VIDEOS, '..', 'transitions-editor.png');
    fs.writeFileSync(shot, await page.screenshot());
    console.error('The editor as it failed: ' + shot);
    throw error;
  } finally {
    await page.close();
  }
}

const projects = await Promise.all(['export', 'looks', 'editor'].map(makeProject));
const [toExport, toCompare, toEdit] = projects;
let failed = true;
try {
  await Promise.all([checkEditor(toEdit).then(() => checkExport(toExport)), checkLooks(toCompare)]);
  failed = false;
} finally {
  if (!failed && !process.argv.includes('--keep')) for (const {folder} of projects) fs.rmSync(folder, {recursive: true, force: true});
  else console.log(projects.map(({folder}) => folder).join('\n'));
}
process.exit(); // the renderer keeps its servers for half a minute
