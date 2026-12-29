import assert from 'node:assert/strict';

type ScreenshotClip = {x: number; y: number; width: number; height: number; scale: number};

export function alignMotionClip(clip: ScreenshotClip, displayScale: number): ScreenshotClip {
  // Chromium paints the frame edge before scaling the screenshot. Rounding on
  // the output grid can include a column of the light panel in the caption mask.
  const snap = (value: number) => Math.round(value * displayScale) / displayScale;
  return {...clip, x: snap(clip.x), y: snap(clip.y)};
}

type WordBox = {x: number; y: number; width: number; height: number};
type Masks = Record<'yellow' | 'pink' | 'green' | 'highlight' | 'white', Set<number>>;
type Sample = {
  width: number;
  frame: number;
  words: WordBox[];
  said: number;
  reference: Uint8Array;
  preview: Uint8Array;
  mp4: Uint8Array;
};

// The test cut stays on the red portion of the numbered recording. Each pen
// and the spoken word occupy distinct color ranges after H.264 subsampling.
function masks(rgb: Uint8Array): Masks {
  const ink = {yellow: new Set<number>(), pink: new Set<number>(), green: new Set<number>(),
    highlight: new Set<number>(), white: new Set<number>()};
  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
    if (r > 180 && g > 150 && b < 125) ink.yellow.add(i / 3);
    if (r > 180 && g < 145 && b > 150) ink.pink.add(i / 3);
    if (g > 140 && g - r > 30 && g - b > 65) ink.green.add(i / 3);
    if (r < 135 && g > 165 && b > 165) ink.highlight.add(i / 3);
    if (r > 190 && g > 190 && b > 190) ink.white.add(i / 3);
  }
  return ink;
}

// Area catches a thinner pen even when its centerline is unchanged. Dice
// overlap catches a different curve with identical bounds and total area.
function match(expected: Set<number>, actual: Set<number>, width: number, where: string): void {
  if (!expected.size) {
    // Ignore isolated chroma artifacts where cyan meets yellow. Even the
    // shortest expected pen segment in the fixture covers over 200 pixels.
    assert.ok(actual.size < 36, where + ' should be absent, got ' + actual.size + ' pixels');
    return;
  }
  const area = actual.size / expected.size;
  let common = 0;
  for (const p of expected) if (actual.has(p)) common++;
  const overlap = 2 * common / (expected.size + actual.size);
  const center = (pixels: Set<number>): [number, number] => {
    let x = 0, y = 0;
    for (const p of pixels) {
      x += p % width;
      y += Math.floor(p / width);
    }
    return [x / pixels.size, y / pixels.size];
  };
  const [x, y] = center(expected);
  const [u, v] = center(actual);
  const drift = Math.hypot(x - u, y - v);
  const detail = where + ' area ' + area.toFixed(3) + ', overlap ' + overlap.toFixed(3) + ', drift ' + drift.toFixed(2);
  assert.ok(Math.abs(area - 1) < 0.12 && overlap > 0.84 && drift < 5, detail);
}

export function compareMotionPixels({width, frame, words, said, reference, preview, mp4}: Sample): void {
  const where = 'frame ' + frame + ' ';
  assert.ok(words[said], where + 'no box for spoken word ' + said);
  assert.equal(mp4.length, preview.length, where + 'MP4 crop');
  assert.equal(reference.length, preview.length, where + 'reference crop');
  const expected = masks(reference);
  const screen = masks(preview);
  const encoded = masks(mp4);
  for (const pen of ['yellow', 'pink', 'green'] as const) {
    match(expected[pen], screen[pen], width, where + 'preview ' + pen);
    match(expected[pen], encoded[pen], width, where + 'MP4 ' + pen);
    if (expected[pen].size) match(screen[pen], encoded[pen], width, where + 'preview vs MP4 ' + pen);
  }
  for (const color of ['highlight', 'white'] as const) match(screen[color], encoded[color], width, where + color);
  for (const [side, colors] of [['preview', screen], ['MP4', encoded]] as const) {
    for (const [index, box] of words.entries()) {
      const active = index === said;
      const pixels = active ? colors.highlight : colors.white;
      let inside = 0;
      for (const pixel of pixels) {
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) inside++;
      }
      assert.ok(inside > 0.06 * box.width * box.height && (!active || inside > pixels.size * 0.96),
        where + side + ' expected ' + (active ? 'highlight' : 'white') + ' on word ' + index);
    }
  }
}
