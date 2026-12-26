// Exercise the shipped server in a fresh library with direct outbound IP blocked.
// macOS disallows wrapping Electron's own UI sandbox in a second sandbox.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeCueRoot, stageCue} from './desktop-test.mjs';
import {offlineLaunch, verifyNetwork} from './desktopMetrics.ts';

function checkFrames(ffmpeg, input, frames) {
  const bytes = 180 * 320 * 3;
  const rgb = execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-i', 'pipe:0', '-vf', 'scale=180:320:flags=area',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], {input, maxBuffer: bytes * (frames + 1)});
  assert.equal(rgb.length, bytes * frames);
  for (let i = 0; i < frames; i++) {
    const offset = i * bytes;
    const [r,g,b] = rgb.subarray(offset + 3000, offset + 3003);
    assert.ok(r > 200 && g < 40 && b < 40, 'Expected the red source in frame ' + i);
    let white = 0;
    for (let p = offset + 130 * 180 * 3; p < offset + 200 * 180 * 3; p += 3) {
      if (rgb[p] > 200 && rgb[p+1] > 200 && rgb[p+2] > 200) white++;
    }
    assert.ok(white > 60, 'Missing caption in frame ' + i + ' (' + white + ' white pixels)');
  }
}

async function startServer(app) {
  // Stand in for the utility-process port. Keep its private capability inside this process.
  process.parentPort = new EventEmitter();
  const ready = new Promise(resolve => {process.parentPort.postMessage = resolve;});
  await import(path.join(app, 'server/index.mjs'));
  const {port, token} = await ready;
  return async (route, {method = 'GET', body, base} = {}) => {
    const headers = {Authorization: 'Bearer ' + token};
    if (base) headers['X-Base-Hash'] = base;
    const upload = Buffer.isBuffer(body);
    if (body) headers['Content-Type'] = upload ? 'application/octet-stream' : 'application/json';
    const response = await fetch('http://127.0.0.1:' + port + route, {
      method, headers, body: upload ? body : JSON.stringify(body), redirect: 'error',
    });
    if (!response.ok) throw new Error(route + ' failed: ' + await response.text());
    if (response.headers.get('content-type') === 'image/png') return Buffer.from(await response.arrayBuffer());
    return response.json();
  };
}

async function makeCut(api, ffmpeg) {
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=180x320:r=30:d=1',
    '-c:v', 'libx264', 'red.mp4']);
  const post = (route, body) => api(route, {method: 'POST', body});
  const project = await post('/api/desktop/projects', {title: 'Offline'});
  const {mediaId, src} = await post('/api/project/' + project.id + '/import?scope=project&name=red.mp4', await readFile('red.mp4'));
  const {id} = await post('/api/desktop/videos', {title: 'Offline cut', projectId: project.id, mediaIds: [mediaId], style: 'bold'});
  const endpoint = '/api/project/' + id;
  const {hash, edit} = await api(endpoint);
  const body = {...edit, clips: [{id: 'a', src, in: 0.2, out: 0.6, muted: true}],
    texts: [{kind: 'caption', id: 'words', clip: 'a', text: 'Offline', scale: 2, enter: 'none', exit: 'none', color: '#ffffff', y: 0.5}]};
  const saved = await api(endpoint + '/edit', {method: 'PUT', body, base: hash});
  assert.ok(saved.hash && saved.hash !== hash);
  await writeFile('cut.json', JSON.stringify({id, hash: saved.hash}), {flag: 'wx'});
}

async function checkExports(api, ffmpeg) {
  const {id, hash} = JSON.parse(await readFile('cut.json', 'utf8'));
  const endpoint = '/api/project/' + id;
  const saved = await api(endpoint);
  assert.equal(saved.hash, hash);
  assert.equal(saved.edit.texts[0].text, 'Offline');
  const post = (path, body) => api(endpoint + path, {method: 'POST', body, base: hash});
  const png = await post('/frame', {frame: 4});
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080,1920]);
  checkFrames(ffmpeg, png, 1);
  const {started, status} = await post('/render', {filename: 'Offline export'});
  assert.equal(started, true);
  const limit = Date.now() + 150000;
  while (Date.now() < limit) {
    const current = await api(endpoint + '/render');
    assert.equal(current.id, status.id);
    if (current.stage === 'done') {
      assert.equal(current.out, 'out/Offline export.mp4');
      const file = path.join('videos', id, current.out);
      checkFrames(ffmpeg, await readFile(file), 12);
      await writeFile('verified', current.out, {flag: 'wx'});
      return;
    }
    assert.ok(!['error', 'cancelled'].includes(current.stage), JSON.stringify(current));
    await delay(200);
  }
  throw new Error('Offline MP4 did not finish in time.');
}

async function worker() {
  await verifyNetwork();
  assert.equal(process.cwd(), process.env.STUDIO_REPO);
  assert.equal(await readFile('.cue-test-root', 'utf8'), 'isolated\n');
  const app = process.env.CUE_DESKTOP_ROOT;
  const api = await startServer(app);
  const ffmpeg = path.join(app, 'tools/ffmpeg');
  if (process.argv[3] === 'import') await makeCut(api, ffmpeg);
  else await checkExports(api, ffmpeg);
  process.parentPort.emit('message', {data: 'shutdown'});
}

if (process.argv[2] === '--worker') {
  try {
    await worker();
  } catch (error) {
    console.error(error);
    process.exit(1); // The packaged server may still be listening.
  }
} else {
  const root = await makeCueRoot();
  try {
    const staged = process.argv.includes('--staged');
    const bundle = path.resolve('dist/Cue-darwin-arm64/Cue.app/Contents');
    const app = staged ? await stageCue(root) : path.join(bundle, 'Resources/app');
    const runtime = staged ? process.execPath : path.join(bundle, 'MacOS/Cue');
    const {command, args} = await offlineLaunch(runtime, [import.meta.filename, '--worker']);
    for (const step of ['import', 'export']) {
      execFileSync(command, [...args, step], {
        cwd: root, stdio: ['ignore', 'inherit', 'inherit'], timeout: 240000,
        env: {
          CUE_DESKTOP_ROOT: app, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state'), ELECTRON_RUN_AS_NODE: '1',
          HOME: root, TMPDIR: root, CUE_TEST_ROOT: root, LANG: 'en_US.UTF-8', PATH: path.join(app, 'tools') + ':/usr/bin:/bin',
        },
      });
    }
    // An early clean shutdown without decoded outputs must still fail.
    assert.equal(await readFile(path.join(root, 'verified'), 'utf8'), 'out/Offline export.mp4');
    console.log('ok   ', staged ? 'Staged' : 'Packaged', 'server imported, saved, restarted and exported a captioned PNG and 12-frame MP4 under the loopback sandbox (no UI)');
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 5});
  }
}
