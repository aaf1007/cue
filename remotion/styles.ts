// Text looks for the Vlog composition. One preset per EditDoc.style.
// Sizes are for the 1080x1920 frame. Text stays inside Instagram's safe area
// (clear of the top ~10%, the bottom ~25% and the right ~15%).
import type React from 'react';
import {loadFont as caveat} from '@remotion/google-fonts/Caveat';
import {loadFont as courier} from '@remotion/google-fonts/CourierPrime';
import {loadFont as inter} from '@remotion/google-fonts/Inter';
import {loadFont as instrument} from '@remotion/google-fonts/InstrumentSerif';
import {loadFont as montserrat} from '@remotion/google-fonts/Montserrat';
import {loadFont as pixelify} from '@remotion/google-fonts/PixelifySans';
import {loadFont as silkscreen} from '@remotion/google-fonts/Silkscreen';
import {loadFont as specialElite} from '@remotion/google-fonts/SpecialElite';
import {PICTURE, cardOf} from '../shared/cards.ts';
import type {CardName, FontName, StyleName, TextAlign, TextKind} from '../shared/types.ts';

const opts = {subsets: ['latin' as const]};
const INTER = inter('normal', {...opts, weights: ['400', '500', '600', '700']}).fontFamily;
const SERIF = instrument('normal', {...opts, weights: ['400']}).fontFamily;
instrument('italic', {...opts, weights: ['400']});
const COURIER = courier('normal', {...opts, weights: ['400', '700']}).fontFamily;
const TYPE = specialElite('normal', {...opts, weights: ['400']}).fontFamily;
const PIXEL = pixelify('normal', {...opts, weights: ['400', '600']}).fontFamily;
const SILK = silkscreen('normal', {...opts, weights: ['400']}).fontFamily;
const HAND = caveat('normal', {...opts, weights: ['500', '700']}).fontFamily;
const MONT = montserrat('normal', {...opts, weights: ['600', '700']}).fontFamily;

export type Look = {
  title: React.CSSProperties; // the big format title ("day in / my life")
  titleBox: React.CSSProperties; // where the title block sits
  sub: React.CSSProperties; // the typed subline under the title
  time: React.CSSProperties; // label line 1 ("9:30 am")
  activity: React.CSSProperties; // label line 2 ("setting up desk")
  labelTop: string; // y of the label block
  caption: React.CSSProperties; // subtitles / inner monologue
  captionTop: string;
  highlight: React.CSSProperties; // *starred* words in captions
  end: React.CSSProperties; // end card
  endTop?: string; // y of the end card, default 27% (above face height)
  titleFade?: number; // frames a title takes to fade in; unset = visible on its first frame (the cover frame)
  labelFade?: number; // frames a label takes to fade up when it changes; unset = hard cut
};

export const shadow = '0 2px 14px rgba(0,0,0,0.55), 0 0 3px rgba(0,0,0,0.7)';
const base = {color: 'white', textShadow: shadow};
// Lighter shadow for the plain-white look of the creator's own reels.
const soft = {color: 'white', textShadow: '0 0 10px rgba(0,0,0,0.28), 0 1px 3px rgba(0,0,0,0.35)'};

export const LOOKS: Record<StyleName, Look> = {
  // The creator's own reels (DfY35, DfvXa): big Inter "day in / the life", typed subline,
  // Montserrat Bold labels ("9:30 AM / drive to work") at mid-frame, plain white.
  bold: {
    titleBox: {top: '38.1%', left: 192},
    title: {...soft, fontFamily: INTER, fontWeight: 600, fontSize: 186, lineHeight: 0.93, letterSpacing: -6},
    sub: {...soft, fontFamily: INTER, fontWeight: 500, fontSize: 46, marginTop: 30, letterSpacing: -0.3},
    time: {...soft, fontFamily: MONT, fontWeight: 700, fontSize: 39, lineHeight: 1.18},
    activity: {...soft, fontFamily: MONT, fontWeight: 700, fontSize: 39, lineHeight: 1.18},
    labelTop: '47.5%',
    caption: {...soft, fontFamily: MONT, fontWeight: 700, fontSize: 39, lineHeight: 1.2},
    captionTop: '62%',
    highlight: {color: '#FFE14D'},
    end: {...soft, fontFamily: MONT, fontWeight: 700, fontSize: 39},
    endTop: '48%',
    titleFade: 7,
    labelFade: 5,
  },
  // Sarah Li's music clock: Helvetica-like, bold time over regular activity.
  clean: {
    titleBox: {top: '38%', left: 96},
    title: {...base, fontFamily: INTER, fontWeight: 600, fontSize: 132, lineHeight: 0.95, letterSpacing: -3},
    sub: {...base, fontFamily: INTER, fontWeight: 500, fontSize: 40, marginTop: 24},
    time: {...base, fontFamily: INTER, fontWeight: 700, fontSize: 42},
    activity: {...base, fontFamily: INTER, fontWeight: 400, fontSize: 40, marginTop: 2},
    labelTop: '47%',
    caption: {...base, fontFamily: INTER, fontWeight: 600, fontSize: 44, lineHeight: 1.2},
    captionTop: '63%',
    highlight: {color: '#FFE14D'},
    end: {...base, fontFamily: INTER, fontWeight: 700, fontSize: 58},
  },
  // Sarah's serif intro: soft editorial look, italic time stamps.
  serif: {
    titleBox: {top: '34%', left: 150},
    title: {...base, fontFamily: SERIF, fontWeight: 400, fontSize: 168, lineHeight: 0.88, letterSpacing: -2},
    sub: {...base, fontFamily: SERIF, fontStyle: 'italic', fontSize: 50, marginTop: 26},
    time: {...base, fontFamily: SERIF, fontStyle: 'italic', fontSize: 56},
    activity: {...base, fontFamily: SERIF, fontSize: 54, marginTop: -4},
    labelTop: '46%',
    caption: {...base, fontFamily: SERIF, fontStyle: 'italic', fontSize: 62, lineHeight: 1.1},
    captionTop: '62%',
    highlight: {color: '#FFD9E2'},
    end: {...base, fontFamily: SERIF, fontStyle: 'italic', fontSize: 78},
  },
  // Selina's "come to work with me": cream typewriter, yellow pixel key phrases.
  typewriter: {
    titleBox: {top: '20%', left: 96},
    title: {...base, color: '#F6EDDC', fontFamily: TYPE, fontSize: 104, lineHeight: 1.02},
    sub: {...base, color: '#F6EDDC', fontFamily: COURIER, fontSize: 40, marginTop: 20},
    time: {...base, color: '#F6EDDC', fontFamily: COURIER, fontWeight: 700, fontSize: 44},
    activity: {...base, color: '#F6EDDC', fontFamily: COURIER, fontSize: 40, marginTop: 2},
    labelTop: '47%',
    caption: {...base, fontFamily: COURIER, fontWeight: 700, fontSize: 44, lineHeight: 1.2},
    captionTop: '58%',
    highlight: {color: '#FFE14D', fontFamily: PIXEL, fontWeight: 600, fontSize: '1.3em'},
    end: {...base, color: '#F6EDDC', fontFamily: TYPE, fontSize: 64},
  },
  // Retro pixel: Silkscreen title, pixel labels.
  pixel: {
    titleBox: {top: '36%', left: 90},
    title: {...base, fontFamily: SILK, fontSize: 112, lineHeight: 1.0},
    sub: {...base, fontFamily: PIXEL, fontSize: 56, lineHeight: 1.1, marginTop: 26, maxWidth: 820},
    time: {...base, color: '#FFE14D', fontFamily: PIXEL, fontWeight: 600, fontSize: 52},
    activity: {...base, fontFamily: PIXEL, fontSize: 48},
    labelTop: '46%',
    caption: {...base, fontFamily: PIXEL, fontSize: 50, lineHeight: 1.15},
    captionTop: '62%',
    highlight: {color: '#FFE14D'},
    end: {...base, fontFamily: SILK, fontSize: 60},
  },
  // Handwritten journal: Caveat everywhere.
  handwritten: {
    titleBox: {top: '36%', left: 110},
    title: {...base, fontFamily: HAND, fontWeight: 700, fontSize: 170, lineHeight: 0.85},
    sub: {...base, fontFamily: HAND, fontWeight: 500, fontSize: 62, marginTop: 18},
    time: {...base, fontFamily: HAND, fontWeight: 700, fontSize: 70},
    activity: {...base, fontFamily: HAND, fontWeight: 500, fontSize: 64, marginTop: -8},
    labelTop: '45%',
    caption: {...base, fontFamily: HAND, fontWeight: 700, fontSize: 72, lineHeight: 1.0},
    captionTop: '61%',
    highlight: {color: '#FFE14D'},
    end: {...base, fontFamily: HAND, fontWeight: 700, fontSize: 90},
  },
};

// Object.hasOwn: a name like "constructor" or "toString" isn't a look (or a font, below).
export const lookFor = (s?: StyleName): Look => (s && Object.hasOwn(LOOKS, s) ? LOOKS[s] : LOOKS.clean);

export const SAFE_W = 760; // text block width, clear of the right-side buttons
// A popup's title bar and button when it has none of its own (in shared/, which names texts by them).
export {POPUP_WORDS} from '../shared/types.ts';
export const SYSTEM_FONT = '-apple-system, "SF Pro Text", "Helvetica Neue", Inter, system-ui, sans-serif';
export const BUBBLE_W = 640; // a bubble's widest box
export const BUBBLE_TOP = '24%';
export const END_TOP = '27%'; // above face height: most clips end on a selfie (a look may set its own)
export const endTop = (look: Look) => look.endTop ?? END_TOP;
// The popup dialog (remotion/text.tsx, PopupLook): its window and where its top edge sits.
export const POPUP_W = 610;
export const POPUP_Y = 0.56;

// Every family a text may switch to, with the weights and styles loaded above, so nothing gets
// synthesized (a faux bold or italic) and no new font is downloaded.
export const FONTS: Record<FontName, {family: string; weights: number[]; italic: boolean}> = {
  Inter: {family: INTER, weights: [400, 500, 600, 700], italic: false},
  Montserrat: {family: MONT, weights: [600, 700], italic: false},
  'Instrument Serif': {family: SERIF, weights: [400], italic: true},
  'Courier Prime': {family: COURIER, weights: [400, 700], italic: false},
  'Special Elite': {family: TYPE, weights: [400], italic: false},
  'Pixelify Sans': {family: PIXEL, weights: [400, 600], italic: false},
  Silkscreen: {family: SILK, weights: [400], italic: false},
  Caveat: {family: HAND, weights: [500, 700], italic: false},
  System: {family: SYSTEM_FONT, weights: [300, 400, 500, 600, 700, 800], italic: true},
};

// A part's style in another family: same weight if loaded, else the nearest one; italic only if loaded.
// A weight or style the part doesn't set stays unset, so it inherits (a *starred* word keeps its
// line's weight and italic, already matched to the family).
export function withFont(style: React.CSSProperties, font: FontName | undefined): React.CSSProperties {
  const f = font && Object.hasOwn(FONTS, font) ? FONTS[font] : undefined;
  if (!f) return style;
  const out: React.CSSProperties = {...style, fontFamily: f.family};
  if (style.fontWeight != null) {
    const want = Number(style.fontWeight) || 400;
    out.fontWeight = f.weights.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
  }
  if (style.fontStyle != null) out.fontStyle = style.fontStyle === 'italic' && f.italic ? 'italic' : 'normal';
  return out;
}

// A part's style at `k` times the size: px font sizes, letter spacing and margins. Relative values
// (em sizes, unitless line heights) already follow.
const SCALED = ['fontSize', 'letterSpacing', 'marginTop', 'marginBottom'] as const;
export function scaled(style: React.CSSProperties, k: number | undefined): React.CSSProperties {
  if (!k || k === 1) return style;
  const out: React.CSSProperties = {...style};
  for (const key of SCALED) {
    const v = style[key];
    if (typeof v === 'number') (out as Record<string, unknown>)[key] = v * k;
  }
  return out;
}

const pct = (v: unknown, size: number) => (typeof v === 'string' && v.endsWith('%') ? parseFloat(v) / 100 : typeof v === 'number' ? v / size : 0);

// Where a kind sits by default, as fractions of the frame: x is the anchor (left edge, centre or right
// edge per align), y the top edge, w the wrap width.
export function defaultPlacement({kind, card}: {kind: TextKind; card?: CardName}, look: Look, width = 1080, height = 1920): {x: number; y: number; w: number; align: TextAlign} {
  switch (kind) {
    case 'label':
      return {x: 0.5, y: pct(look.labelTop, height), w: SAFE_W / width, align: 'center'};
    case 'caption':
      return {x: 0.5, y: pct(look.captionTop, height), w: SAFE_W / width, align: 'center'};
    case 'bubble':
      return {x: 0.5, y: pct(BUBBLE_TOP, height), w: BUBBLE_W / width, align: 'center'};
    case 'end':
      return {x: 0.5, y: pct(endTop(look), height), w: SAFE_W / width, align: 'center'};
    case 'popup':
      return {x: 0.5, y: POPUP_Y, w: POPUP_W / width, align: 'center'};
    case 'card':
      return {x: 0.5, y: cardOf({card}).y, w: cardOf({card}).w / width, align: 'center'};
    case 'picture':
      return {x: 0.5, y: PICTURE.y, w: PICTURE.w, align: 'center'};
    case 'title': {
      const x = pct(look.titleBox.left, width);
      return {x, y: pct(look.titleBox.top, height), w: 1 - x, align: 'left'};
    }
    default: // not a kind (normalizeEdit fixes those): placed like a caption
      return {x: 0.5, y: pct(look.captionTop, height), w: SAFE_W / width, align: 'center'};
  }
}

export const ANCHOR: Record<TextAlign, number> = {left: 0, center: 0.5, right: 1};

// Where a text sits: its own x, y, w and align, else its kind's default. With an align but no x, the
// anchor goes to the matching side of the kind's default box (the right one mirrors the left margin),
// so the text stays on the frame.
// One drawn as a whole, at one width, and scaled from there: its words don't wrap sooner as it grows.
export const isWhole = ({kind}: {kind: TextKind}): boolean => kind === 'popup' || kind === 'card';

export function placementOf(t: {kind: TextKind; card?: CardName; x?: number; y?: number; w?: number; align?: TextAlign; scale?: number}, look: Look, width = 1080, height = 1920): {x: number; y: number; w: number; align: TextAlign} {
  const base = defaultPlacement(t, look, width, height);
  // A popup's window or a card is scaled as a whole, so its width on screen is its own width times its size (w,
  // when set, is that width on screen, as a label's w is its wrap width on screen).
  const bw = isWhole(t) && t.scale && t.scale > 0 ? base.w * t.scale : base.w;
  const align = t.align && Object.hasOwn(ANCHOR, t.align) ? t.align : base.align;
  let x = t.x;
  if (x == null) {
    const left = base.x - ANCHOR[base.align] * bw;
    x = align === base.align ? base.x : align === 'left' ? left : align === 'right' ? 1 - left : 0.5;
  }
  return {x, y: t.y ?? base.y, w: t.w ?? bw, align};
}
