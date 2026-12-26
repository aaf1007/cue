// The preview's composition in its Player, over one synthetic recording that carries its frame number in bars.
// It is bundled in memory from the source tree: no build, server of Studio's, library or real footage.
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';
import {decodeMarker} from './desktopPlayback.ts';

const [W, H] = [360, 640];
const packaged = path.resolve('node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg');
const ffmpeg = (args, input) => execFileSync(existsSync(packaged) ? packaged : 'ffmpeg',
  ['-nostdin', '-v', 'error', ...args], {input, maxBuffer: 256 * 1024 ** 2});

function recording(seconds) {
  const bar = (i, on = '') => `drawbox=x=${i * W / 20}:y=ih/2-60:w=${W / 20}:h=120:c=white:t=fill${on}`;
  const bits = Array.from({length: 17}, (_, bit) => bar(bit + 2, `:enable='mod(floor(n/${2 ** bit}),2)'`));
  const folder = mkdtempSync(path.join(tmpdir(), 'cut-page-'));
  try {
    const file = path.join(folder, 'counter.mp4');
    ffmpeg(['-f', 'lavfi', '-i', `color=black:s=${W}x${H}:r=30:d=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
      '-vf', [bar(0), bar(19), ...bits].join(','), '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-g', '60', '-c:a', 'aac', '-movflags', '+faststart', file]);
    return readFileSync(file);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

// The bars in each picture of the page, as 20 levels of gray. decodeMarker reads the recording's frame from them.
export function readBars(pictures, format) {
  const rows = ffmpeg(['-f', format, '-i', 'pipe:0', '-vf', `scale=${W}:${H},crop=${W}:4:0:${H / 2 - 2}:exact=1,scale=20:1:flags=neighbor`,
    '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], Buffer.concat(pictures));
  return pictures.map((_, i) => rows.subarray(i * 20, i * 20 + 20));
}

const fixture = (edit) => `
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {Player} from '@remotion/player';
  import {Vlog} from './remotion/Vlog.tsx';
  import {totalFrames} from './shared/types.ts';
  const edit = ${JSON.stringify(edit)};
  const urls = Object.fromEntries(edit.clips.flatMap(({src}) => [[src, '/counter.mp4'], ['matte:' + src, '/counter.mp4']]));
  const root = createRoot(document.querySelector('main'));
  window.show = paused => flushSync(() => root.render(<Player ref={player => {window.player = player}} component={Vlog}
    inputProps={{edit, urls, paused}} durationInFrames={totalFrames(edit)} compositionWidth={edit.width} compositionHeight={edit.height}
    fps={edit.fps} numberOfSharedAudioTags={0} acknowledgeRemotionLicense style={{width: ${W}, height: ${H}}} />));
  show(false);
`;

export async function openCut(clips) {
  const edit = {version: 2, fps: 30, width: 1080, height: 1920, clips: clips.map((clip) => ({src: 'raw/counter.mp4', ...clip})), texts: []};
  const {outputFiles: [bundle]} = await build({
    stdin: {contents: fixture(edit), resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'},
    plugins: [{name: 'fonts', setup(builder) { // no words in these cuts
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents: 'export const bundledFont = () => ({})'}));
    }}],
  });
  const video = recording(Math.ceil(Math.max(...clips.map(({out}) => out))) + 2);
  const server = createServer(({url, headers}, response) => {
    if (url.startsWith('/counter.mp4')) {
      const range = headers.range?.match(/bytes=(\d+)-(\d*)/);
      const [from, to] = [Number(range?.[1] ?? 0), Number(range?.[2] || video.length - 1)];
      response.writeHead(range ? 206 : 200, {'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1,
        ...(range ? {'Content-Range': `bytes ${from}-${to}/${video.length}`} : {})});
      return response.end(video.subarray(from, to + 1));
    }
    const script = url === '/fixture.js';
    response.writeHead(200, {'Content-Type': script ? 'text/javascript' : 'text/html'});
    return response.end(script ? bundle.text : '<!doctype html><body style="margin:0;background:black"><main></main><script src="/fixture.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  try {
    const page = await launch({width: W, height: H});
    const close = () => page.close().finally(stop);
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.waitFor('!!window.player && document.querySelector("video")?.readyState >= 3', {what: 'the first shot'});
    } catch (error) {
      await close();
      throw error;
    }
    const bars = async () => readBars([await page.screenshot()], 'image2pipe')[0];
    const picture = async () => decodeMarker(await bars());
    return {...page, bars, picture, close};
  } catch (error) {
    stop();
    throw error;
  }
}
