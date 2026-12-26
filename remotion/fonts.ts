import {cancelRender, continueRender, delayRender} from 'remotion';
import type {FontName} from '../shared/types.ts';

// Vite and Remotion both emit these URLs as local assets. Node's text and placement
// checks can import this module without a loader for CSS or binary files.
const inter = new URL('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', import.meta.url);
const montserrat = new URL('@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2', import.meta.url);
const pixelify = new URL('@fontsource-variable/pixelify-sans/files/pixelify-sans-latin-wght-normal.woff2', import.meta.url);
const caveat = new URL('@fontsource-variable/caveat/files/caveat-latin-wght-normal.woff2', import.meta.url);

type BundledFamily = Exclude<FontName, 'System'>;
type Files = {normal: Record<number, URL>; italic?: Record<number, URL>};

// Register only the original weights, even for a variable file. CSS selects a
// different weight for inherited styles when given the entire variable range.
const files: Record<BundledFamily, Files> = {
  Inter: {normal: {400: inter, 500: inter, 600: inter, 700: inter}},
  Montserrat: {normal: {600: montserrat, 700: montserrat}},
  'Instrument Serif': {
    normal: {400: new URL('@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2', import.meta.url)},
    italic: {400: new URL('@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2', import.meta.url)},
  },
  'Courier Prime': {normal: {
    400: new URL('@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff2', import.meta.url),
    700: new URL('@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2', import.meta.url),
  }},
  'Special Elite': {normal: {400: new URL('@fontsource/special-elite/files/special-elite-latin-400-normal.woff2', import.meta.url)}},
  'Pixelify Sans': {normal: {400: pixelify, 600: pixelify}},
  Silkscreen: {normal: {400: new URL('@fontsource/silkscreen/files/silkscreen-latin-400-normal.woff2', import.meta.url)}},
  Caveat: {normal: {500: caveat, 700: caveat}},
};

export function bundledFont(family: BundledFamily): {family: string; weights: number[]; italic: boolean} {
  const {normal, italic} = files[family];
  return {family, weights: Object.keys(normal).map(Number), italic: !!italic};
}

// The Latin subset used by all eight families. Keep fallback for other scripts.
const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';

async function loadFace(face: FontFace): Promise<void> {
  document.fonts.add(face);
  try {
    await face.load();
  } catch (cause) {
    throw new Error(`Could not load bundled font ${face.family} ${face.weight} ${face.style}.`, {cause});
  }
}

async function loadFonts(): Promise<void> {
  const loading: Promise<void>[] = [];
  for (const [family, styles] of Object.entries(files)) {
    for (const style of ['normal', 'italic'] as const) {
      for (const [weight, url] of Object.entries(styles[style] ?? {})) {
        const face = new FontFace(family, `url("${url}")`, {weight, style, unicodeRange: latin});
        loading.push(loadFace(face));
      }
    }
  }
  await Promise.all(loading);
}

if (typeof document !== 'undefined') {
  const handle = delayRender('Loading bundled text fonts');
  void loadFonts().then(() => continueRender(handle), cancelRender);
}
