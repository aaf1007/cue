// Image helpers for the test scripts: decode with ffmpeg, find text bands, compare pixels.
import {execFileSync} from 'node:child_process';

export function readRgb(file) {
  const [width, height] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])
    .toString().trim().split(',').map(Number);
  const data = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {maxBuffer: 1 << 28});
  return {width, height, data};
}

// Groups of rows that contain drawn pixels (text lines, bubbles), each with its box.
// A pixel counts when any channel is above `thresh`; rows closer than `gap` join one band.
export function bands(img, {thresh = 40, gap = 6} = {}) {
  const {width, height, data} = img;
  const rowLeft = new Int32Array(height).fill(-1);
  const rowRight = new Int32Array(height).fill(-1);
  for (let y = 0; y < height; y++) {
    const o = y * width * 3;
    for (let x = 0; x < width; x++) {
      const i = o + x * 3;
      if (data[i] > thresh || data[i + 1] > thresh || data[i + 2] > thresh) {
        if (rowLeft[y] < 0) rowLeft[y] = x;
        rowRight[y] = x;
      }
    }
  }
  const out = [];
  let cur = null;
  let last = -1e9;
  for (let y = 0; y < height; y++) {
    if (rowLeft[y] < 0) continue;
    if (cur && y - last <= gap) {
      cur.bottom = y;
      cur.left = Math.min(cur.left, rowLeft[y]);
      cur.right = Math.max(cur.right, rowRight[y]);
    } else {
      cur = {top: y, bottom: y, left: rowLeft[y], right: rowRight[y]};
      out.push(cur);
    }
    last = y;
  }
  return out;
}

// Share of pixels whose largest channel difference is above `thresh`.
export function diffShare(a, b, thresh = 48) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 3) {
    if (Math.abs(a.data[i] - b.data[i]) > thresh || Math.abs(a.data[i + 1] - b.data[i + 1]) > thresh || Math.abs(a.data[i + 2] - b.data[i + 2]) > thresh) n++;
  }
  return n / (a.width * a.height);
}

// Compares two band lists: same count and every edge within `tol` px.
export function compareBands(a, b, tol = 1) {
  if (a.length !== b.length) return {ok: false, worst: Infinity, why: `${a.length} vs ${b.length} text bands`};
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    for (const k of ['top', 'bottom', 'left', 'right']) worst = Math.max(worst, Math.abs(a[i][k] - b[i][k]));
  }
  return {ok: worst <= tol, worst, why: worst <= tol ? '' : `a text edge moved ${worst}px`};
}

export const fmtBand = (b) => `${b.left},${b.top}–${b.right},${b.bottom}`;

// The strongest detail anywhere in a picture: over blocks of 12 by 12, how much a pixel differs from its neighbour.
export function sharpest(file) {
  const {width, height, data} = readRgb(file);
  const grey = (x, y) => data[(y * width + x) * 3 + 1];
  let most = 0;
  for (let top = 0; top + 12 < height; top += 6) {
    for (let left = 0; left + 12 < width; left += 6) {
      let steps = 0;
      for (let y = top; y < top + 12; y++) for (let x = left; x < left + 12; x++) steps += Math.abs(grey(x + 1, y) - grey(x, y));
      most = Math.max(most, steps / 144);
    }
  }
  return most;
}
