import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {cameraPaths} from '../shared/pixelCamera.ts';

const tile = 'M388 100H636C842 100 924 182 924 388V636C924 842 842 924 636 924H388C182 924 100 842 100 636V388C100 182 182 100 388 100Z';

function artwork(pixels: number): string {
  // Align both eyes to whole pixels even in Finder's smallest list view.
  const camera = pixels === 16 ? 'translate(3 6)' : pixels === 32 ? 'translate(3 5)' : 'translate(4.625 5.75) scale(.875)';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#3fc4ff"/><stop offset=".58" stop-color="#b9f0ff"/><stop offset="1" stop-color="#fffbd8"/>
    </linearGradient>
    <linearGradient id="blue" x2="0" y2="1">
      <stop stop-color="#379bff"/><stop offset=".53" stop-color="#236aff"/><stop offset="1" stop-color="#1445e0"/>
    </linearGradient>
    <linearGradient id="rim" x2="0" y2="1">
      <stop stop-color="white"/><stop offset=".48" stop-color="#f4ffff"/><stop offset="1" stop-color="#b4d9ff"/>
    </linearGradient>
    <clipPath id="tile"><path d="${tile}"/></clipPath>
  </defs>
  <path d="${tile}" fill="#224da2" opacity=".16" transform="translate(0 12)"/>
  <path d="${tile}" fill="url(#sky)"/>
  <g clip-path="url(#tile)">
    <g transform="scale(32)">
      <path fill="white" opacity=".78" d="M2 15h2v-1h1v-1h3v1h2v1h3v2H2zM20 13h2v-1h2v-1h3v1h1v1h2v2H20z"/>
      <path fill="#fff" d="M5 8h1V7h1v1h1v1H7v1H6V9H5zM23 8h1v-1h1v1h1v1h-1v1h-1V9h-1z"/>
      <path fill="#c1f445" d="M2 25h3v-1h5v-1h11v1h5v1h4v5H2z"/>
      <path fill="#6eb63d" opacity=".65" d="M10 25h10v.5h1v.5h-1v.5H10V26H9v-.5h1z"/>
      <path fill="#f7ffd1" d="M6 25h1v1H6zM7 26h1v1H7zM23 26h1v1h-1z"/>
      <g transform="${camera}">
        <path d="${cameraPaths.shadow}" fill="#11339c"/>
        <path fill="#2458d8" d="M20 10h2V9h1v6h-2v-1h-1z"/>
        <path d="${cameraPaths.body}" fill="url(#blue)"/>
        <path fill="#53a8ff" d="M6 2h4v1H6zM14 1h4v1h-4z"/>
        <path fill="#225ae5" d="M6 7h4v1H6zM14 7h4v1h-4z"/>
        <path d="${cameraPaths.base}" fill="#163bc0"/>
        <path d="${cameraPaths.glass}" fill="#a7eeff"/>
        <path fill="#3e88ff" d="M3 11h1v5H3zM16 10h1v6h-1z"/>
        <path d="${cameraPaths.eyes}" fill="#fff"/>
      </g>
    </g>
  </g>
  <path d="${tile}" fill="none" stroke="url(#rim)" stroke-width="8"/>
</svg>`;
}

// Rasterize in the build's private scratch folder. Only the resulting icns goes into the app.
export function buildMacIcon(work: string): string {
  const svg = path.join(work, 'Cue.svg');
  const set = path.join(work, 'Cue.iconset');
  const output = path.join(work, 'Cue.icns');
  mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      writeFileSync(svg, artwork(size * scale));
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', String(size * scale), svg, '--out', path.join(set, name)]);
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', output, set]);
  return output;
}
