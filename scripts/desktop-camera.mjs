// A synthetic camera recording. Its 4K landscape stream must rotate to portrait.
// Each marker stores the frame number before we drop two pictures per second.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {desktopSample} from './desktop-test.mjs';

const run = (tool, args) => execFileSync(path.resolve('node_modules/@seankit', tool + '-darwin-arm64/bin', tool),
  ['-v', 'error', ...args], {timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 ** 2});
const samples = Array.from({length: 17 * 30}, (_, i) => i);
const encoded = samples.filter(n => n % 15 !== 7);
// Keep [0,4), [5,13) and [14,17). During a gap, hold the previous picture.
const cut = samples.filter(n => n < 120 || (n >= 150 && n < 390) || n >= 420);
const pictures = cut.map(n => n % 15 === 7 ? n - 1 : n);

function videoInfo(file) {
  const result = JSON.parse(run('ffprobe', ['-select_streams', 'v:0', '-show_entries',
    'packet=pts_time:stream=codec_name,width,height:stream_side_data=rotation', '-of', 'json', file]));
  // Packet order can differ from presentation order with B-frames.
  const times = result.packets.map(packet => Number(packet.pts_time)).sort((a, b) => a - b);
  assert.equal(times.length, encoded.length);
  for (const [i, n] of encoded.entries()) {
    assert.ok(Math.abs(times[i] - n / 30) < 0.0001, 'Unexpected timestamp for source frame ' + n + ' in ' + path.basename(file));
  }
  return result.streams[0];
}

export function cameraSample(root) {
  const input = desktopSample(root);
  const rotated = path.join(root, 'Landscape.mov');
  const source = path.join(root, 'Camera.mov');
  const filters = ['drawbox=x=48:y=48:w=264:h=24:color=black:t=fill', 'drawbox=x=48:y=48:w=24:h=24:color=white:t=fill'];
  for (let bit = 0; bit < 9; bit++) {
    filters.push('drawbox=x=' + (72 + bit * 24) + ":y=48:w=24:h=24:color=white:t=fill:enable='mod(floor(n/" + 2**bit + "),2)'");
  }
  filters.push("select='not(eq(mod(n,15),7))'", 'scale=2160:3840:flags=bilinear', 'transpose=clock');
  run('ffmpeg', ['-nostdin', '-filter_threads', '2', '-i', input, '-vf', filters.join(','),
    '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'pools=2:frame-threads=1:log-level=error',
    '-tag:v', 'hvc1', '-crf', '20', '-g', '30', '-fps_mode', 'passthrough', '-enc_time_base', 'demux', '-c:a', 'copy', rotated]);
  // Phone recordings can mark a spatial track as preferred. Only the first track has
  // the timing tones checked by verifyCut, so automatic stream selection fails the test.
  run('ffmpeg', ['-nostdin', '-display_rotation:v:0', '90', '-i', rotated,
    '-f', 'lavfi', '-i', 'anullsrc=cl=5.1:r=48000:d=17', '-map', '0:v:0', '-map', '0:a:0', '-map', '1:a:0',
    '-c', 'copy', '-c:a:1', 'aac', '-disposition:a:0', '0', '-disposition:a:1', 'default', source]);
  const info = videoInfo(source);
  assert.deepEqual([info.codec_name, info.width, info.height], ['hevc', 3840, 2160]);
  assert.ok(info.side_data_list?.some(entry => entry.rotation === 90));
  console.log('ok    Created 4K HEVC MOV with a rotation tag and 476 irregularly spaced pictures');
  return source;
}

function readMarker(cells) {
  if (cells.length !== 11 || cells[0] < 190 || cells[10] > 60) return null;
  return cells.subarray(1, 10).reduce((sum, value, bit) => sum + (value > 128 ? 2**bit : 0), 0);
}

function checkMarkers(file, expected) {
  const bytes = run('ffmpeg', ['-nostdin', '-threads', '2', '-i', file, '-an', '-vf',
    'scale=360:640:flags=neighbor,crop=264:24:48:48,scale=11:1:flags=neighbor,format=gray',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
  assert.equal(bytes.length, expected.length * 11);
  for (const [i, n] of expected.entries()) {
    const frame = readMarker(bytes.subarray(i * 11, i * 11 + 11));
    assert.notEqual(frame, null, 'Missing upright marker on frame ' + i);
    assert.equal(frame, n, 'Picture at output frame ' + i + ' should be source ' + n + ', got ' + frame);
  }
}

export async function checkCameraProxy({page, root, projectId, src}) {
  const media = await page.waitFor(`fetch('/api/desktop/projects/${projectId}/media').then(r => r.json())
    .then(rows => rows.find(m => m.proxy && m.thumb))`, {interval: 500, timeout: 180000, what: 'rotated camera proxy'});
  assert.deepEqual([media.src, media.width, media.height, media.rotation], [src, 2160, 3840, 90]);
  assert.equal(media.proxy, 'proxies/Camera.mp4');
  const proxy = path.join(root, 'videos', projectId, media.proxy);
  const info = videoInfo(proxy);
  assert.deepEqual([info.codec_name, info.width, info.height], ['h264', 720, 1280]);
  checkMarkers(proxy, encoded);
  console.log('ok    The portrait proxy kept every source timestamp and marker');
}

// Read the visible marker strip after seeking, including each side of a cut
// and each side of a missing camera picture. Do not infer it from the clock.
export async function checkCameraPreview(page, root) {
  const screenshot = path.join(root, 'camera-preview.png');
  for (const frame of [6, 7, 8, 119, 120, 126, 127, 128, 359, 360, 366, 367, 368, 449]) {
    await page.evaluate(`__studio.player.seekTo(${frame})`);
    const rect = await page.waitFor(`(async () => {
      if (__studio.frame !== ${frame}) return;
      const video = [...document.querySelectorAll('.player-wrap video')].find(v =>
        v.readyState >= 2 && !v.seeking && v.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})
        && new URL(v.currentSrc).pathname.endsWith('/proxies/Camera.mp4')
        && Math.abs(v.currentTime - ${cut[frame] / 30}) < .035);
      if (!video) return;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const {x,y,width,height} = video.getBoundingClientRect();
      return {x:x+width*48/360, y:y+height*48/640, width:width*264/360, height:height*24/640};
    })()`, {what: 'visible camera proxy at frame ' + frame});
    await writeFile(screenshot, await page.screenshot(rect));
    const cells = run('ffmpeg', ['-nostdin', '-i', screenshot, '-vf', 'scale=11:1:flags=neighbor,format=gray',
      '-f', 'rawvideo', '-']);
    assert.equal(readMarker(cells), pictures[frame], 'Wrong camera picture in the preview at frame ' + frame);
  }
  console.log('ok    Reopened preview matched the camera on cuts and irregular timestamps');
}

export function checkCameraOutput(file) {
  checkMarkers(file, pictures);
  console.log('ok    All 450 exported pictures were upright and matched the expected source times');
}
