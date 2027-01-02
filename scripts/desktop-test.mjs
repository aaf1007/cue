import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {constants, existsSync} from 'node:fs';
import {cp, mkdtemp, realpath, writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {connectPage, sleep} from './cdp.mjs';

const tools = path.resolve('node_modules/@seankit');
const binary = name => path.join(tools, name + '-darwin-arm64/bin', name);
const ffmpeg = args => execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args], {maxBuffer: 16 * 1024 ** 2});

// The two magenta gaps and their high tones make even single-frame errors at a cut measurable.
export function desktopSample(root) {
  const file = path.join(root, 'Numbered source.mp4');
  const segments = [['0xb7323e', 420, 4], ['magenta', 1800, 1], ['0x239942', 640, 8], ['magenta', 1800, 1], ['0x2947ae', 850, 3]];
  const inputs = segments.flatMap(([color, hz, duration]) => [
    '-f', 'lavfi', '-i', 'color=c=' + color + ':s=360x640:r=30:d=' + duration,
    '-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':sample_rate=48000:duration=' + duration,
  ]);
  const stream = segments.map((_, i) => '[' + (i * 2) + ':v][' + (i * 2 + 1) + ':a]').join('');
  ffmpeg([...inputs, '-filter_complex', stream + 'concat=n=5:v=1:a=1[v][a];[v]' +
    'drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:text=%{n}:fontsize=68:fontcolor=white:x=(w-text_w)/2:y=210[out]',
    '-map', '[out]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-c:a', 'aac', file]);
  return file;
}

// Same interview, different bytes and duration, for testing independent file identities.
export function shortDesktopSample(recording) {
  return ffmpeg(['-i',recording,'-t','1','-c','copy','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
}

export function verifyCut(file) {
  verifyNumberedShots(file, [
    {frames: 120, channel: 0, hz: 420},
    {frames: 240, channel: 1, hz: 640},
    {frames: 90, channel: 2, hz: 850},
  ]);
  const textFrame = ffmpeg(['-ss','1','-i',file,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-']);
  let turquoise = 0;
  for (let i = 0; i < textFrame.length; i += 3) {
    if (textFrame[i] < 100 && textFrame[i+1] > 180 && textFrame[i+2] > 175) turquoise++;
  }
  assert.ok(turquoise > 100, 'Custom path missing at 1 s');
}

export function verifyNumberedShots(file, shots) {
  const frames = shots.flatMap(shot => Array(shot.frames).fill(shot));
  const streams = JSON.parse(execFileSync(binary('ffprobe'), ['-v','error','-of','json','-show_streams', file])).streams;
  const video = streams.find(s => s.codec_type === 'video');
  assert.equal(video.codec_name, 'h264');
  assert.equal(streams.find(s => s.codec_type === 'audio')?.codec_name, 'aac');
  assert.equal(video.width, 1080);
  assert.equal(video.height, 1920);
  assert.equal(video.avg_frame_rate, '30/1');
  assert.equal(video.nb_frames, String(frames.length));
  const rgb = ffmpeg(['-i', file, '-vf', 'crop=16:16:16:16,scale=1:1,format=rgb24', '-f','rawvideo','-']);
  assert.equal(rgb.length, frames.length * 3);
  for (let f = 0; f < frames.length; f++) {
    const channels = Array.from(rgb.subarray(3*f,3*f+3));
    const expected = frames[f].channel;
    assert.ok(channels[expected] > 100 && channels.every((c,i) => i === expected || c < 110),
      'Wrong source at frame ' + f + ', RGB ' + channels.join(', '));
  }
  const audio = ffmpeg(['-i',file,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']);
  assert.ok(Math.abs(audio.length / 2 - frames.length*1600) < 1600, 'Audio duration drifted by a frame');
  // Check the tone on every frame, including both sides of each cut.
  for (const [frame, {hz}] of frames.entries()) {
    let rises = 0;
    const samples = audio.subarray(frame * 3200, (frame + 1) * 3200);
    for (let i = 2; i < samples.length; i += 2) {
      if (samples.readInt16LE(i-2) <= 0 && samples.readInt16LE(i) > 0) rises++;
    }
    const measured = rises * 48000 / (samples.length / 2);
    assert.ok(Math.abs(measured - hz) <= 60, 'Wrong audio at frame ' + frame + ': ' + measured + ' Hz');
  }
}

export async function makeCueRoot() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cue-desktop-')));
  await writeFile(path.join(root, '.cue-test-root'), 'isolated\n', {flag: 'wx'});
  return root;
}

// Loose Chromium tools can lose their compositor callbacks when run from a
// checkout on the Mac desktop. Exercise a relocated, self-contained stage.
export async function stageCue(root) {
  const copy = path.join(root, 'kit', 'staged-app');
  if (!existsSync(copy)) {
    await cp(path.resolve('dist/desktop'), copy, {
      recursive: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE,
    });
  }
  return copy;
}

export const defaultApp = 'dist/Cue-darwin-arm64/Cue.app';

export function desktopControls(page) {
  const viewport = async (width, height) => {
    await page.viewport(width, height);
    // Chromium acknowledges the resize before React updates the sidebar width.
    // Wait through that layout and paint before measuring the next click.
    await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  };
  const point = async selector => {
    const el = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await page.waitFor(el + '?.offsetWidth > 0 && !' + el + '.disabled');
    const result = await page.evaluate('(() => {const el = ' + el +
      ';el.scrollIntoView({block:"nearest",inline:"nearest"});const r = el.getBoundingClientRect();' +
      'const x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,covered:!el.contains(document.elementFromPoint(x,y))}})()');
    assert.equal(result.covered,false,selector + ' is covered');
    return result;
  };
  const press = async selector => {
    const {x,y} = await point(selector);
    await page.click(x,y);
  };
  const choose = async (selector,file) => {
    await page.send('Page.setInterceptFileChooserDialog',{enabled:true});
    let chooser;
    const stop = page.on('Page.fileChooserOpened', e => { chooser = e; });
    try {
      await press(selector);
      for (let i=0; !chooser && i<100; i++) await sleep(30);
      assert.ok(chooser?.backendNodeId, 'No file chooser opened for ' + selector);
      await page.send('DOM.setFileInputFiles',{files:Array.isArray(file) ? file : [file],backendNodeId:chooser.backendNodeId});
    } finally {
      stop();
      await page.send('Page.setInterceptFileChooserDialog',{enabled:false});
    }
  };
  return {...page, viewport, point, press, choose};
}

export async function startCue({root, staged = false, offline = false, app = defaultApp, welcome = false, headless = false}) {
  if (headless || process.env.CUE_HEADLESS_ONLY==='1') {
    assert.ok(!offline && !welcome);
    return (await import('./headlessDesktop.mjs')).startHeadless({root,staged,app});
  }
  if (offline) await (await import('./desktopMetrics.ts')).assertDisconnected();
  const program = path.resolve(staged ? 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' :
    path.join(app,'Contents/MacOS/Cue'));
  assert.ok(existsSync(program) && (!staged || existsSync('dist/desktop/main.cjs')),
    'Build Cue first with npm run ' + (staged ? 'build:desktop' : 'package:desktop'));
  const args = ['--remote-debugging-port=0', '--mute-audio', '--no-first-run', '--disable-background-timer-throttling'];
  // The app launcher sets the profile before Chromium starts. Only bare Electron needs it here.
  if (staged) args.push('--force-color-profile=srgb', await stageCue(root));
  const start = performance.now();
  const proc = spawn(program, args, {
    cwd: root, stdio: ['ignore','pipe','pipe'],
    env: {CUE_TEST_ROOT: root, HOME: root, PATH: '/usr/bin:/bin', TMPDIR: root, LANG:'en_US.UTF-8'},
  });
  let log = '';
  const collect = data => {
    log = (log + String(data)).slice(-12000);
    if (process.env.CUE_TEST_VERBOSE) process.stderr.write(data);
  };
  proc.stdout.on('data', collect);
  proc.stderr.on('data', collect);
  const done = once(proc, 'exit');
  const running = () => proc.exitCode === null && proc.signalCode === null;
  const onExit = () => { if (running()) proc.kill(); };
  process.once('exit', onExit);
  const discard = async () => {
    process.off('exit', onExit);
    if (!running()) return;
    proc.kill();
    const timer = setTimeout(() => { if (running()) proc.kill('SIGKILL'); }, 5000);
    await done.finally(() => clearTimeout(timer));
  };
  try {
    // Use only the endpoint printed by this test process. Never attach to the user's browser or a second app.
    let target;
    while (running() && performance.now()-start < 30000) {
      const port = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
      if (port) {
        // Electron can announce the socket before its first list of windows is responsive.
        try {
          const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal:AbortSignal.timeout(3000)});
          target = (await response.json()).find(t => t.type === 'page' && t.url.startsWith('cue://app/'));
        } catch (error) {
          if (error.name !== 'TimeoutError' && error.cause?.code !== 'ECONNREFUSED') throw error;
        }
        if (target) break;
      }
      await sleep(40);
    }
    assert.ok(target, 'No Cue window opened');
    const page = await connectPage({page:target,proc,discard});
    await page.waitFor('document.documentElement.dataset.desktop === "mac" && document.querySelector("#root button") !== null');
    const launchMs = Math.round(performance.now() - start);
    console.log('ok    Usable Cue window in', launchMs, 'ms');
    const controls = desktopControls(page);
    if (!welcome && await page.evaluate('!!document.querySelector(".cue-welcome[open]")')) {
      await controls.press('.welcome-skip');
      await page.waitFor('!!document.querySelector("[data-view=new] .nv-page")');
    }
    return {...controls, pid: proc.pid, launchMs};
  } catch (error) {
    console.error(log.slice(-2500));
    await discard();
    throw error;
  }
}

// Evaluated in the sandbox. Keep binary responses in the renderer and report only their size.
async function request(url, {method, body, bytes, base, binary}, origin='cue://app/') {
  if (!location.href.startsWith(origin) || !/^\/(api|media)\//.test(url)) throw new Error('Unexpected request destination');
  const headers = {};
  if (base) headers['X-Base-Hash'] = base;
  if (bytes) headers['Content-Type'] = 'application/octet-stream';
  else if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {method, headers,
    body: bytes ? Uint8Array.fromBase64(bytes) : JSON.stringify(body)});
  const data = binary || !response.headers.get('content-type')?.includes('application/json')
    ? {size: (await response.arrayBuffer()).byteLength, type: response.headers.get('content-type')}
    : await response.json();
  return {status: response.status, cache: response.headers.get('cache-control'), data};
}

export async function cueRequest(page, url, {status = 200, ...options} = {}) {
  const response = await page.evaluate(`(${request})(${JSON.stringify(url)},${JSON.stringify(options)},${JSON.stringify(page.fixtureOrigin)})`);
  assert.equal(response.status, status, `${options.method ?? 'GET'} ${url} returned ${response.status} ${JSON.stringify(response.data).slice(0, 300)}`);
  if (status === 200) assert.match(response.cache, /no-store/);
  return response.data;
}

export async function inspectRequestImages(page, scope, capture) {
  const first = scope + ' .cue-image-thumbnail';
  const images = 'document.querySelectorAll(' + JSON.stringify(scope + ' img') + ')';
  const large = 'document.querySelector(".cue-image-review[open] img")';
  const viewerFocused = 'document.activeElement === document.querySelector(".cue-image-review[open] .cue-image-view")';
  const shows = index => large + '?.naturalWidth > 0 && ' + large + '.src === ' + images + '[' + index + '].src';
  await page.press(first);
  await page.waitFor(shows(0));
  await page.key('ArrowRight');
  await page.waitFor(shows(1));
  const previous = 'document.querySelector(\'.cue-image-review [aria-label="Previous image"]\')';
  await page.evaluate(previous + '.focus()');
  await page.key('Enter');
  await page.waitFor(shows(0));
  assert.ok(await page.evaluate('document.activeElement === ' + previous), 'Keyboard activation keeps button focus');
  await page.key('ArrowRight');
  await page.waitFor(shows(1));
  await capture?.('inspect-sheets');
  await page.press('.cue-image-review [aria-label="Show actual size"]');
  await page.waitFor(large + '.height === ' + large + '.naturalHeight && ' + large + '.width === ' + large + '.naturalWidth');
  assert.ok(await page.evaluate(viewerFocused), 'Zoom must keep keyboard navigation inside the review');
  await page.key('ArrowLeft');
  await page.waitFor(shows(0));
  await page.key('Escape');
  await page.waitFor('!' + large);
  await page.waitFor('document.activeElement === document.querySelector(' + JSON.stringify(first) + ')',
    {timeout:2000,what:'focus to return to the original thumbnail after closing image review'});
  const last = await page.evaluate(images + '.length - 1');
  await page.press(scope + ' figure:last-child button');
  await page.waitFor(shows(last));
  await page.press('.cue-image-review [aria-label="Previous image"]');
  await page.waitFor(shows(last - 1));
  await page.press('.cue-image-review [aria-label="Next image"]');
  await page.waitFor(shows(last));
  assert.ok(await page.evaluate(viewerFocused), 'A pointer click must leave arrow keys in the image viewer');
  await page.key('ArrowRight');
  await page.key('ArrowLeft');
  await page.waitFor(shows(last - 1));
  await page.press('.cue-image-review [aria-label="Close image review"]');
  await page.waitFor('!' + large);
}

const byText = (scope, text) => `Array.from(document.querySelectorAll(${JSON.stringify(scope)})).find(b=>b.offsetWidth && b.innerText.trim()===${JSON.stringify(text)})`;
export async function pressText(page, scope, text) {
  const expression = byText(scope,text);
  const point = await page.waitFor(`(() => {
    const item = ${expression};
    if (!item || item.disabled) return;
    item.scrollIntoView({block:'nearest'});
    const r = item.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
    if (item.contains(document.elementFromPoint(x,y))) return {x, y};
  })()`, {what:scope + ' ' + text});
  await page.click(point.x, point.y);
}
