// Run inside the numbered project's editor, after its full-length export.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion} from '../shared/originalMotion.ts';
import {alignMotionClip, compareMotionPixels} from './desktopMotion.ts';

// Two pens meet under the phrase. The lower right hook waits for the left
// to arrive. This description lives only in the check, outside Cue's bundle.
const hooks = {
  version: 1, timing: {relativeTo: 'words', offset: 0, tail: 0.4},
  layers: [
    {
      color: '#FF35EE', width: 9,
      path: [['M', -0.03, 0.2], ['L', -0.03, 0.87], ['Q', -0.03, 1.22, 0.12, 1.22], ['L', 0.48, 1.22]],
      keys: [{at: 0, draw: 0}, {at: 0.4, draw: 1}, {at: 1, draw: 1}],
    },
    {
      color: '#37FF52', width: 7,
      path: [['M', 0.52, 1.22], ['L', 0.85, 1.22], ['C', 1.03, 1.22, 1.03, 1, 1.03, 0.8], ['L', 1.03, 0.2]],
      keys: [{at: 0, draw: 0}, {at: 0.4, draw: 0}, {at: 0.8, draw: 1}, {at: 1, draw: 1}],
    },
  ],
};
const loop = {...yellowLoop, timing: {relativeTo: 'words', offset: 0, tail: 0.5}};
const base = {kind: 'caption', enter: 'none', exit: 'none', highlight: '#00FFFF', scale: 1.5};
const first = {...base, id: 'loop', text: 'say one by one now', clip: 'left',
  follow: {type: 'highlight', at: [0, 6 / 30, 12 / 30, 17 / 30, 26 / 30]}};
const second = {...base, id: 'hooks', text: 'see both sides now', clip: 'right', x: 0.6, y: 0.68,
  follow: {type: 'highlight', at: [0, 0.2, 0.5, 0.8]}};
second.originalMotion = bindMotion(second, hooks, {first: 1, count: 2, fps: 30});

const clean = '!__studio.dirty && !__studio.saving';
const paths = 'document.querySelectorAll(".player-wrap [data-caption-motion] path")';
const drawing = action => '[data-drawing="' + action + '"]';

async function reopen(page) {
  const previous = await page.evaluate('performance.timeOrigin');
  await page.send('Page.reload');
  await page.waitFor(`performance.timeOrigin !== ${previous} && window.__studio?.edit?.texts[0]?.id === 'loop' &&
    document.querySelector('.player-wrap video')?.readyState >= 2 && ${clean}`, {timeout: 30000});
}

async function seek(page, frame) {
  await page.evaluate(`__studio.player.pause(); __studio.player.seekTo(${frame}); true`);
  await page.waitFor('__studio.frame === ' + frame);
  await page.evaluate('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
}

async function fill(page, selector, value) {
  await page.press(selector);
  await page.key('a', 4, ['selectAll']);
  await page.type(value);
  await page.key('Tab');
}

async function choosePhrase(page, last) {
  for (const [name, index] of [['First word', 1], ['Last word', last]]) {
    await page.evaluate(`{
      const field = document.querySelector('dialog select[aria-label="${name}"]');
      field.value = '${index}';
      field.dispatchEvent(new Event('change', {bubbles: true}));
    }`);
  }
  await page.waitFor('!!document.querySelector("dialog [data-caption-motion] path")');
  await page.press(drawing('apply'));
}

async function editMotion(page, saved) {
  await page.press('[data-lane-id="loop"]');
  await page.press('.strip-btn[aria-label="Animation"]');
  await page.press(drawing('loop'));
  await fill(page, 'dialog [aria-label="After last word"]', '0.5');
  await choosePhrase(page, 3);
  await seek(page, 24);
  await page.waitFor(paths + '.length === 1');
  await page.press('.strip-btn[aria-label="Position"]');
  for (const [key, value] of [['x', '38'], ['y', '58'], ['w', '34']]) {
    await fill(page, '.inspector input[data-field="' + key + '"]', value);
  }
  await page.waitFor(paths + '.length === 2 && ' + clean);
  const moved = {...first, x: 0.38, y: 0.58, w: 0.34,
    originalMotion: bindMotion(first, loop, {first: 1, count: 3, fps: 30})};
  assert.deepEqual((await saved()).texts, [moved, second]);
  assert.deepEqual(loop.layers.map(({color, width}) => [color, width]), [['#FFDA26', 5]]);
  await seek(page, 12);
  await page.press('button[aria-label="Split"]');
  await page.waitFor('__studio.edit.clips.length === 3 && ' + clean);
  const split = await saved();
  assert.deepEqual(split.clips.map(c => [c.in, c.out]), [[0, 0.4], [0.4, 1.4], [1.4, 2.8]]);
  const continuation = split.texts[1];
  assert.deepEqual(split.texts, [moved, continuation, second]);
  assert.equal(continuation.clip, split.clips[1].id);
  assert.deepEqual(continuation.follow.clock, {elapsed: 0.4, rate: 1});
  assert.equal(continuation.originalMotion.split.caption, 12);
  assert.deepEqual(continuation.originalMotion.design, loop);

  await page.press('[data-lane-id="loop"]');
  await page.press('.strip-btn[aria-label="Text"]');
  await seek(page, 11);
  await fill(page, '.inspector textarea[aria-label="Text"]', 'say one by now');
  await page.waitFor('!!document.querySelector("[data-drawing=repair]") && ' + clean);
  const broken = await saved();
  assert.deepEqual(broken.texts[0], {...moved, text: 'say one by now'});
  assert.equal(await page.evaluate(paths + '.length'), 0);
  await page.press(drawing('repair'));
  await page.waitFor('document.querySelector("[data-drawing=apply]")?.disabled');
  assert.match(await page.evaluate('document.querySelector(".drawing-footer [role=alert]").innerText'), /replacement words/i);
  await choosePhrase(page, 2);
  await page.waitFor('!!document.querySelector("[data-drawing=edit]") && ' + clean);
  // Deleting a word invalidates the speech times. Reconnect to caption time.
  const repaired = (await saved()).texts[0];
  assert.equal(repaired.originalMotion.design.timing.relativeTo, 'caption');
  assert.deepEqual(repaired.originalMotion.design.layers, loop.layers);
  assert.deepEqual(repaired.originalMotion.anchor, bindMotion(repaired, repaired.originalMotion.design,
    {first: 1, count: 2, fps: 30}).anchor);
  await page.waitFor(paths + '.length > 0');
  for (const expected of [broken, split]) {
    await page.press('button[aria-label="Undo"]');
    await page.waitFor(clean);
    assert.deepEqual(await saved(), expected);
  }
  return split;
}

export async function checkDesktopMotion({page, root, project, folder, src}) {
  assert.equal(await readFile(path.join(root, '.cue-test-root'), 'utf8'), 'isolated\n');
  assert.equal(folder, path.join(root, 'videos', project));
  const saved = async () => JSON.parse(await readFile(path.join(folder, 'edit.json'), 'utf8'));
  const endpoint = '/api/project/' + encodeURIComponent(project);
  const put = edit => page.evaluate(`fetch('${endpoint}/edit', {method: 'PUT', headers: {
    'Content-Type': 'application/json', 'X-Base-Hash': __studio.savedHash
  }, body: JSON.stringify(${JSON.stringify(edit)})}).then(async r => ({status:r.status, body:await r.json()}))`);
  const before = await saved();
  assert.deepEqual(await page.evaluate('__studio.edit'), before);
  assert.equal(before.clips[0].src, src);
  const setup = await put({...before, style: 'clean', texts: [first, second], clips: [
    {id: 'left', src, in: 0, out: 1.4}, {id: 'right', src, in: 1.4, out: 2.8},
  ]});
  assert.equal(setup.status, 200, JSON.stringify(setup.body));
  await reopen(page);
  const good = await editMotion(page, saved);
  console.log('ok    Moved and wrapped the loop, split mid-stroke, repaired the deleted word and undid both edits');

  for (const [design, reason] of [[undefined, /design needs an object/], [{...hooks, url: 'https://invalid.example/ink'}, /unsupported field/]]) {
    const bad = structuredClone(good);
    bad.texts.at(-1).originalMotion.design = design;
    const response = await put(bad);
    assert.equal(response.status, 400);
    assert.match(response.body.error, reason);
    assert.deepEqual(await saved(), good);
    assert.deepEqual(await page.evaluate('__studio.edit'), good);
  }
  await reopen(page);
  assert.deepEqual(await page.evaluate('__studio.edit'), good);
  await page.press('[data-lane-id="hooks"]');
  await page.press('.strip-btn[aria-label="Text"]');
  await page.press(drawing('edit'));
  await page.waitFor('document.querySelector("dialog [aria-label=Layer]")?.options.length === 2');
  await fill(page, 'dialog [aria-label="Stroke width"]', '12');
  await page.press(drawing('apply'));
  await page.waitFor('__studio.edit.texts.at(-1).originalMotion.design.layers[0].width === 12 && ' + clean);
  await page.press('button[aria-label="Undo"]');
  await page.waitFor(clean);
  assert.deepEqual(await saved(), good);
  await reopen(page);
  assert.deepEqual(await page.evaluate('__studio.edit'), good);
  console.log('ok    Rejected missing and untrusted designs, reopened and edited the saved two-layer drawing');
  const file = await exportDesktopCut(page, endpoint, folder);
  await compareExport(page, root, file);
  assert.deepEqual(await saved(), good);
}

export async function exportDesktopCut(page, endpoint, folder, {format='mp4', configure, verifyReceipt} = {}) {
  const read = route => `fetch('${endpoint}/${route}').then(r => r.json())`;
  const old = await page.evaluate(read('render'));
  const prior = await page.evaluate(read('exports'));
  await page.press('[data-render]');
  // A relaunch can restore the previous receipt. Wait for its file details
  // to finish moving the controls, then use Export current cut.
  const receipt = 'dialog[aria-label="Export complete"]';
  const fileReady = `!!document.querySelector('${receipt} .cue-export-file')`;
  const title = await page.waitFor('document.querySelector("dialog.cue-export[open]")?.ariaLabel');
  if (title === 'Export complete') {
    await page.waitFor(fileReady);
    await page.press(receipt + ' .cue-export-files > .cue-export-actions button.cue-primary');
  }
  await page.waitFor('!!document.querySelector("[data-confirm-export]")');
  if (configure) await configure();
  else if (format === 'mov') {
    await page.evaluate(`(() => {
      const input = document.querySelector('dialog.cue-export select[aria-label="File format"]');
      input.value = 'mov';
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
  }
  await page.waitFor('document.querySelector("[data-confirm-export]")?.innerText.includes("'+format.toUpperCase()+'")');
  await page.press('[data-confirm-export]');
  const result = await page.waitFor(`(async () => {
    const s = await ${read('render')};
    return s?.id && s.id !== ${JSON.stringify(old?.id)} && ['done','error','cancelled'].includes(s.stage) && s;
  })()`, {timeout: 240000, interval: 350, what: 'the new '+format+' export to finish'});
  assert.equal(result.stage, 'done', JSON.stringify(result));
  assert.match(result.out, /^out\/[^/]+\.(mp4|mov)$/);
  assert.equal(path.extname(result.out), '.'+format);
  assert.equal(result.format ?? 'mp4',format);
  assert.ok(!prior.exports.some(entry => entry.file === result.out), 'export reused a previous file');
  const current = await page.evaluate(read('exports'));
  assert.ok(current.exports.some(entry => entry.file === result.out), 'video missing from export list');
  await page.waitFor(fileReady);
  if (verifyReceipt) await verifyReceipt(result);
  // Export details can resize the dialog between pointer down and up.
  // Dismiss the native dialog without relying on the moving close button.
  await page.key('Escape');
  await page.waitFor('!document.querySelector("dialog.cue-export[open]")');
  return path.join(folder, result.out);
}

// Frame, spoken word (zero based), visible fraction of each stroke. Hand
// calculated from the word times, independent of Cue's clocks and easing.
// The loop spans [6,32), with 25 steps. The two hooks span [48,69).
const moments = [
  [5, 0, 0], [6, 1, 0], [11, 1, 7 / 24], [12, 2, 0.42], [16, 2, 119 / 150],
  [17, 3, 497 / 600], [25, 3, 1], [26, 4, 1], [31, 4, 0], [32, 4, 0],
  [47, 0, 0, 0], [48, 1, 0, 0], [52, 1, 0.5, 0], [56, 1, 1, 0],
  [57, 2, 1, 0.125], [60, 2, 1, 0.5], [65, 2, 1, 1], [66, 3, 1, 1],
  [68, 3, 1, 1], [69, 3, 0, 0],
];
const crop = {width: 1080, height: 512, top: 960};

// Executed in the editor. Measure the words, excluding their trailing spaces.
// Use a detached Canvas as the reference, without reading any rendered SVG.
function measure({crop, layers, targets, draw}) {
  const frame = document.querySelector('.player-wrap [data-overlay]').getBoundingClientRect();
  const scale = frame.width / crop.width;
  const clip = {x: frame.left, y: frame.top + crop.top * scale,
    width: frame.width, height: crop.height * scale, scale: 1 / (scale * devicePixelRatio)};
  const spans = document.querySelectorAll('.player-wrap [data-text-part=text] > span > span');
  const words = Array.from(spans, span => {
    const range = document.createRange();
    range.selectNodeContents(span.firstChild);
    range.setEnd(span.firstChild, span.textContent.trimEnd().length);
    const r = range.getBoundingClientRect();
    return {text: span.textContent.trim(), x: (r.left - frame.left) / scale, y: (r.top - frame.top) / scale - crop.top,
      width: r.width / scale, height: r.height / scale};
  });
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  const ctx = canvas.getContext('2d');
  ctx.fillRect(0, 0, crop.width, crop.height);
  ctx.lineJoin = ctx.lineCap = 'round';
  const ruler = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [i, layer] of layers.entries()) {
    if (!draw[i]) continue;
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = layer.width;
    for (const [start, end] of targets) {
      const {x, y, height} = words[start];
      const width = words[end].x + words[end].width - x;
      const d = layer.path.map(([op, ...points]) =>
        op + points.map((v, j) => j % 2 ? y + height * v : x + width * v).join(' ')).join(' ');
      ruler.setAttribute('d', d);
      const length = ruler.getTotalLength();
      ctx.setLineDash([length * draw[i], length + 1]);
      ctx.stroke(new Path2D(d));
    }
  }
  return {clip, words, png: canvas.toDataURL().split(',')[1]};
}

async function capture(page, root, [frame, said, ...draw], displayScale) {
  await seek(page, frame);
  const wrapped = frame < 42;
  const layers = wrapped ? loop.layers : hooks.layers;
  const targets = wrapped ? [[1, 2], [3, 3]] : [[1, 2]];
  const options = JSON.stringify({crop, layers, targets, draw});
  const {clip, words, png} = await page.evaluate(`(${measure})(${options})`);
  assert.equal(words.map(w => w.text).join(' '), wrapped ? first.text : second.text, 'caption at frame ' + frame);
  const rows = wrapped ? [words.slice(0, 3), words.slice(3)] : [words];
  for (const [line, row] of rows.entries()) {
    const right = row.at(-1);
    const center = (row[0].x + right.x + right.width) / 2;
    assert.ok(Math.abs(center - crop.width * (wrapped ? 0.38 : 0.6)) < 2, 'caption X at frame ' + frame);
    const y = (wrapped ? 0.58 : 0.68) * 1920 - crop.top + line * 66 * 1.2;
    assert.ok(row.every(word => Math.abs(word.y - y) < 3), 'wrong caption row at frame ' + frame);
  }
  const shot = await page.send('Page.captureScreenshot', {
    format: 'png', clip: alignMotionClip(clip, displayScale), captureBeyondViewport: true,
  });
  const preview = Buffer.from(shot.data, 'base64');
  await writeFile(path.join(root, 'motion-' + frame + '.png'), preview);
  return {frame, words, said, preview, reference: Buffer.from(png, 'base64')};
}

const binary = name => path.resolve('node_modules/@seankit', name + '-darwin-arm64/bin', name);
const bytes = crop.width * crop.height * 3;

function rgb(args) {
  const data = execFileSync(binary('ffmpeg'), ['-v', 'error', ...args, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    {maxBuffer: bytes * (moments.length + 1), timeout: 60000, killSignal: 'SIGKILL'});
  assert.equal(data.length, bytes * moments.length, 'one RGB crop per motion sample');
  return index => data.subarray(index * bytes, (index + 1) * bytes);
}

async function compareExport(page, root, file) {
  const video = JSON.parse(execFileSync(binary('ffprobe'), ['-v', 'error', '-of', 'json', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,nb_frames', file])).streams[0];
  assert.deepEqual([video.width, video.height, video.avg_frame_rate, video.nb_frames], [1080, 1920, '30/1', '84']);
  // Exercise the light surround on every Mac so the white caption check catches edge bleed.
  await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'light'}]});
  const overlay = 'document.querySelector(".player-wrap [data-overlay]").getBoundingClientRect()';
  // Collapse the tracks so their height stays fixed when resizing the window.
  await page.press('[aria-label="Hide timeline"]');
  // Read the native pixel ratio before viewport() overrides it with 1.
  const displayScale = await page.evaluate('devicePixelRatio');
  await page.viewport(1920, 1200);
  await page.waitFor('innerHeight === 1200 && !!document.querySelector(".tl-closed")');
  // The CSS canvas resizes synchronously. Its player overlay follows in ResizeObserver.
  // Size from the container, then wait for exactly two output pixels per CSS pixel.
  const chromeHeight = await page.evaluate('innerHeight - document.querySelector(".player-wrap .canvas").getBoundingClientRect().height');
  await page.viewport(1920, Math.round(chromeHeight + video.height / 2));
  await page.waitFor(overlay + '.width === ' + video.width / 2 + ' && ' + overlay + '.height === ' + video.height / 2,
    {what:'the caption preview at half resolution'});
  const select = moments.map(([frame]) => 'eq(n,' + frame + ')').join('+');
  const mp4 = rgb(['-i', file, '-vf', `select='${select}',crop=${crop.width}:${crop.height}:0:${crop.top}`, '-fps_mode', 'passthrough']);
  const samples = [];
  for (const moment of moments) samples.push(await capture(page, root, moment, displayScale));
  // With synchronous stdin, FFmpeg can wait for EOF after the last PNG.
  // Give it the complete sequence in the disposable test folder instead.
  const decode = async key => {
    const sequence = path.join(root, 'motion-' + key + '.pngs');
    await writeFile(sequence, Buffer.concat(samples.map(sample => sample[key])));
    return rgb(['-f', 'image2pipe', '-c:v', 'png', '-i', sequence]);
  };
  const preview = await decode('preview');
  const reference = await decode('reference');
  for (const [i, {frame, words, said}] of samples.entries()) {
    compareMotionPixels({width: crop.width, frame, words, said, reference: reference(i), preview: preview(i), mp4: mp4(i)});
  }
  console.log('ok    Checked loop, hooks and highlighted words against preview and MP4 at', samples.length, 'frames');
}
