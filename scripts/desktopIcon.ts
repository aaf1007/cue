import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {cueMark} from '../shared/cueMark.ts';

const tile = 'M388 100H636C842 100 924 182 924 388V636C924 842 842 924 636 924H388C182 924 100 842 100 636V388C100 182 182 100 388 100Z';
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="blue" x1="20%" y1="0%" x2="70%" y2="100%">
      <stop stop-color="#149efa"/><stop offset=".5" stop-color="#1254de"/><stop offset="1" stop-color="#242184"/>
    </linearGradient>
    <radialGradient id="sky" cx=".06" cy=".03" r=".83">
      <stop stop-color="#82f3fa"/><stop offset="1" stop-color="#029aff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="lilac" cx="1" cy="1" r=".69">
      <stop stop-color="#cf91fa"/><stop offset=".55" stop-color="#9252ff" stop-opacity=".6"/>
      <stop offset="1" stop-color="#6433ff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="edge" x2="0" y2="1">
      <stop stop-color="#ffffff" stop-opacity=".65"/><stop offset=".5" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="1" stop-color="#251666" stop-opacity=".5"/>
    </linearGradient>
    <linearGradient id="light" x2="0" y2="1">
      <stop stop-color="#fff"/><stop offset=".55" stop-color="#fafcff"/><stop offset="1" stop-color="#cbe3ff"/>
    </linearGradient>
  </defs>
  <path d="${tile}" fill="#10164c" fill-opacity=".14" transform="translate(0 12)"/>
  <path d="${tile}" fill="url(#blue)"/>
  <path d="${tile}" fill="url(#sky)"/>
  <path d="${tile}" fill="url(#lilac)" stroke="url(#edge)" stroke-width="8"/>
  <path d="${cueMark}" transform="translate(238 249) scale(20)" fill="#141755" opacity=".25"/>
  <path d="${cueMark}" transform="translate(238 238) scale(20)" fill="#add1ff"/>
  <path d="${cueMark}" transform="translate(238 232) scale(20)" fill="url(#light)"/>
</svg>`;

// Rasterize in the build's private scratch folder. Only the resulting icns goes into the app.
export function buildMacIcon(work: string): string {
  const svg = path.join(work, 'Cue.svg');
  const set = path.join(work, 'Cue.iconset');
  const output = path.join(work, 'Cue.icns');
  mkdirSync(set);
  writeFileSync(svg, icon);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', String(size * scale), svg, '--out', path.join(set, name)]);
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', output, set]);
  return output;
}
