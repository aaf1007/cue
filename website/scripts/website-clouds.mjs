// The film prints its sky with staggered rows of dots. Move the cloud banks
// to the edges to leave space for a headline at different screen widths.
const banks = [
  [-15, 153, 112, 88], [48, 191, 85, 77], [128, 155, 78, 62], [194, 188, 84, 29],
  [1204, 176, 76, 54], [1282, 169, 120, 74], [1386, 143, 104, 71],
  [-59, 514, 224, 163], [111, 563, 142, 124], [207, 513, 100, 56], [269, 571, 182, 73],
  [398, 615, 220, 69], [960, 649, 163, 96], [1100, 572, 140, 122],
  [1209, 512, 114, 105], [1321, 455, 145, 132], [1450, 560, 183, 155],
  [183, 764, 392, 193], [1246, 780, 435, 199],
];

function grain(x, y) {
  const value = Math.sin(12.9898 * x + 78.233 * y) * 43758.5453;
  return value - Math.floor(value);
}

function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  const u = x - i, v = y - j;
  const a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  const row = offset => grain(i, j + offset) * (1 - a) + grain(i + 1, j + offset) * a;
  return row(0) * (1 - b) + row(1) * b;
}

function dotRadius(x, y) {
  let density = 0;
  for (const [cx, cy, rx, ry] of banks) {
    density = Math.max(density, 1 - ((x - cx) / rx) ** 2 - ((y - cy) / ry) ** 2);
  }
  if (density === 0) return 0;
  const texture = noise(x / 60, y / 63) * .48 + noise(x / 28, y / 25) * .31
    + noise(x / 12, y / 14) * .14 + noise(x / 6, y / 5) * .07;
  return Math.min(1, (density * .8 + texture * 2 - 1.04) * 1.46) * 5.5;
}

export function printClouds() {
  const width = 2800, height = 1600;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 7) {
    for (let x = y % 2 * 3.5; x < width; x += 7) {
      const radius = dotRadius(x / 2, y / 2);
      if (radius < .4) continue;
      for (let py = Math.max(0, y - 6); py <= Math.min(y + 6, height - 1); py++) {
        for (let px = Math.max(0, Math.floor(x) - 6); px <= Math.min(x + 6, width - 1); px++) {
          const alpha = Math.min(1, radius + .5 - Math.hypot(px - x, py - y));
          const offset = (py * width + px) * 4;
          if (alpha * 255 <= pixels[offset + 3]) continue;
          pixels.writeUInt32BE(0xffffff00 + Math.round(alpha * 255), offset);
        }
      }
    }
  }
  return {pixels, width, height};
}
