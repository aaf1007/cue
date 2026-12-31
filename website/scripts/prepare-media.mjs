import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {path as bundled} from '@seankit/ffmpeg';
import {cameraPaths} from '../src/pixelCamera.ts';
import {printClouds} from './website-clouds.mjs';

export async function prepareMedia() {
  const root = path.resolve(import.meta.dirname, '..');
  const cache = path.join(root, '.cache');
  const output = path.join(cache, 'public');
  const media = path.join(output, 'media');
  const ffmpeg = bundled ?? 'ffmpeg';
  mkdirSync(media, {recursive: true});

  // These are the same public examples as the README. Keep production files out of Git
  // and catch a replaced recording before taking crops at the wrong coordinates.
  const files = {
    'Cue-Desktop.mp4': '4210d07304e3f294b3b909f9304bbac851878682e7a27e73ccd144091de0aa7c',
    'Cue-edit.mp4': '7102c61801fc7987ef5396d7de44bd55593030e77f7e18e20e12de9ada363842',
    'agent-dark.png': 'd9b493007e9ccbe2578432b14e70d1081f254a5c9836df58074dfed4672cfc11',
    'agent-light.png': '84c08cf0069fbbf2d11ddfa2bacdc27b57be937f1a5894ede91e4bae2ab74f0d',
  };
  await Promise.all(Object.entries(files).map(async ([name, digest]) => {
    const file = path.join(cache, name);
    const matches = bytes => createHash('sha256').update(bytes).digest('hex') === digest;
    if (existsSync(file) && matches(readFileSync(file))) return;
    const url = 'https://github.com/aaf1007/cue/releases/download/pr-assets/' + name;
    const response = await fetch(url, {signal: AbortSignal.timeout(60000)});
    if (!response.ok) throw new Error('Cannot download ' + name + ' (HTTP ' + response.status + ')');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!matches(bytes)) throw new Error('Unexpected contents for ' + name + '. Check the release before rebuilding.');
    writeFileSync(file, bytes);
  }));

  for (const name of ['Cue-Desktop.mp4', 'Cue-edit.mp4']) {
    copyFileSync(path.join(cache, name), path.join(media, name));
  }

  function still(name, input, {at, filter} = {}) {
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y', ...(at == null ? [] : ['-ss', String(at)]),
      '-i', path.join(cache, input), '-frames:v', '1', ...(filter ? ['-vf', filter] : []),
      '-c:v', 'libwebp', '-quality', '94', path.join(media, name + '.webp')]);
  }

  still('storyboard', 'agent-dark.png');
  still('timeline', 'Cue-edit.mp4', {at: 5.8});
  const portrait = 'crop=344:608:492:122:exact=1';
  for (const [name, at] of [['arrival', 0.4], ['paddle', 1.5]]) {
    still(name, 'Cue-edit.mp4', {at, filter: portrait});
    still(name + '-storyboard', 'Cue-edit.mp4', {at});
  }
  still('swell', 'agent-light.png', {filter: portrait});
  still('film', 'Cue-Desktop.mp4', {at: 0.6});
  still('sunset', 'Cue-Desktop.mp4', {at: 3.25, filter: 'scale=384:216'});
  const {pixels, width, height} = printClouds();
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-s', width + 'x' + height, '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '1',
    path.join(media, 'clouds.webp')], {input: pixels});

  for (const font of ['inter', 'caveat']) {
    const folder = path.join(root, 'node_modules/@fontsource-variable', font);
    copyFileSync(path.join(folder, 'files', font + '-latin-wght-normal.woff2'), path.join(media, font + '.woff2'));
    copyFileSync(path.join(folder, 'LICENSE'), path.join(media, font + '-license.txt'));
  }
  copyFileSync(path.join(root, 'node_modules/@phosphor-icons/react/LICENSE'), path.join(media, 'phosphor-license.txt'));

  // The two eyes each occupy a whole pixel at the smallest tab size.
  writeFileSync(path.join(output, 'cue.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stop-color="#3fc4ff"/><stop offset=".6" stop-color="#c5f2ff"/><stop offset="1" stop-color="#fffbd8"/>
      </linearGradient>
      <clipPath id="tile"><rect width="32" height="32" rx="7"/></clipPath>
    </defs>
    <g clip-path="url(#tile)">
      <rect width="32" height="32" fill="url(#sky)"/>
      <path fill="white" d="M0 12h3v-2h3v2h3v3H0zM22 10h3V8h3v2h4v4H22z"/>
      <path fill="#c1f445" d="M0 28h4v-2h6v-2h12v2h6v2h4v4H0z"/>
      <g transform="translate(3 6)" shape-rendering="crispEdges">
        <path fill="#11339c" d="${cameraPaths.shadow}"/>
        <path fill="#236aff" d="${cameraPaths.body}"/>
        <path fill="#163bc0" d="${cameraPaths.base}"/>
        <path fill="#a7eeff" d="${cameraPaths.glass}"/>
        <path fill="white" d="${cameraPaths.eyes}"/>
      </g>
    </g>
  </svg>`);
}
