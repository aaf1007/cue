import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import {FONTS, lookFor, withFont} from '../remotion/styles.ts';
import {FONT_NAMES, STYLE_NAMES, type FontName, type StyleName} from '../shared/types.ts';

// Title, subline, time, activity, caption, starred word and end card, in order.
const parts = ['title', 'sub', 'time', 'activity', 'caption', 'highlight', 'end'] as const;
const faces: Record<StyleName, string[]> = {
  bold: ['Inter 600', 'Inter 500', 'Montserrat 700', 'Montserrat 700', 'Montserrat 700', 'Montserrat 700', 'Montserrat 700'],
  clean: ['Inter 600', 'Inter 500', 'Inter 700', 'Inter 400', 'Inter 600', 'Inter 600', 'Inter 700'],
  serif: ['Instrument Serif 400', 'Instrument Serif 400 italic', 'Instrument Serif 400 italic', 'Instrument Serif 400',
    'Instrument Serif 400 italic', 'Instrument Serif 400 italic', 'Instrument Serif 400 italic'],
  typewriter: ['Special Elite 400', 'Courier Prime 400', 'Courier Prime 700', 'Courier Prime 400',
    'Courier Prime 700', 'Pixelify Sans 600', 'Special Elite 400'],
  pixel: ['Silkscreen 400', 'Pixelify Sans 400', 'Pixelify Sans 600', 'Pixelify Sans 400',
    'Pixelify Sans 400', 'Pixelify Sans 400', 'Silkscreen 400'],
  handwritten: ['Caveat 700', 'Caveat 500', 'Caveat 700', 'Caveat 500', 'Caveat 700', 'Caveat 700', 'Caveat 700'],
};

for (const style of STYLE_NAMES) {
  test(`${style} keeps the family, weight and italic of every text part`, () => {
    const look = lookFor(style);
    const actual = parts.map(part => {
      const text = part === 'highlight' ? {...look.caption, ...look.highlight} : look[part];
      return `${text.fontFamily} ${text.fontWeight ?? 400}${text.fontStyle === 'italic' ? ' italic' : ''}`;
    });
    assert.deepEqual(actual, faces[style]);
  });
}

const weights: Record<FontName, number[]> = {
  Inter: [400, 500, 600, 700], Montserrat: [600, 700], 'Instrument Serif': [400], 'Courier Prime': [400, 700],
  'Special Elite': [400], 'Pixelify Sans': [400, 600], Silkscreen: [400], Caveat: [500, 700], System: [300, 400, 500, 600, 700, 800],
};

for (const name of FONT_NAMES) {
  test(`custom text keeps the original ${name} weights and italic support`, () => {
    const family = name === 'System' ? '-apple-system, "SF Pro Text", "Helvetica Neue", Inter, system-ui, sans-serif' : name;
    const italic = name === 'Instrument Serif' || name === 'System';
    assert.deepEqual(FONTS[name], {family, weights: weights[name], italic});
    for (const fontWeight of weights[name]) {
      assert.deepEqual(withFont({fontWeight, fontStyle: 'italic'}, name), {
        fontFamily: family, fontWeight, fontStyle: italic ? 'italic' : 'normal',
      });
    }
  });
}

test('the production preview bundles the ten local Latin files with no Google Fonts requests', async () => {
  const result = await build({
    configFile: false, envFile: false, publicDir: false, logLevel: 'silent',
    build: {
      write: false,
      rollupOptions: {input: fileURLToPath(new URL('../remotion/styles.ts', import.meta.url)), preserveEntrySignatures: 'strict'},
    },
  });
  assert.ok('output' in result);
  const assets = result.output.filter(file => file.fileName.endsWith('.woff2'));
  assert.equal(assets.length, 10);
  for (const file of result.output) {
    if (file.type === 'chunk') assert.equal(/fonts\.(gstatic|googleapis)\.com/.test(file.code), false);
  }
});
