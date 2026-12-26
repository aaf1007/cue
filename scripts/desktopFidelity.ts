import assert from 'node:assert/strict';

export type Word = {x: number; y: number; width: number; height: number};
type TextPair = {words: Word[]; active: number; preview: Uint8Array; actual: Uint8Array};

function bright(image: Uint8Array, offset: number): boolean {
  return image[offset + 1] > 145 && image[offset + 2] > 145;
}

// Each line must be present in both images. Measure overlap against ink, so a
// small dropped label can't disappear into a mostly black full-frame mean.
export function compareText({words, active, preview, actual}: TextPair): void {
  assert.equal(preview.length, 1080 * 1920 * 3);
  assert.equal(actual.length, preview.length);
  assert.equal(words.length, 2);
  assert.ok(words[active] && words[1].y - words[0].y > 80, 'expected two wrapped words');
  for (const [name, top, bottom] of [
    ['title line 1', 100, 329], ['title line 2', 329, 620], ['label', 700, 970], ['caption', 970, 1600],
  ] as const) {
    let first = 0, second = 0, common = 0;
    for (let i = 3 * 1080 * top; i < 3 * 1080 * bottom; i += 3) {
      const a = bright(preview, i), b = bright(actual, i);
      if (a) first++;
      if (b) second++;
      if (a && b) common++;
    }
    const overlap = 2 * common / (first + second);
    assert.ok(Math.min(first, second) > 500, name + ' missing ink');
    assert.ok(overlap > .83, name + ' ink overlap ' + overlap.toFixed(3));
  }
  for (const image of [preview, actual]) {
    for (const [index, box] of words.entries()) {
      let white = 0, cyan = 0;
      for (let y = Math.round(box.y); y < box.y + box.height; y++) {
        for (let x = Math.round(box.x); x < box.x + box.width; x++) {
          const i = 3 * (y * 1080 + x);
          if (!bright(image, i)) continue;
          if (image[i] < 115) cyan++;
          if (image[i] > 165) white++;
        }
      }
      const [wanted, wrong] = index === active ? [cyan, white] : [white, cyan];
      assert.ok(wanted > .04 * box.width * box.height && wrong < .08 * wanted,
        'word ' + index + ' white ' + white + ', cyan ' + cyan + ', expected active ' + active);
    }
  }
}

const red = [192, 48, 64];
const green = [32, 160, 96];
const blue = [24, 68, 212];

// All scene probes are in source coordinates, at 1/4 output resolution.
// Sample well inside the colors to avoid H.264's chroma boundaries.
export function checkScene(frame: number, image: Uint8Array): void {
  assert.equal(image.length, 270 * 480 * 3);
  function patch(name: string, x: number, y: number, rgb: number[]): void {
    const mean = [0, 0, 0];
    for (let row = y - 6; row < y + 6; row++) for (let col = x - 6; col < x + 6; col++) {
      for (let c = 0; c < 3; c++) mean[c] += image[(row * 270 + col) * 3 + c] / 144;
    }
    assert.ok(mean.every((value, c) => Math.abs(value - rgb[c]) < (name === 'dissolve' && c === 0 ? 27 : 16)),
      name + ' at frame ' + frame + ' expected ' + rgb + ', got ' + mean.map(Math.round));
    if (name !== 'dissolve') return;
    // Display P3 compositing can lift the midpoint's red channel by 24.
    // Red minus green goes from 144 to -128. A 7% mix error allows
    // the observed 5.3% drift, less than half the smallest sampled step.
    const mixError = Math.abs((mean[0] - mean[1]) - (rgb[0] - rgb[1])) / 272;
    assert.ok(mixError < .07, 'dissolve blend at frame ' + frame + ' off by ' + mixError.toFixed(3));
  }
  if (frame < 6) return patch('first shot', 135, 240, red);
  if (frame <= 10) {
    // Five transition frames exclude both endpoints. At frame 7 this
    // gives equal parts of the outgoing red and incoming green.
    const mix = Math.sin((frame - 5) * Math.PI / 12);
    return patch('dissolve', 135, 240, red.map((value, i) => value + mix * (green[i] - value)));
  }
  if (frame === 11) return patch('second shot', 135, 240, green);
  if (frame === 13 || frame === 14) {
    patch('wipe left', 16, 240, green);
    patch('wipe right', 243, 240, red);
    return patch('wipe progress', 95, 240, frame === 13 ? green : red);
  }
  if (frame === 17) return patch('wipe complete', 135, 240, red);
  if (frame >= 18 && frame < 24) {
    patch('mono grade', 135, 240, [78,78,78]);
    patch('top bars', 135, 36, [0,0,0]);
    return patch('bottom bars', 135, 440, [0,0,0]);
  }
  if (frame >= 24 && frame < 36) {
    const x = 69 + (frame - 24) * 12;
    patch('subject', x, 240, red);
    patch('subject top', x, 126, red);
    patch('background left', x - 60, 240, blue);
    patch('background right', x + 60, 240, blue);
    return patch('background above', x, 65, blue);
  }
  assert.ok(frame >= 36 && frame < 48, 'unrecognized scene at frame ' + frame);
  // The checker covers the whole picture. Check every tile in the protected
  // interior separately, plus sharp controls beside it and outside its times.
  for (let top = 132; top <= 336; top += 12) {
    for (let left = 78; left <= 186; left += 12) {
      const masked = frame >= 39 && frame < 45;
      checkContrast(left, top, masked ? 'blur' : 'sharp');
    }
    checkContrast(34, top, 'outside');
    checkContrast(220, top, 'outside');
  }
  function checkContrast(left: number, top: number, name: 'blur' | 'sharp' | 'outside'): void {
    let contrast = 0;
    for (let y = top; y < top + 12; y++) for (let x = left; x < left + 12; x++) {
      contrast += Math.abs(image[(y * 270 + x) * 3 + 1] - 127.5) / 144;
    }
    assert.ok(name === 'blur' ? contrast < 15 : contrast > 65,
      name + ' contrast ' + contrast.toFixed(2) + ' at frame ' + frame + ' tile ' + left + ',' + top);
  }
}

export function compareScene(frame: number, preview: Uint8Array, actual: Uint8Array): number {
  checkScene(frame, preview);
  checkScene(frame, actual);
  let error = 0;
  for (let i = 0; i < preview.length; i++) error += Math.abs(preview[i] - actual[i]);
  const mean = error / preview.length;
  // Differences measured on a P3 display after profile conversion peak
  // at 16.33 in the dissolve, 9.14 in mono and 7.19 elsewhere (of 255).
  const limit = frame >= 6 && frame <= 10 ? 18 : frame >= 18 && frame < 24 ? 11 : 9;
  assert.ok(mean < limit, 'frame ' + frame + ' mean channel error ' + mean.toFixed(2) + ' (limit ' + limit + ')');
  return mean;
}
