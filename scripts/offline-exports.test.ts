// The real still route and MP4 job, using a temporary desktop app and library.
// CUE_TEST_OFFLINE=1 also exercises the pinned local shell and Xcode on an Apple silicon Mac.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {inspect} from 'node:util';
import express from 'express';
import {emptyEdit, type EditDoc, type RenderStatus} from '../shared/types.ts';

const temp = await mkdtemp(path.join(tmpdir(), 'cue offline '));
after(() => rm(temp, {recursive: true, force: true}));
const root = path.join(temp, 'app');
const repo = path.join(temp, 'library');
const state = path.join(temp, 'state');
const project = path.join(repo, 'videos', 'demo');
process.env.STUDIO_REPO = repo;
process.env.STUDIO_STATE = state;
process.env.CUE_DESKTOP_ROOT = root;
process.env.STUDIO_CHROME = path.join(temp, 'no-chrome');
const {setDesktopMediaOrigin} = await import('../server/paths.ts');
const {editHash} = await import('../server/chat.ts');
const {registerFrameExport} = await import('../server/frameExport.ts');
const {startRender} = await import('../server/render.ts');
const app = express();
const token = 'ea'.repeat(32);
app.use(express.json());
app.use('/' + token + '/media/demo', express.static(project));
registerFrameExport(app);
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
setDesktopMediaOrigin(base + '/' + token);
await mkdir(path.join(project, 'raw'), {recursive: true});
const edit: EditDoc = {...emptyEdit(), width: 160, height: 90, texts: [],
  clips: [{id: 'a', src: 'raw/one.mp4', in: 0, out: 1 / 30, muted: true}]};

async function still(cut: EditDoc): Promise<Response> {
  const raw = JSON.stringify(cut);
  await writeFile(path.join(project, 'edit.json'), raw);
  return fetch(base + '/api/project/demo/frame', {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Base-Hash': editHash(raw)},
    body: JSON.stringify({frame: 0}),
  });
}

function video(cut: EditDoc): Promise<RenderStatus> {
  return new Promise(resolve => {
    startRender('demo', cut, status => {
      if (status.stage === 'done' || status.stage === 'error') resolve(status);
    });
  });
}

test('a detached motion anchor blocks the still before opening the renderer', async () => {
  const response = await still({...edit, texts: [{
    id: 'phrase', kind: 'caption', text: 'changed', clip: 'a',
    originalMotion: {anchor: {first: 1, count: 2, fingerprint: 123}, design: {
      version: 1, timing: {relativeTo: 'caption', offset: 0, duration: 1},
      layers: [{path: [['M', 0, 1], ['L', 1, 1]], color: '#ffce08', width: 4, keys: [{at: 0, draw: 0}, {at: 1, draw: 1}]}],
    }},
  }]});
  assert.equal(response.status, 400);
  assert.match(await response.text(), /select.*words/i);
});

test('a missing packaged composition gives actionable guidance for both export paths', async t => {
  t.mock.method(console, 'error', () => {});
  const response = await still(edit);
  assert.equal(response.status, 500);
  assert.match(await response.text(), /render\/index.html.*reinstall/i);
  const result = await video(edit);
  assert.equal(result.stage, 'error');
  assert.match(result.error, /render\/index.html.*reinstall/i);
});

const smoke = {skip: process.env.CUE_TEST_OFFLINE !== '1', timeout: 240_000};
test('Xcode stages the offline helpers and the packaged QR tool works without swiftc', smoke, async () => {
  const {buildMacTools} = await import('./buildMacTools.ts');
  const {macTool} = await import('../server/macTool.ts');
  const {QR} = await import('../server/share.ts');
  const output = path.join(root, 'tools/mac');
  await buildMacTools(output);
  assert.deepEqual((await readdir(output)).sort(), ['caption-layout', 'draw-qr', 'find-person', 'listen', 'read-picture']);
  const original = process.env.PATH;
  try {
    process.env.PATH = temp;
    assert.match(await macTool(QR, ['test']), /^[01]+\n[01\n]+$/);
  } finally {
    process.env.PATH = original;
  }
  assert.ok(!(await readdir(temp)).includes('state'));
});

test('the staged headless shell draws a PNG and encodes an MP4 through the private media URL', smoke, async t => {
  const cache = fileURLToPath(new URL('../node_modules/.remotion/chrome-headless-shell/', import.meta.url));
  const {browserRevision: revision, stageBrowser} = await import('./desktopBuildRuntime.ts');
  assert.equal((await readFile(path.join(cache, revision, 'VERSION'), 'utf8')).trim(), revision);
  const browser = path.join(cache, revision, 'mac-arm64/chrome-headless-shell-mac-arm64');
  const checkout = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  stageBrowser(checkout, root, path.join(browser, 'chrome-headless-shell'));
  const {buildComposition} = await import('./desktopBuildCode.ts');
  await buildComposition(checkout, root, new Set());
  const ffmpeg = fileURLToPath(new URL('../node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg', import.meta.url));
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=0.2',
    '-pix_fmt', 'yuv420p', path.join(project, 'raw/one.mp4')]);
  // The final publication guard checks live membership, even for a standalone video.
  const {initializeDesktopLibrary, requireDesktopVideo} = await import('../server/desktopLibrary.ts');
  await writeFile(path.join(project, 'edit.json'), JSON.stringify(edit));
  await initializeDesktopLibrary();
  requireDesktopVideo('demo');

  // Simulate Finder launch from outside the checkout, with no command-line tools on PATH.
  const cwd = process.cwd();
  const original = process.env.PATH;
  t.after(() => { process.chdir(cwd); process.env.PATH = original; });
  process.chdir(temp);
  process.env.PATH = temp;
  const response = await still(edit);
  assert.equal(response.status, 200, response.ok ? undefined : await response.text());
  const png = Buffer.from(await response.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [160, 90]);
  const result = await video(edit);
  assert.equal(result.stage, 'done', JSON.stringify(result));
  const movie = await readFile(path.join(project, result.out));
  assert.equal(movie.toString('ascii', 4, 8), 'ftyp');
  for (const input of [png, movie]) {
    const pixel = execFileSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1',
      '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], {input});
    assert.ok(pixel[0] > 230 && pixel[1] < 20 && pixel[2] < 20, 'expected the red test clip');
  }

  await t.test('a graphics-only export preserves the selected palette in tagged BT.709', async () => {
    const colors = ['#266cf6', '#0fa55e', '#f45b4f', '#f02791'];
    const graphics: EditDoc = {...edit, clips: [], scenes: [{
      version: 1, id: 'palette', name: 'Palette', from: 0, frames: 2, width: 160, height: 90,
      layers: colors.map((fill, i) => ({type: 'rect', id: 'field-' + i, x: i * 40 + 20, y: 45, width: 40, height: 90, fill})),
    }]};
    const result = await video(graphics);
    assert.equal(result.stage, 'done', JSON.stringify(result));
    const file = path.join(project, result.out);
    const probe = path.join(checkout, 'node_modules/@seankit/ffprobe-darwin-arm64/bin/ffprobe');
    const tags = execFileSync(probe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=color_space,color_transfer,color_primaries,color_range', '-of', 'json', file], {encoding: 'utf8'});
    assert.partialDeepStrictEqual(JSON.parse(tags).streams[0], {
      color_space: 'bt709', color_primaries: 'bt709', color_transfer: 'bt709', color_range: 'tv',
    });
    const rgb = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
    colors.forEach((hex, i) => {
      const offset = 3 * (45 * 160 + 40 * i + 20);
      const expected = Buffer.from(hex.slice(1), 'hex');
      assert.ok(expected.every((value, j) => Math.abs(rgb[offset + j] - value) <= 2), hex);
    });
  });

  const log = t.mock.method(console, 'error', () => {});
  const missing = {...edit, clips: [{...edit.clips[0], src: 'raw/missing.mp4'}]};
  assert.equal((await still(missing)).status, 500);
  const failed = await video(missing);
  assert.equal(failed.stage, 'error');
  assert.ok(!failed.error.includes(token));
  assert.ok(!inspect(log.mock.calls, {depth: null}).includes(token));
});
