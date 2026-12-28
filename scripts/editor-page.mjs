// What the checks that add things to a cut share: a project of their own on the sandbox server, the editor in a browser,
// worked as a person would, and the editor's preview held against the export.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {cachedBundle} from '../server/bundle.ts';
import {isStartupError} from '../server/renderRecovery.ts';
import {HOST, PORT, STUDIO, VIDEOS, checkStub} from '../server/paths.ts';
import {emptyEdit, totalFrames} from '../shared/types.ts';
import {CHROME, launch, sleep} from './cdp.mjs';
import {diffShare, readRgb} from './img.mjs';

checkStub();
assert.notEqual(PORT, 4317);
export const base = 'http://' + HOST + ':' + PORT;
const run = randomUUID().slice(0, 8);

// `record` makes its footage in the folder's raw/.
export async function makeProject(name, record) {
  const project = `zz-${name}-${run}`;
  const folder = path.join(VIDEOS, project);
  const api = base + '/api/project/' + project;
  fs.mkdirSync(path.join(folder, 'raw'), {recursive: true});
  record(folder);
  const save = (fields) => {
    const edit = {...emptyEdit(), notes: project, texts: [], clips: [], ...fields};
    fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(edit));
    return edit;
  };
  save();
  assert.equal((await fetch(api).then(r => r.json())).edit.notes, project, 'Sandbox mismatch');
  const urls = (edit) => Object.fromEntries(edit.clips.map(({src}) => [src, `${base}/media/${project}/${src}`]));
  return {project, folder, api, save, urls};
}

// Runs the parts at the same time and removes their projects, unless one failed or --keep asks for them.
export async function together(projects, parts) {
  let failed = true;
  try {
    await Promise.all(parts);
    failed = false;
  } finally {
    if (!failed && !process.argv.includes('--keep')) for (const {folder} of projects) fs.rmSync(folder, {recursive: true, force: true});
    else console.log(projects.map(({folder}) => folder).join('\n'));
  }
  process.exit(); // the renderer keeps its servers for half a minute
}

const q = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';

// The editor open on the project. `work` gets the page and these; what the page looked like is kept when it throws.
// autoplay: false makes it a page that needs a click before it may play sound. script runs before the page's own. args: more
// of Chrome's own flags.
export async function inEditor({project}, assetTab, work, {autoplay, script, args} = {}) {
  const page = await launch({width: 1319, height: 902, autoplay, args});
  if (script) await page.send('Page.addScriptToEvaluateOnNewDocument', {source: script});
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
  // `late`: seconds the page hangs while it plays, so that playback skips past where it stops.
  const playsOnce = async (back, late = 0) => {
    await page.waitFor('window.__studio.player.isPlaying()', {what: 'it to play'});
    await page.evaluate(`{const until = performance.now() + ${late * 1000}; while (performance.now() < until);}`);
    await page.waitFor('!window.__studio.player.isPlaying()', {what: 'it to stop'});
    await page.waitFor(`window.__studio.frame === ${back}`, {what: 'the playhead back on frame ' + back});
  };
  const seek = async (frame) => {
    await page.evaluate(`window.__studio.player.seekTo(${frame})`);
    await page.waitFor(`window.__studio.frame === ${frame}`, {what: 'frame ' + frame});
    await sleep(60);
  };
  try {
    await page.goto(base + '/api/chat/stub');
    await page.evaluate(`Object.entries(${JSON.stringify({'studio.tab': 'edit', 'studio.project': project, 'studio.assetTab': assetTab})}).forEach(([key, value]) => localStorage.setItem(key, value))`);
    await page.goto(base);
    await page.waitFor('!!window.__studio?.player && !!document.querySelector("[data-clip-id]")', {timeout: 30000, what: 'the editor'});
    await work({page, q, at, click, playsOnce, seek});
    assert.deepEqual(page.errors, []);
  } catch (error) {
    const shot = path.join(VIDEOS, '..', project + '.png');
    fs.writeFileSync(shot, await page.screenshot());
    console.error('The editor as it failed: ' + shot);
    throw error;
  } finally {
    await page.close();
  }
}

// An audio file into the project as the editor sends one: to 'soundtrack' or 'sounds'. What comes back goes in the cut.
export async function importAudio({api}, route, file) {
  const answer = await fetch(`${api}/${route}?name=${encodeURIComponent(path.basename(file))}`, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: fs.readFileSync(file)});
  const imported = await answer.json();
  assert.ok(answer.ok, imported.error);
  return imported;
}

// Exports the cut through the endpoints the editor uses. The left channel of the MP4's sound, as an array of samples.
export const RATE = 48000;
export async function exportSound({api, folder}, edit, limit = 240) {
  const signal = AbortSignal.timeout(limit * 1000);
  const saved = await fetch(api + '/edit', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(edit), signal});
  assert.ok(saved.ok, 'the cut was not saved: ' + await saved.text());
  const started = await fetch(api + '/render', {method: 'POST', signal}).then(r => r.json());
  assert.equal(started.started, true, started.error);
  let job;
  do {
    await sleep(250);
    job = await fetch(api + '/render', {signal}).then(r => r.json());
  } while (!['error', 'done'].includes(job?.stage));
  assert.equal(job.stage, 'done', job.error);
  const out = path.join(folder, job.out);
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,nb_frames', '-of', 'json', out]));
  assert.equal(Number(info.streams.find(s => s.codec_name === 'h264')?.nb_frames), totalFrames(edit));
  assert.ok(info.streams.some(s => s.codec_name === 'aac'));
  const raw = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-vn', '-af', 'pan=mono|c0=c0', '-ar', String(RATE), '-f', 'f32le', '-'], {maxBuffer: 2 ** 26});
  return {out, pcm: new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))};
}

// How loud one tone is `t` seconds in: a projection over the 0.1 s around it, so other tones add almost nothing.
export function toneAt(pcm, t, hz, rate = RATE) {
  const count = Math.round(rate / 10);
  const begin = Math.round(t * rate) - count / 2;
  let sin = 0, cos = 0;
  for (let i = begin; i < begin + count; i++) {
    sin += (pcm[i] ?? 0) * Math.sin(2 * Math.PI * hz * i / rate);
    cos += (pcm[i] ?? 0) * Math.cos(2 * Math.PI * hz * i / rate);
  }
  return Math.hypot(sin, cos) / (count / 2);
}

// Each still opens its own loopback page. Retry the specific renderer
// startup failures handled by exports, never a failed frame comparison.
async function openRendererPage(render) {
  try {
    return await render();
  } catch (error) {
    if (!isStartupError(error)) throw error;
    console.warn('Retrying renderer startup:', error.message);
    return render();
  }
}

// Pictures from the composition as an export draws it. still(edit, frame, file) draws one.
export async function withRenderer({urls}, first, work) {
  const serveUrl = await cachedBundle(STUDIO);
  const browserOpts = {browserExecutable: CHROME, chromeMode: 'chrome-for-testing'};
  const chrome = await openBrowser('chrome', browserOpts);
  const common = (edit) => ({serveUrl, inputProps: {edit, urls: urls(edit)}, puppeteerInstance: chrome, logLevel: 'error', ...browserOpts});
  try {
    const composition = await openRendererPage(() => selectComposition({...common(first), id: 'Vlog'}));
    await work(async (edit, frame, output) => {
      await openRendererPage(() => renderStill({...common(edit), composition: {...composition, props: {edit, urls: urls(edit)}}, frame, output, imageFormat: 'png'}));
      return output;
    });
  } finally {
    await chrome.close({silent: true}).catch(() => {});
  }
}

// The largest share of the picture that differs between the editor's preview and the export, over these moments of the
// cut: {frame, name}. More than `limit` fails. Two export pages work beside the preview's one. A busy Mac can show a video's
// picture some time after its seek is over, so one that differs is looked at again: only one that stays wrong is wrong.
export async function previewLikeExport(made, edit, moments, limit) {
  const looks = path.join(made.folder, 'looks');
  fs.mkdirSync(looks, {recursive: true});
  const file = ({frame}, side) => path.join(looks, `${frame}-${side}.png`);
  const page = await launch({width: edit.width, height: edit.height});
  const shares = [];
  try {
    await page.goto(`${base}/__test/preview?project=${made.project}&frame=0`);
    await page.waitFor('window.__previewReady === true', {timeout: 30000, what: 'the preview page'});
    await withRenderer(made, edit, async (still) => {
      const left = moments.map((one) => ({...one, ...Promise.withResolvers()}));
      const exported = left.map(({promise}) => promise);
      const exports = async () => {
        for (let one = left.shift(); one; one = left.shift()) one.resolve(await still(edit, one.frame, file(one, 'export')));
      };
      const previews = async () => {
        for (const [i, one] of moments.entries()) {
          await page.evaluate(`__previewSeek(${one.frame})`);
          const wanted = readRgb(await exported[i]);
          for (let look = 0; look < 5 && !(shares[i] <= limit); look++) {
            if (look) await sleep(200);
            fs.writeFileSync(file(one, 'preview'), await page.screenshot({x: 0, y: 0, width: edit.width, height: edit.height}));
            shares[i] = diffShare(readRgb(file(one, 'preview')), wanted);
          }
        }
      };
      await Promise.all([exports(), exports(), previews()]);
    });
  } finally {
    await page.close();
  }
  const wrong = moments.flatMap(({name}, i) => (shares[i] > limit ? [`${name}: ${(shares[i] * 100).toFixed(2)}% of the picture`] : []));
  assert.deepEqual(wrong, [], 'the preview differs from the export');
  return `${moments.length} moments, at most ${(Math.max(...shares) * 100).toFixed(3)}% of a picture differs from the export`;
}
