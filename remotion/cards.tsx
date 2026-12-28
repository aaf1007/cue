// Cards and pictures: what goes on top of the video with a design of its own. What each card is for, and its lines, are in
// shared/cards.ts. Sizes are for a 1080 px wide frame; a card's `scale` scales it as a whole, and a picture only has a width.
import React, {useState} from 'react';
import {AbsoluteFill, Img, getRemotionEnvironment} from 'remotion';
import {linesOf, pictureName, readPrice, readStars, readTick} from '../shared/cards.ts';
import {inkBounds} from '../shared/freehand.ts';
import {Ink} from './Ink.tsx';
import {countUnits} from '../shared/motion.ts';
import type {CardName, TextAlign, TextItem} from '../shared/types.ts';
import {ANCHOR, FONTS, placementOf, shadow, withFont, type Look} from './styles.ts';
import {MOVES, moving, type Motion, type Place} from './textMotion.ts';
import {Revealed, Rich} from './words.tsx';

type Anim = {fade?: number; pop?: Place; drawn?: number; motion?: Motion};
type Props = {item: TextItem; look: Look; anim?: Anim; editing?: string; width: number; height: number};

const SIDES: Record<TextAlign, string> = {left: 'flex-start', center: 'center', right: 'flex-end'};
const ON_VIDEO = 'drop-shadow(0 1px 2px rgba(0,0,0,0.5)) drop-shadow(0 3px 12px rgba(0,0,0,0.45))'; // a stroke straight on the video
const LIFT = '0 26px 50px -16px rgba(0,0,0,0.5), 0 3px 10px rgba(0,0,0,0.16)';

// Where one goes, its turn and its moves. `fits`: as wide as what is in it, up to its width.
const Laid: React.FC<Props & {fits?: boolean; box?: React.CSSProperties; children: React.ReactNode}> = ({item, look, anim, editing, width, height, fits, box, children}) => {
  const k = item.kind === 'card' && item.scale && item.scale > 0 ? item.scale : 1;
  const at = placementOf(item, look, width, height);
  const wide = (at.w * width) / k;
  const turn = editing ? 0 : item.turn ?? 0; // typed into upright
  return (
    <AbsoluteFill data-text-id={item.id} style={{pointerEvents: 'none', opacity: anim?.fade ?? 1}}>
      <div style={{position: 'absolute', left: at.x * width - ANCHOR[at.align] * wide, top: item.kind === 'drawing' ? at.y * height : Math.round(at.y * height), width: wide, display: 'flex', justifyContent: SIDES[at.align], ...(k !== 1 ? {transform: `scale(${k})`, transformOrigin: `${ANCHOR[at.align] * 100}% 0`} : {})}}>
        <div data-text-turn="" style={{width: fits ? undefined : '100%', maxWidth: '100%', ...(turn ? {transform: `rotate(${turn}deg)`} : {})}}>
          <div {...MOVES} style={moving(anim?.pop, anim?.motion)}>
            <div data-text-box="" style={box}>{children}</div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const DrawingLook: React.FC<Props> = (props) => {
  const strokes = props.item.ink?.strokes;
  const bounds = React.useMemo(() => strokes && inkBounds(strokes), [strokes]);
  if (!bounds || !strokes) return null;
  const {x, y, width, height} = bounds;
  return <Laid {...props}>
    <svg viewBox={`${x} ${y} ${width} ${height}`} width="100%" style={{display: 'block'}}>
      <Ink strokes={strokes} progress={props.anim?.drawn} />
    </svg>
  </Laid>;
};

// ---------- cards ----------
const family = (name: keyof typeof FONTS): string => FONTS[name].family;
const DARK = '#1D1C1A';
// Words that can be read on a color: dark on a light one, white on a dark one.
function inkOn(fill: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
  return 0.3 * r + 0.59 * g + 0.11 * b > 140 ? DARK : '#FFFFFF';
}
const isColor = (color?: string): color is string => /^#[\da-f]{6}$/i.test(color ?? '');

// What each is written on (none: on the video) and its second color.
const COLORS: Record<CardName, {fill?: string; accent: string}> = {
  note: {fill: '#FFE58A', accent: '#D9480F'}, checklist: {fill: '#FFFFFF', accent: '#2FA866'}, steps: {fill: '#FFFFFF', accent: '#E8590C'}, receipt: {fill: '#FBFAF5', accent: '#C2410C'},
  quote: {fill: '#191816', accent: '#FFD166'}, stat: {accent: '#FFE14D'}, rating: {fill: '#FFFFFF', accent: '#F5A524'}, name: {accent: '#FFE14D'}, place: {fill: '#FFFFFF', accent: '#E5484D'},
  search: {fill: '#FFFFFF', accent: '#3B6FF5'}, comment: {fill: '#FFFFFF', accent: '#8E5CF7'}, alert: {fill: '#F5F5F7', accent: '#F0643C'}, arrow: {accent: '#FFE14D'}, circle: {accent: '#FFE14D'},
};

// The colors one is drawn in, its own or the design's.
export function cardColors(item: TextItem): {fill?: string; accent: string; ink: string} {
  const design = COLORS[item.card ?? 'note'];
  const fill = isColor(item.fill) ? item.fill : design.fill;
  return {fill, accent: isColor(item.highlight) ? item.highlight : design.accent, ink: isColor(item.color) ? item.color : fill ? inkOn(fill) : '#FFFFFF'};
}

const Tick: React.FC<{size: number; color: string}> = ({size, color}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={3.6} strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 12.6l4.4 4.3 8.6-9.4" /></svg>
);
const STAR = 'M12 2.2l3 6.5 7.1.8-5.3 4.8 1.5 7L12 17.8l-6.3 3.5 1.5-7L1.9 9.5 9 8.7z';
const Star: React.FC<{size: number; full: number; color: string; empty: string; id: string}> = ({size, full, color, empty, id}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" strokeLinejoin="round" strokeWidth={1.4} style={{display: 'block'}}>
    <clipPath id={id}><rect x="0" y="0" width={24 * full} height="24" /></clipPath>
    <path d={STAR} fill={empty} stroke={empty} />
    <path d={STAR} fill={color} stroke={color} clipPath={`url(#${id})`} />
  </svg>
);
// Drawn a stroke at a time.
const Stroke: React.FC<{d: string; width: number; drawn: number}> = ({d, width, drawn}) => (drawn <= 0 ? null : <path d={d} pathLength={1} strokeWidth={width} strokeDasharray={1} strokeDashoffset={1 - Math.min(1, drawn)} />);

export const CardLook: React.FC<Props> = (props) => {
  const {item, look, anim, editing, width, height} = props;
  const card = item.card ?? 'note';
  const {fill, accent, ink} = cardColors(item);
  const {align} = placementOf(item, look, width, height);
  const glow = fill ? undefined : shadow; // straight on the video, words need one
  const reveal = anim?.motion?.reveal;
  const star = {color: accent};

  const font = (style: React.CSSProperties): React.CSSProperties => withFont(style, item.font);
  // One of its lines, which can be typed into on the canvas.
  const line = (name: 'text' | 'sub', style: React.CSSProperties) => {
    const words = item[name] ?? '';
    const typing = editing === name;
    if (!words && !typing) return null;
    return (
      <div data-text-part={name} data-ink={ink} style={{color: ink, textShadow: glow, whiteSpace: 'pre-line', overflowWrap: 'anywhere', ...font(style), ...(typing ? {color: 'transparent', textShadow: 'none'} : {})}}>
        {typing ? words || '​' : name === 'text' && reveal ? <Revealed text={words} style={star} reveal={reveal} /> : <Rich text={words} style={star} />}
      </div>
    );
  };
  // The lines of a list. What has come on so far goes from one to the next.
  const list = <T extends {words: string}>(rows: T[], draw: (row: T, words: React.ReactNode, i: number) => React.ReactNode) => {
    const units = rows.map(({words}) => (reveal ? countUnits(words, reveal.by) : 0));
    let left = reveal ? (reveal.shown / Math.max(1, countUnits(item.text, reveal.by))) * units.reduce((sum, one) => sum + one, 0) : 0;
    return rows.map((row, i) => {
      const words = reveal ? <Revealed text={row.words} style={star} reveal={{by: reveal.by, shown: left}} /> : <Rich text={row.words} style={star} />;
      left -= units[i];
      return draw(row, words, i);
    });
  };
  const paper: React.CSSProperties = {background: fill, color: ink, boxShadow: fill ? LIFT : undefined};
  const inter = (fontSize: number, fontWeight: number, more?: React.CSSProperties): React.CSSProperties => ({fontFamily: family('Inter'), fontSize, fontWeight, lineHeight: 1.22, letterSpacing: fontSize * -0.012, ...more});
  const heading = item.sub || editing === 'sub';

  switch (card) {
    case 'note':
      return (
        <Laid {...props} box={{...paper, minHeight: 300, padding: '52px 42px 44px', borderRadius: '3px 3px 90px 3px / 3px 3px 16px 3px', background: `linear-gradient(180deg, rgba(0,0,0,0.075) 0, rgba(0,0,0,0.02) 46px, transparent 60px, transparent 72%, rgba(255,255,255,0.22)), ${fill}`, boxShadow: '0 30px 34px -22px rgba(0,0,0,0.6), 0 2px 8px rgba(0,0,0,0.18)'}}>
          {line('text', {fontFamily: family('Caveat'), fontWeight: 700, fontSize: 70, lineHeight: 0.98})}
        </Laid>
      );
    case 'checklist':
      return (
        <Laid {...props} box={{...paper, padding: '42px 46px 46px', borderRadius: 34}}>
          {line('sub', inter(50, 700, {letterSpacing: -1.4, marginBottom: 28}))}
          <div style={{display: 'flex', flexDirection: 'column', gap: 24}}>
            {list(linesOf(item.text).map(readTick), ({done}, words, i) => (
              <div key={i} style={{display: 'flex', gap: 22, ...font(inter(41, 500))}}>
                <span style={{flex: 'none', display: 'grid', placeItems: 'center', width: 46, height: 46, marginTop: 2, borderRadius: 14, border: done ? 'none' : `4px solid ${ink}40`, background: done ? accent : 'none'}}>{done ? <Tick size={34} color={inkOn(accent)} /> : null}</span>
                <span style={{minWidth: 0, overflowWrap: 'anywhere', ...(done ? {opacity: 0.5, textDecoration: 'line-through', textDecorationThickness: 3} : {})}}>{words}</span>
              </div>
            ))}
          </div>
        </Laid>
      );
    case 'steps':
      return (
        <Laid {...props} box={{...paper, padding: '42px 46px 46px', borderRadius: 34}}>
          {line('sub', inter(50, 700, {letterSpacing: -1.4, marginBottom: 30}))}
          <div style={{display: 'flex', flexDirection: 'column', gap: 26}}>
            {list(linesOf(item.text).map((words) => ({words})), (_, words, i) => (
              <div key={i} style={{display: 'flex', gap: 24, ...font(inter(41, 500))}}>
                <span style={{flex: 'none', width: 36, color: accent, fontWeight: 700, fontVariantNumeric: 'tabular-nums'}}>{i + 1}</span>
                <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{words}</span>
              </div>
            ))}
          </div>
        </Laid>
      );
    case 'receipt': {
      const mono = (fontSize: number, fontWeight = 400): React.CSSProperties => font({fontFamily: family('Courier Prime'), fontSize, fontWeight, lineHeight: 1.15});
      return (
        <Laid {...props} box={{filter: 'drop-shadow(0 22px 26px rgba(0,0,0,0.42))'}}>
          <div style={{background: `linear-gradient(180deg, rgba(0,0,0,0.05), transparent 40px), ${fill}`, color: ink, padding: '46px 42px 74px', maskImage: 'conic-gradient(from -45deg at bottom, transparent, #000 1deg 89deg, transparent 90deg)', maskSize: '26px 100%', maskPosition: '50% 0'}}>
            {line('sub', {...mono(50, 700), textAlign: 'center', textTransform: 'uppercase', letterSpacing: 4, marginBottom: 26})}
            <div style={{display: 'flex', flexDirection: 'column', gap: 12, paddingTop: heading ? 28 : 0, borderTop: heading ? `3px dashed ${ink}59` : undefined}}>
              {list(linesOf(item.text).map(readPrice), ({price, total}, words, i) => (
                <div key={i} style={{display: 'flex', alignItems: 'baseline', gap: 14, ...mono(total ? 44 : 36, total ? 700 : 400), ...(total ? {marginTop: 12, paddingTop: 24, borderTop: `3px dashed ${ink}59`} : {})}}>
                  <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{words}</span>
                  <span style={{flex: 1, minWidth: 20, borderBottom: total ? undefined : `3px dotted ${ink}59`, transform: 'translateY(-6px)'}} />
                  <span style={{color: total && item.highlight ? accent : undefined}}>{price}</span>
                </div>
              ))}
            </div>
          </div>
        </Laid>
      );
    }
    case 'quote':
      return (
        <Laid {...props} box={{...paper, padding: '30px 54px 50px', borderRadius: 34, textAlign: item.align}}>
          <div style={{fontFamily: family('Instrument Serif'), fontSize: 210, lineHeight: 1, height: 118, color: accent, marginLeft: -8}}>“</div>
          {line('text', {fontFamily: family('Instrument Serif'), fontWeight: 400, fontSize: 88, lineHeight: 0.98, letterSpacing: -1.2})}
          {line('sub', inter(34, 500, {marginTop: 34, opacity: 0.66}))}
        </Laid>
      );
    case 'stat':
      return (
        <Laid {...props} fits box={{...paper, padding: fill ? '34px 52px 44px' : 0, borderRadius: 34, textAlign: align}}>
          {line('text', {fontFamily: family('Montserrat'), fontWeight: 700, fontSize: 196, lineHeight: 0.98, letterSpacing: -9})}
          {line('sub', inter(46, 600, {marginTop: 10}))}
        </Laid>
      );
    case 'rating': {
      const stars = readStars(item.text);
      return (
        <Laid {...props} fits box={{...paper, padding: '34px 42px 36px', borderRadius: 34}}>
          {line('sub', inter(44, 700, {marginBottom: 18}))}
          <div style={{display: 'flex', alignItems: 'center', gap: 22}}>
            <div style={{display: 'flex', gap: 6}}>{[0, 1, 2, 3, 4].map((i) => <Star key={i} id={`${item.id}-star-${i}`} size={64} full={Math.min(1, Math.max(0, stars - i))} color={accent} empty={`${ink}24`} />)}</div>
            {line('text', inter(50, 700, {fontVariantNumeric: 'tabular-nums'}))}
          </div>
        </Laid>
      );
    }
    case 'name':
      return (
        <Laid {...props} fits box={{...paper, display: 'flex', flexDirection: align === 'right' ? 'row-reverse' : 'row', gap: 26, padding: fill ? '30px 40px 32px 30px' : 0, borderRadius: 24, textAlign: align === 'right' ? 'right' : 'left'}}>
          <span style={{flex: 'none', width: 10, borderRadius: 5, background: accent, boxShadow: fill ? undefined : '0 1px 10px rgba(0,0,0,0.35)'}} />
          <div style={{minWidth: 0}}>
            {line('text', {fontFamily: family('Montserrat'), fontWeight: 700, fontSize: 68, lineHeight: 1.04, letterSpacing: -1.8})}
            {line('sub', inter(39, 500, {marginTop: 8}))}
          </div>
        </Laid>
      );
    case 'place':
      return (
        <Laid {...props} fits box={{...paper, display: 'flex', alignItems: 'center', gap: 18, padding: '22px 40px 22px 28px', borderRadius: 60}}>
          <svg width={50} height={50} viewBox="0 0 24 24" style={{flex: 'none'}}><path fillRule="evenodd" fill={accent} d="M12 1.6a8 8 0 0 0-8 8c0 5.6 6.3 11.4 7.3 12.3a1 1 0 0 0 1.4 0c1-.9 7.3-6.7 7.3-12.3a8 8 0 0 0-8-8zm0 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6z" /></svg>
          {line('text', inter(45, 600))}
        </Laid>
      );
    case 'search':
      return (
        <Laid {...props} box={{...paper, display: 'flex', alignItems: 'center', gap: 22, padding: '18px 20px 18px 36px', borderRadius: 60}}>
          <svg width={44} height={44} viewBox="0 0 24 24" fill="none" stroke={ink} strokeOpacity={0.55} strokeWidth={2.6} strokeLinecap="round" style={{flex: 'none'}}><circle cx="10.5" cy="10.5" r="6.8" /><path d="M15.7 15.7l5 5" /></svg>
          <div style={{flex: 1, minWidth: 0}}>{line('text', inter(43, 500))}</div>
          <span style={{flex: 'none', display: 'grid', placeItems: 'center', width: 76, height: 76, borderRadius: 38, background: accent}}>
            <svg width={42} height={42} viewBox="0 0 24 24" fill="none" stroke={inkOn(accent)} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 12h15M13 5.5l6.5 6.5-6.5 6.5" /></svg>
          </span>
        </Laid>
      );
    case 'comment':
      return (
        <Laid {...props} box={{...paper, position: 'relative', display: 'flex', gap: 24, padding: '34px 40px 38px 34px', borderRadius: '34px 34px 34px 6px'}}>
          <span style={{flex: 'none', display: 'grid', placeItems: 'center', width: 82, height: 82, borderRadius: 41, background: accent, color: inkOn(accent), ...inter(42, 700)}}>{(item.sub?.trim()[0] ?? '?').toUpperCase()}</span>
          <div style={{minWidth: 0}}>
            {line('sub', inter(33, 600, {opacity: 0.6, marginBottom: 4}))}
            {line('text', inter(46, 600))}
          </div>
        </Laid>
      );
    case 'alert':
      return (
        <Laid {...props} box={{...paper, display: 'flex', alignItems: 'center', gap: 26, padding: '28px 34px 28px 28px', borderRadius: 46}}>
          <span style={{flex: 'none', display: 'grid', placeItems: 'center', width: 96, height: 96, borderRadius: 24, background: accent}}>
            <svg width={56} height={56} viewBox="0 0 24 24" fill={inkOn(accent)}><path d="M12 2.4a6.6 6.6 0 0 0-6.6 6.6c0 4.4-1.3 6-2.2 7-.6.7-.2 1.8.8 1.8h16c1 0 1.4-1.1.8-1.8-.9-1-2.2-2.6-2.2-7A6.6 6.6 0 0 0 12 2.4zM9.4 19.4a2.7 2.7 0 0 0 5.2 0z" /></svg>
          </span>
          <div style={{flex: 1, minWidth: 0}}>
            <div style={{display: 'flex', justifyContent: 'space-between', gap: 20}}>
              {line('sub', inter(40, 700)) ?? <span />}
              <span style={{color: ink, opacity: 0.5, ...inter(32, 400)}}>now</span>
            </div>
            {line('text', inter(40, 400))}
          </div>
        </Laid>
      );
    case 'arrow': {
      const drawn = anim?.drawn ?? 1;
      return (
        <Laid {...props} box={{...paper, padding: fill ? 30 : 0, borderRadius: 34, textAlign: 'center'}}>
          {line('text', {fontFamily: family('Caveat'), fontWeight: 700, fontSize: 88, lineHeight: 0.95, marginBottom: 6})}
          <svg viewBox="0 0 200 210" fill="none" stroke={accent} strokeLinecap="round" strokeLinejoin="round" style={{display: 'block', width: '62%', margin: '0 auto', filter: glow && ON_VIDEO}}>
            <Stroke width={13} drawn={drawn / 0.7} d="M34 14c-8 62 14 128 120 168" />
            <Stroke width={13} drawn={(drawn - 0.7) / 0.3} d="M108 192c16-1 34-5 50-9-7-16-16-33-28-46" />
          </svg>
        </Laid>
      );
    }
    case 'circle':
      return (
        <Laid {...props}>
          <svg viewBox="0 0 420 270" fill="none" stroke={accent} strokeLinecap="round" style={{display: 'block', width: '100%', filter: ON_VIDEO}}>
            <Stroke width={11} drawn={anim?.drawn ?? 1} d="M262 22C150 2 26 48 14 132c-12 84 108 126 218 118 108-8 180-62 172-134C396 46 268 6 156 30" />
          </svg>
        </Laid>
      );
  }
};

// ---------- pictures ----------
// A white outline that follows the shape: its shadow in eight directions, one over the other.
const OUTLINE = Array.from({length: 8}, (_, i) => `drop-shadow(${(4.2 * Math.cos((i * Math.PI) / 4)).toFixed(2)}px ${(4.2 * Math.sin((i * Math.PI) / 4)).toFixed(2)}px 0 #FFFFFF)`).join(' ');

export const PictureLook: React.FC<Props & {url?: string}> = ({url, ...props}) => {
  const {item, look, anim, editing, width, height} = props;
  const [broken, setBroken] = useState<string>(); // the address that didn't load
  const edge = item.edge ?? 'plain';
  const wide = placementOf(item, look, width, height).w * width;
  const border = Math.round(wide * 0.04);
  const image: React.CSSProperties = {display: 'block', width: '100%', aspectRatio: item.ratio, objectFit: 'cover'};
  // An export never leaves one out: it stops (the server has looked for them by then).
  const rendering = getRemotionEnvironment().isRendering;
  const picture = url && url !== broken ? (
    <Img src={url} decoding="sync" style={image} onError={rendering ? undefined : () => setBroken(url)} />
  ) : (
    <div style={{...image, aspectRatio: item.ratio ?? 1, display: 'grid', placeItems: 'center', padding: 24, background: '#2A2A2E', color: '#FFFFFF', textAlign: 'center', fontFamily: family('System'), fontSize: Math.max(26, wide * 0.05)}}>missing: {pictureName(item.src)}</div>
  );
  if (edge === 'plain') return <Laid {...props}>{picture}</Laid>;
  if (edge === 'round') return <Laid {...props} box={{borderRadius: Math.round(wide * 0.07), overflow: 'hidden', boxShadow: LIFT}}>{picture}</Laid>;
  if (edge === 'sticker') return <Laid {...props} box={{filter: `${OUTLINE} drop-shadow(0 12px 14px rgba(0,0,0,0.32))`}}>{picture}</Laid>;
  if (edge === 'print') return <Laid {...props} box={{padding: border, background: '#FFFFFF', boxShadow: LIFT}}>{picture}</Laid>;
  const ink = isColor(item.color) ? item.color : DARK;
  const typing = editing === 'text';
  const words = item.text || typing;
  return (
    <Laid {...props} box={{padding: `${border}px ${border}px 0`, background: '#FDFCF8', boxShadow: LIFT}}>
      {picture}
      <div style={{display: 'grid', alignItems: 'center', minHeight: Math.round(wide * 0.2), padding: words ? `${Math.round(border / 2)}px 0` : 0}}>
        {words ? (
          <div data-text-part="text" data-ink={ink} style={{color: typing ? 'transparent' : ink, textAlign: 'center', whiteSpace: 'pre-line', overflowWrap: 'anywhere', ...withFont({fontFamily: family('Caveat'), fontWeight: 700, fontSize: Math.round(wide * 0.12), lineHeight: 0.95}, item.font)}}>
            {typing ? item.text || '​' : anim?.motion?.reveal ? <Revealed text={item.text} style={{color: item.highlight}} reveal={anim.motion.reveal} /> : <Rich text={item.text} style={{color: item.highlight}} />}
          </div>
        ) : null}
      </div>
    </Laid>
  );
};
