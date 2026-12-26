// Exercise the shipped frame route and renderer without wrapping Electron's own UI sandbox.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {emptyEdit} from '../shared/types.ts';
import {makeCueRoot, stageCue} from './desktop-test.mjs';
import {offlineLaunch, verifyNetwork} from './desktopMetrics.ts';

async function renderFrame() {
  await verifyNetwork();
  assert.equal(process.cwd(), process.env.STUDIO_REPO);
  assert.equal(await readFile('.cue-test-root', 'utf8'), 'isolated\n');
  const app = process.env.CUE_DESKTOP_ROOT;
  const ffmpeg = path.join(app, 'tools/ffmpeg');
  await mkdir('videos');
  await mkdir('videos/demo/raw', {recursive: true});
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1',
    '-c:v', 'libx264', 'videos/demo/raw/red.mp4']);
  const edit = {...emptyEdit(), width: 160, height: 90, texts: [],
    clips: [{id: 'a', src: 'raw/red.mp4', in: 0, out: 1, muted: true}]};
  await writeFile('videos/demo/edit.json', JSON.stringify(edit));

  // Stand in for Electron's utility-process port. Keep its private capability in this process.
  process.parentPort = new EventEmitter();
  const ready = new Promise(resolve => { process.parentPort.postMessage = resolve; });
  await import(path.join(app, 'server/index.mjs'));
  const {port, token} = await ready;
  const endpoint = 'http://127.0.0.1:' + port + '/api/project/demo';
  const headers = {Authorization: 'Bearer ' + token};
  const {hash} = await fetch(endpoint + '/hash', {headers, redirect: 'error'}).then(r => r.json());
  const frame = await fetch(endpoint + '/frame', {
    method: 'POST', headers: {...headers, 'Content-Type': 'application/json', 'X-Base-Hash': hash},
    body: JSON.stringify({frame: 0}), redirect: 'error',
  });
  if (!frame.ok) throw new Error('Frame export failed: ' + await frame.text());
  assert.equal(frame.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await frame.arrayBuffer());
  const pixels = execFileSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    {input: png});
  assert.equal(pixels.length, 160 * 90 * 3);
  const [r, g, b] = pixels.subarray((45 * 160 + 80) * 3);
  assert.ok(r > 200 && g < 40 && b < 40, 'Expected the red fixture in the exported PNG');
  await writeFile('verified.png', png, {flag: 'wx'});
  process.parentPort.emit('message', {data: 'shutdown'});
}

if (process.argv[2] === '--worker') {
  try {
    await renderFrame();
  } catch (error) {
    console.error(error);
    process.exit(1); // The packaged server may still be listening.
  }
} else {
  const root = await makeCueRoot();
  try {
    const staged = process.argv.includes('--staged');
    const app = staged ? await stageCue(root) : path.resolve('dist/Cue-darwin-arm64/Cue.app/Contents/Resources/app');
    const {command, args} = await offlineLaunch(process.execPath, [import.meta.filename, '--worker']);
    execFileSync(command, args, {
      cwd: root, stdio: ['ignore', 'inherit', 'inherit'], timeout: 120000,
      env: {
        CUE_DESKTOP_ROOT: app, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state'),
        HOME: root, TMPDIR: root, CUE_TEST_ROOT: root, LANG: 'en_US.UTF-8', PATH: path.join(app, 'tools') + ':/usr/bin:/bin',
      },
    });
    // An early clean shutdown without a verified frame must still fail.
    const png = await readFile(path.join(root, 'verified.png'));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    console.log('ok   ', staged ? 'Staged' : 'Packaged', 'server rendered a verified PNG under the loopback sandbox (Node host, no UI)');
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 5});
  }
}
