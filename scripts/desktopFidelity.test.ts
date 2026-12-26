import assert from 'node:assert/strict';
import test from 'node:test';
import {checkScene, compareScene, compareText, type Word} from './desktopFidelity.ts';

const red = [192, 48, 64];
const green = [32, 160, 96];
const blue = [24, 68, 212];
const white = [255, 255, 255];
const black = [0, 0, 0];
const cyan = [0, 255, 255];

function paint(width: number, height: number, color: (x: number, y: number) => number[]): Uint8Array {
  const image = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.set(color(x, y), 3 * (y * width + x));
  return image;
}

const flat = (rgb: number[]) => paint(270, 480, () => rgb);
const checker = (x: number, y: number) => (Math.floor(x / 5) + Math.floor(y / 5)) % 2 ? white : black;
const covered = paint(270, 480, (x, y) => x >= 68 && x < 202 && y >= 120 && y < 360 ? [127,127,127] : checker(x,y));
const bars = (y: number) => y < 58 || y >= 422;

test('checks a blend, a directional wipe, grade with bars, moving subject and timed mask', () => {
  checkScene(7, flat([112,104,80]));
  checkScene(13, paint(270,480,x => x < 149 ? green : red));
  checkScene(21, paint(270,480,(_,y) => bars(y) ? black : [78,78,78]));
  checkScene(25, paint(270,480,(x,y) => Math.hypot((x-81)/46,(y-240)/146) < 1 ? red : blue));
  checkScene(34, paint(270,480,(x,y) => Math.hypot((x-189)/46,(y-240)/146) < 1 ? red : blue));
  checkScene(38, paint(270,480,checker));
  checkScene(39, covered);
});

for (const [name, frame, image, error] of [
  ['missing dissolve', 7, flat(green), /dissolve/],
  ['reversed wipe', 13, paint(270,480,x => x < 149 ? red : green), /wipe/],
  ['missing grade', 21, paint(270,480,(_,y) => bars(y) ? black : red), /grade/],
  ['missing bars', 21, flat([78,78,78]), /bars/],
  ['missing matte', 25, flat(red), /background/],
  ['lost person', 25, flat(blue), /subject/],
  ['stuck matte', 34, paint(270,480,x => x < 117 ? red : blue), /subject/],
  ['uncovered frame', 39, paint(270,480,checker), /blur/],
  ['early mask', 38, covered, /sharp/],
  ['full-frame blur', 39, flat([127,127,127]), /outside/],
  ['black substitution', 39, flat(black), /blur/],
] as const) {
  test('rejects ' + name + ' even on identical preview and MP4', () => assert.throws(() => checkScene(frame, image), error));
}

test('an sRGB dissolve rejects the old wide-gamut shift and a one-frame timing error', () => {
  const display = flat([118,110,85]);
  const encoded = flat([108,103,78]);
  assert.equal(compareScene(7, display, encoded), 8);
  assert.throws(() => compareScene(7, flat([134,114,90]), encoded), /dissolve|mean channel error/);
  assert.throws(() => checkScene(8, display), /dissolve/);
  assert.throws(() => checkScene(6, encoded), /dissolve/);
  assert.throws(() => checkScene(7, flat([125,91,80])), /blend/);
});

test('rejects damage elsewhere in a frame that passes every patch', () => {
  const cut = paint(270, 480, (x) => x < 115 ? black : red);
  checkScene(5, cut);
  assert.throws(() => compareScene(5, flat(red), cut), /mean channel error/);
});

test('rejects one uncovered tile within a masked frame', () => {
  const leaked = covered.slice();
  for (let y = 192; y < 204; y++) for (let x = 102; x < 114; x++) {
    leaked.set(checker(x, y), 3 * (y * 270 + x));
  }
  assert.throws(() => checkScene(44, leaked), /blur contrast.*tile 102,192/);
});

const words: Word[] = [0,1].map(i => ({x:420, y:1100 + i * 120, width:240, height:110}));
function text({active = 1, shift = 0, title = true, label = true, caption = true} = {}): Uint8Array {
  return paint(1080,1920,(x,y) => {
    if (title && x > 380 && x < 690 && (y >= 200 && y < 310 || y >= 360 && y < 447)) return white;
    if (label && x > 430 && x < 650 && y >= 805 && y < 853) return white;
    if (!caption || x < 430 + shift || x >= 650 + shift) return black;
    const i = words.findIndex(word => y > word.y + 18 && y < word.y + 80);
    return i === -1 ? black : i === active ? cyan : white;
  });
}
const preview = text();
test('allows codec variation on text', () => compareText({words, active:1, preview, actual: preview.map(v => v * .93)}));
for (const [name, wrong, error] of [
  ['missing title', text({title:false}), /title/], ['missing label', text({label:false}), /label/],
  ['missing caption', text({caption:false}), /caption/], ['wrong highlight', text({active:0}), /word/],
] as const) {
  test('rejects shared ' + name, () => assert.throws(() => compareText({words, active:1, preview:wrong, actual:wrong}), error));
}
test('rejects an unhighlighted word even when both images agree', () => {
  const wrong = text({active: -1});
  assert.throws(() => compareText({words, active: 1, preview: wrong, actual: wrong}), /word 1/);
});

test('rejects missing wrap in preview geometry', () => {
  assert.throws(() => compareText({words:[words[0],words[0]], active:1, preview, actual:preview}), /wrap/);
});
test('rejects displaced glyphs despite equal ink area', () => {
  assert.throws(() => compareText({words, active:1, preview, actual:text({shift:38})}), /overlap/);
});
