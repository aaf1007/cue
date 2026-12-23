// What the checks that add things to a cut share: a project of their own on the sandbox server, the editor in a browser,
// worked as a person would, and the editor's preview held against the export.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {cachedBundle} from '../server/bundle.ts';
import {HOST, PORT, STUDIO, VIDEOS, checkStub} from '../server/paths.ts';
import {emptyEdit} from '../shared/types.ts';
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
export async function inEditor({project}, assetTab, work) {
  const page = await launch({width: 1319, height: 902});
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

// Pictures from the composition as an export draws it. still(edit, frame, file) draws one.
export async function withRenderer({urls}, first, work) {
  const serveUrl = await cachedBundle(STUDIO);
  const browserOpts = {browserExecutable: CHROME, chromeMode: 'chrome-for-testing'};
  const chrome = await openBrowser('chrome', browserOpts);
  const common = (edit) => ({serveUrl, inputProps: {edit, urls: urls(edit)}, puppeteerInstance: chrome, logLevel: 'error', ...browserOpts});
  try {
    const composition = await selectComposition({...common(first), id: 'Vlog'});
    await work(async (edit, frame, output) => {
      await renderStill({...common(edit), composition: {...composition, props: {edit, urls: urls(edit)}}, frame, output, imageFormat: 'png'});
      return output;
    });
  } finally {
    await chrome.close({silent: true}).catch(() => {});
  }
}

// The largest share of the picture that differs between the editor's preview and the export, over these moments of the
// cut: {frame, name}. More than `limit` fails. Two export pages work beside the preview's one.
export async function previewLikeExport(made, edit, moments, limit) {
  const pictures = path.join(made.folder, 'pictures');
  fs.mkdirSync(pictures, {recursive: true});
  const file = ({frame}, side) => path.join(pictures, `${frame}-${side}.png`);
  const page = await launch({width: edit.width, height: edit.height});
  try {
    await page.goto(`${base}/__test/preview?project=${made.project}&frame=0`);
    await page.waitFor('window.__previewReady === true', {timeout: 30000, what: 'the preview page'});
    await withRenderer(made, edit, async (still) => {
      const left = [...moments];
      const exports = async () => {
        for (let one = left.shift(); one; one = left.shift()) await still(edit, one.frame, file(one, 'export'));
      };
      const previews = async () => {
        for (const one of moments) {
          await page.evaluate(`__previewSeek(${one.frame})`);
          fs.writeFileSync(file(one, 'preview'), await page.screenshot({x: 0, y: 0, width: edit.width, height: edit.height}));
        }
      };
      await Promise.all([exports(), exports(), previews()]);
    });
  } finally {
    await page.close();
  }
  const shares = moments.map((one) => diffShare(readRgb(file(one, 'preview')), readRgb(file(one, 'export'))));
  const wrong = moments.flatMap(({name}, i) => (shares[i] > limit ? [`${name}: ${(shares[i] * 100).toFixed(2)}% of the picture`] : []));
  assert.deepEqual(wrong, [], 'the preview differs from the export');
  return `${moments.length} moments, at most ${(Math.max(...shares) * 100).toFixed(3)}% of a picture differs from the export`;
}
