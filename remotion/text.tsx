// Every word on screen, drawn by kind. With no look fields set, each kind renders exactly the markup
// the version 1 composition used, so migrated videos stay pixel-identical.
import React, {useMemo} from 'react';
import {AbsoluteFill, Easing, Sequence, getRemotionEnvironment, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {isDrawn, isLaid} from '../shared/cards.ts';
import {drawFrames} from '../shared/freehand.ts';
import {countUnits, hasMotion, settledFrame, visibleLength, wordsSaid} from '../shared/motion.ts';
import {MotionError} from '../shared/motionDesign.ts';
import type {ResolvedMotion} from '../shared/originalMotion.ts';
import {clipSpans, heldPairs, motionPlan, textName, textWindow} from '../shared/texts.ts';
import {SequenceList} from './SequenceList.tsx';
import type {EditDoc, TextAlign, TextItem} from '../shared/types.ts';
import {ANCHOR, BUBBLE_TOP, BUBBLE_W, POPUP_W, POPUP_WORDS, SAFE_W, SYSTEM_FONT, endTop, placementOf, scaled, textCanvas, withFont, type Look} from './styles.ts';
import {CardLook, DrawingLook, PictureLook} from './cards.tsx';
import {DrawnCaption} from './captionMotion.tsx';
import {MOVES, drawingProgress, motionAt, moving, type Motion, type Place} from './textMotion.ts';
import {Followed, Revealed, Rich} from './words.tsx';

// Animation values, worked out by TextBlock from the frame. TextLook itself uses no hooks.
export type TextAnim = {
  fade?: number; // title, end card, card, picture: opacity of the whole block
  drawn?: number; // a card drawn by hand: how much of it is there, 0 to 1
  pop?: Place; // caption, bubble, card, picture
  rise?: Place; // label: fading up into place
  typed?: {chars: number; cursor: boolean}; // title: how much of the sub has typed on
  popup?: PopupAnim; // popup: opening, the cursor's glide and click, closing
  motion?: Motion; // the text's own way in or out, over the ones above
  ink?: {drawing: ResolvedMotion; progress: number};
  said?: number; // a caption that follows speech: how many of its words have been said
};
export type PopupAnim = {open: number; gone: number; pressed: boolean; cursor: {x: number; y: number; opacity: number}};

type LookProps = {
  item: TextItem;
  look: Look;
  anim?: TextAnim;
  editing?: string; // the line (data-text-part) being typed into on the canvas: keep its layout, draw no glyphs
  width?: number;
  height?: number;
  urls?: Record<string, string>; // where the pictures are
};

const ALIGN_ITEMS: Record<TextAlign, React.CSSProperties['alignItems']> = {left: 'flex-start', center: 'center', right: 'flex-end'};
const HIDDEN_INK: React.CSSProperties = {color: 'transparent', textShadow: 'none'};

export const TextLook: React.FC<LookProps> = props => {
  const {width, height, scale} = textCanvas(props.width, props.height);
  const content = <TextContent {...props} width={width} height={height} />;
  if (scale === 1) return content;
  return <div style={{position: 'absolute', top: 0, left: 0, width, height, transformOrigin: '0 0', transform: `scale(${scale})`}}>
    {content}
  </div>;
};

const TextContent: React.FC<LookProps & {width: number; height: number}> = ({item, look, anim, editing, width, height, urls}) => {
  const k = item.scale && item.scale > 0 ? item.scale : 1;
  const placed = item.x != null || item.y != null || item.w != null || item.align != null;
  const pl = placementOf(item, look, width, height);
  const align: TextAlign = pl.align;
  // Look fields on one part's style; untouched when the text has none.
  const part = (style: React.CSSProperties, text = '', name = 'text'): React.CSSProperties => {
    let s = scaled(withFont(style, item.font), k);
    if (item.color) s = {...s, color: item.color};
    if (text.includes('\n') && s.whiteSpace === undefined) s = {...s, whiteSpace: 'pre-line'};
    if (editing === name) s = {...s, ...HIDDEN_INK};
    return s;
  };
  let hl: React.CSSProperties = withFont(look.highlight, item.font);
  if (item.highlight) hl = {...hl, color: item.highlight};
  // The line being typed into keeps a line box even when emptied (a zero-width space), so the typing
  // box stays on it.
  const rich = (text: string, name = 'text', chars?: number) =>
    editing === name ? (text ? <Rich text={text} style={{...hl, ...HIDDEN_INK}} /> : '​') : <Rich text={text} style={hl} chars={chars} />;
  // A line that comes on by its characters or words: `before` is the line above it, which goes first.
  const reveal = anim?.motion?.reveal;
  const line = (text: string, before = '', name = 'text') =>
    anim?.said != null && !reveal ? (
      item.follow?.type === 'build' ? <Revealed text={text} style={hl} reveal={{by: 'words', shown: anim.said}} /> : <Followed text={text} style={hl} said={anim.said} />
    ) : reveal ? <Revealed text={text} style={hl} reveal={{...reveal, shown: reveal.shown - countUnits(before, reveal.by)}} /> : rich(text, name);
  // The positioned frame: the look's default, or moved so the anchor lands on x and the top on y.
  const frame = (dflt: React.CSSProperties): React.CSSProperties =>
    placed
      ? {top: `${pl.y * 100}%`, left: `${(pl.x - ANCHOR[align]) * 100}%`, alignItems: ALIGN_ITEMS[align]}
      : dflt;
  const wrap = pl.w * width;
  const block = (dflt: React.CSSProperties): React.CSSProperties => (placed ? {...dflt, maxWidth: wrap, textAlign: align} : dflt);
  // The title's sub may have its own, narrower wrap width (the pixel look): it scales with the text and
  // never runs wider than the block.
  const subStyle = (): React.CSSProperties => {
    const own = typeof look.sub.maxWidth === 'number' ? look.sub.maxWidth * k : undefined;
    if (placed) return {...look.sub, maxWidth: own != null ? Math.min(own, wrap) : wrap, textAlign: align};
    return own != null && k !== 1 ? {...look.sub, maxWidth: own} : look.sub;
  };
  const fade = (children: React.ReactNode) => (
    <AbsoluteFill data-text-id={item.id} style={{opacity: anim?.fade ?? 1}}>{children}</AbsoluteFill>
  );

  switch (item.kind) {
    case 'label':
      return (
        <AbsoluteFill data-text-id={item.id} style={frame({alignItems: 'center', top: look.labelTop})}>
          <div {...MOVES} style={moving(anim?.rise ?? riseStyle(1), anim?.motion)}>
            <div style={block({maxWidth: SAFE_W, textAlign: 'center'})}>
              {item.time || editing === 'time' ? <div data-text-part="time" style={part(look.time, item.time ?? '', 'time')}>{line(item.time ?? '', '', 'time')}</div> : null}
              {item.text || editing === 'text' ? <div data-text-part="text" style={part(look.activity, item.text)}>{line(item.text, item.time)}</div> : null}
            </div>
          </div>
        </AbsoluteFill>
      );
    case 'caption': {
      const style = part(block({maxWidth: SAFE_W, textAlign: 'center', ...look.caption}), item.text);
      const movement = moving(anim?.pop, anim?.motion);
      return (
        <AbsoluteFill data-text-id={item.id} style={frame({alignItems: 'center', top: look.captionTop})}>
          {anim?.ink ? (
            <DrawnCaption {...anim.ink} style={style} movement={movement}>{line(item.text)}</DrawnCaption>
          ) : (
            <div {...MOVES} data-text-part="text" style={{...style, ...movement}}>{line(item.text)}</div>
          )}
        </AbsoluteFill>
      );
    }
    case 'bubble': {
      const bubble: React.CSSProperties = {
        background: '#0A84FF',
        color: 'white',
        fontFamily: SYSTEM_FONT,
        fontSize: 40,
        fontWeight: 500,
        padding: k === 1 ? '18px 30px' : `${18 * k}px ${30 * k}px`,
        borderRadius: 44 * k,
        maxWidth: placed ? pl.w * width : BUBBLE_W,
        boxShadow: '0 6px 24px rgba(0,0,0,0.25)',
        ...(item.align ? {textAlign: item.align} : {}), // a moved bubble keeps its left-aligned lines
      };
      return (
        <AbsoluteFill data-text-id={item.id} style={frame({top: BUBBLE_TOP, alignItems: 'center'})}>
          <div {...MOVES} style={{position: 'relative', ...moving(anim?.pop, anim?.motion)}}>
            <div data-text-part="text" style={{...part(bubble, item.text), borderRadius: 44 * k}}>{line(item.text)}</div>
            <div
              style={{
                position: 'absolute',
                right: -8 * k,
                bottom: 0,
                width: 34 * k,
                height: 34 * k,
                background: '#0A84FF',
                borderBottomLeftRadius: 30 * k,
                clipPath: 'polygon(0 0, 100% 100%, 0 100%)',
              }}
            />
          </div>
        </AbsoluteFill>
      );
    }
    case 'title': {
      const sub = item.sub ?? '';
      const typed = anim?.typed ?? {chars: sub.length, cursor: false};
      // Only its last moments take the sub's words away: until then it types on by itself.
      const leaving = !!reveal && typed.chars >= visibleLength(sub);
      const lines = (
        <>
          <div data-text-part="text" style={part(block({...look.title, whiteSpace: 'pre-line'}), item.text)}>{line(item.text)}</div>
          {sub || editing === 'sub' ? (
            <div data-text-part="sub" style={part(subStyle(), sub, 'sub')}>
              {leaving ? line(sub, item.text, 'sub') : rich(sub, 'sub', typed.chars)}
              <span style={{opacity: typed.cursor ? 1 : 0, fontWeight: 300}}>|</span>
            </div>
          ) : null}
        </>
      );
      return fade(
        <AbsoluteFill style={placed ? frame({}) : look.titleBox}>
          {/* One that moves does so as one block, around its own middle. */}
          {hasMotion(item) ? <div {...MOVES} style={{display: 'flex', flexDirection: 'column', ...(placed ? {alignItems: ALIGN_ITEMS[align]} : {alignSelf: 'flex-start'}), ...moving(undefined, anim?.motion)}}>{lines}</div> : lines}
        </AbsoluteFill>,
      );
    }
    case 'popup':
      return <PopupLook item={item} look={look} anim={anim?.popup} editing={editing} width={width} height={height} />;
    case 'card':
      return <CardLook item={item} look={look} anim={anim} editing={editing} width={width} height={height} />;
    case 'drawing':
      return <DrawingLook item={item} look={look} anim={anim} width={width} height={height} />;
    case 'picture':
      return <PictureLook item={item} look={look} anim={anim} editing={editing} width={width} height={height} url={urls?.[item.src ?? '']} />;
    case 'end':
      return fade(
        <AbsoluteFill style={frame({alignItems: 'center', top: endTop(look)})}>
          <div {...MOVES} data-text-part="text" style={{...part(block({...look.end, maxWidth: SAFE_W, textAlign: 'center'}), item.text), ...moving(undefined, anim?.motion)}}>{line(item.text)}</div>
        </AbsoluteFill>,
      );
    default:
      return null;
  }
};

// Fades out at the end, unless asked not to; fades in over `fadeIn` frames (true: 4) when asked. A title stays
// visible on its first frame (the cover frame) unless its look fades it in.
const fadeAt = (f: number, frames: number, fadeIn: boolean | number | undefined, fadeOut: boolean) => {
  const inFrames = typeof fadeIn === 'number' ? Math.max(1, fadeIn) : 4;
  return frames > inFrames + 4 // interpolate needs 0 < inFrames < frames - 4 < frames
    ? interpolate(f, [0, inFrames, frames - 4, frames], [fadeIn ? 0 : 1, 1, 1, fadeOut ? 0 : 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})
    : 1;
};

// A label fading up into place: k runs 0 to 1 (1 = settled, also a label that holds or doesn't fade).
const riseStyle = (k: number): Place => {
  const ease = 1 - (1 - k) * (1 - k);
  return {opacity: ease, transform: `translateY(${(1 - ease) * 10}px)`};
};

// One text with its kind's animation, or its own on a side where it sets one. `len` is its length on screen,
// in frames. `held`: a label or caption carried over from the one before it (texts.ts heldPairs), which
// doesn't rise or pop again; `kept`: the one it is carried over from, which doesn't leave.
export const TextBlock: React.FC<LookProps & {len: number; held?: boolean; kept?: boolean; drawing?: ResolvedMotion}> = ({len, held, kept, drawing, ...props}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const {item, look} = props;
  // Being typed into: the settled layout (no pop, the whole sub), so the typing box lines up.
  if (props.editing) return <TextLook {...props} />;
  const motion = hasMotion(item) ? motionAt(item, f, len, fps, held, kept) : undefined;
  if (item.kind === 'caption' || item.kind === 'bubble') {
    const still = (held && item.kind === 'caption') || !!item.enter;
    const s = still ? 1 : spring({frame: f, fps, config: {damping: 14, stiffness: 220}, durationInFrames: 8});
    const said = item.follow && item.kind === 'caption' ? wordsSaid(item.follow, f, fps, countUnits(item.text, 'words')) : undefined;
    const progress = drawing ? drawingProgress(drawing, f) : null;
    const ink = drawing && progress !== null ? {drawing, progress} : undefined;
    return <TextLook {...props} anim={{ink, pop: {opacity: still ? 1 : Math.min(1, f / 3), transform: `scale(${0.94 + 0.06 * s})`}, motion, said}} />;
  }
  if (item.kind === 'label') {
    const frames = look.labelFade && !held && !item.enter ? look.labelFade : 0;
    const k = frames > 0 ? interpolate(f, [0, frames], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 1;
    return <TextLook {...props} anim={{rise: riseStyle(k), motion}} />;
  }
  if (item.kind === 'title') {
    const n = visibleLength(item.sub ?? '');
    const start = Math.max(Math.round(0.2 * fps), item.enter ? settledFrame(item, len, fps) : 0);
    const perChar = Math.max(1, Math.round(0.035 * fps));
    const chars = Math.max(0, Math.min(n, Math.floor((f - start) / perChar)));
    const cursor = chars < n || Math.floor(f / (fps / 2)) % 2 === 0;
    return <TextLook {...props} anim={{fade: fadeAt(f, len, item.enter ? false : look.titleFade, !item.exit), typed: {chars, cursor}, motion}} />;
  }
  if (item.kind === 'popup') {
    const a = popupAt(f, len, fps);
    return a ? <TextLook {...props} anim={{popup: a}} /> : null;
  }
  if (item.kind === 'end') return <TextLook {...props} anim={{fade: fadeAt(f, len, !item.enter, !item.exit), motion}} />;
  if (item.kind === 'drawing' && item.ink) {
    const drawn = item.enter ? 1 : Math.min(1, (f + 1) / drawFrames(item.ink.seconds, len, fps));
    return <TextLook {...props} anim={{fade: fadeAt(f, len, false, !item.exit), drawn, motion}} />;
  }
  if (isLaid(item)) {
    const s = isDrawn(item) || item.enter ? 1 : spring({frame: f, fps, config: {damping: 14, stiffness: 220}, durationInFrames: 8});
    const pop = item.enter ? undefined : {opacity: Math.min(1, f / 3), transform: `scale(${0.94 + 0.06 * s})`};
    return <TextLook {...props} anim={{fade: fadeAt(f, len, false, !item.exit), pop, drawn: item.enter ? 1 : Math.min(1, (f + 1) / 9), motion}} />;
  }
  return <TextLook {...props} />;
};

// Texts in array order (later ones on top), each in its own window: all of them, or the ones `show` picks. `from`: the frame of
// the video the layer itself starts on.
export const TextLayer: React.FC<{edit: EditDoc; look: Look; hideText?: {id: string; part: string} | null; show?: (id: string) => boolean; from?: number; urls?: Record<string, string>}> = ({edit, look, hideText, show, from = 0, urls}) => {
  const spans = useMemo(() => new Map(clipSpans(edit).map((s) => [s.clip.id, s])), [edit]);
  const {held, kept} = useMemo(() => heldPairs(edit, spans), [edit, spans]);
  const {drawings, issues} = useMemo(() => motionPlan(edit, spans), [edit, spans]);
  const windows = useMemo(() => edit.texts.flatMap((t, i) => {
    const w = textWindow(edit, t, spans);
    return w ? [{...w, t, i}] : [];
  }), [edit, spans]);
  if (issues.length && getRemotionEnvironment().isRendering) throw new MotionError(issues[0].msg);
  return (
    <>
      <SequenceList items={windows} offset={from}>{w => {
        const {t, i} = w;
        if (show && !show(t.id)) return null;
        // The titles, popups and end card keep v1's full-frame Sequence; the others draw straight into
        // the frame.
        const fill = t.kind === 'title' || t.kind === 'end' || t.kind === 'popup' || isLaid(t);
        return (
          <Sequence key={`${t.id}:${i}`} from={w.from - from} durationInFrames={w.len} name={`${t.kind}: ${textName(t)}`} layout={fill ? 'absolute-fill' : 'none'}>
            <TextBlock item={t} look={look} drawing={drawings.get(t)} len={w.len} held={held.has(t.id)} kept={kept.has(t.id)} editing={hideText?.id === t.id ? hideText.part : undefined} width={edit.width} height={edit.height} urls={urls} />
          </Sequence>
        );
      }}</SequenceList>
    </>
  );
};

// ---------- the popup ----------
// Retro "A friendly reminder" dialog, as in the creator's own reel ("prod is down :)"): it zooms open, a
// cursor glides to the button and clicks, and the dialog closes. Sizes are for 1080x1920; `scale`
// scales the whole dialog around its anchor, `w` sets the window's width on screen.
const UI = 'Tahoma, Verdana, "Segoe UI", sans-serif';
const GREY = '#D6D3CE';
const POPUP_HIGHLIGHT = '#1F55D6'; // the title bar's blue
const BAR_HIGHLIGHT = '#FFE14D';
const BTN = {w: 178, h: 58};
const bevel = (pressed: boolean) =>
  pressed
    ? 'inset 2px 2px 0 #404040, inset -2px -2px 0 #FFFFFF'
    : 'inset -2px -2px 0 #404040, inset 2px 2px 0 #FFFFFF, inset -4px -4px 0 #808080';

// The popup's animation at frame f of `frames`, or null once it has closed.
export function popupAt(f: number, frames: number, fps: number): PopupAnim | null {
  const click = Math.max(8, frames - Math.round(0.4 * fps)); // the frame the button goes down
  const close = click + 4;
  if (f >= close + 6) return null;
  // Open: a quick zoom from the middle. Close: gone two frames after the click lands.
  const open = interpolate(f, [0, 5], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic)});
  const gone = interpolate(f, [close, close + 2], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const pressed = f >= click && f < close;
  // The cursor's way to the button, from below-right; 0..1 along it.
  const t0 = Math.min(Math.round(0.3 * fps), Math.max(0, click - 14));
  const move = interpolate(f, [t0, click - 3], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic)});
  const opacity = f < t0 ? 0 : interpolate(f, [close + 2, close + 6], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  return {open, gone, pressed, cursor: {x: move, y: move, opacity}};
}
// Settled (the editor's cover and typing): open, the button up, no cursor.
const POPUP_SETTLED: PopupAnim = {open: 1, gone: 0, pressed: false, cursor: {x: 0, y: 0, opacity: 0}};

const Cursor: React.FC<{style: React.CSSProperties}> = ({style}) => (
  <svg width={42} height={66} viewBox="0 0 12 19" style={{position: 'absolute', overflow: 'visible', ...style}}>
    <polygon points="0,0 0,16 4,12.2 6.6,18.4 9,17.4 6.5,11.4 11.4,11.4" fill="#000" stroke="#fff" strokeWidth={0.9} strokeLinejoin="round" />
  </svg>
);

const PopupLook: React.FC<{item: TextItem; look: Look; anim?: PopupAnim; editing?: string; width: number; height: number}> = ({item, look, anim = POPUP_SETTLED, editing, width, height}) => {
  const k = item.scale && item.scale > 0 ? item.scale : 1;
  const pl = placementOf(item, look, width, height);
  // pl.w: the window's width on screen (border-box, as Remotion's page sets for every element, so the
  // padding is inside it). It is laid out at that width / k and scaled by k around its anchor, so a
  // corner drag (scale and w together) grows it once, not twice.
  const W = item.w != null ? (pl.w * width) / k : POPUP_W;
  const placed = item.x != null || item.align != null;
  const left = placed ? pl.x * width - ANCHOR[pl.align] * W : (width - W) / 2;
  const top = Math.round(pl.y * height);
  // A line's style with the text's own font and colour, and no glyphs while it is typed into.
  const part = (style: React.CSSProperties, text: string, name: string): React.CSSProperties => {
    let s = withFont(style, item.font);
    if (text.includes('\n') && s.whiteSpace === undefined) s = {...s, whiteSpace: 'pre-line'};
    if (editing === name) s = {...s, ...HIDDEN_INK};
    return s;
  };
  // *Starred* words: blue on the grey window and yellow on the blue title bar, unless the text sets its
  // own colour (the look's highlight is made for white words on video: its yellow is lost on the grey).
  const hl = (name: string): React.CSSProperties => ({color: item.highlight ?? (name === 'bar' ? BAR_HIGHLIGHT : POPUP_HIGHLIGHT)});
  const rich = (text: string, name: string) => (editing === name ? (text ? <Rich text={text} style={{...hl(name), ...HIDDEN_INK}} /> : '​') : <Rich text={text} style={hl(name)} />);
  const bar = item.bar || POPUP_WORDS.bar;
  const button = item.button || POPUP_WORDS.button;
  // The cursor's way, relative to the window's top-left: from below-right to the button.
  const target = {x: W - 24 - BTN.w / 2 + 6, y: 214 + BTN.h / 2 - 4};
  const from = {x: target.x + 170, y: target.y + 210};
  const cx = from.x + (target.x - from.x) * anim.cursor.x;
  const cy = from.y + (target.y - from.y) * anim.cursor.y;
  return (
    <AbsoluteFill data-text-id={item.id} style={{pointerEvents: 'none'}}>
      <div style={{position: 'absolute', left, top, width: W, ...(k !== 1 ? {transform: `scale(${k})`, transformOrigin: `${ANCHOR[pl.align] * 100}% 0`} : {})}}>
        <div
          data-text-box
          style={{
            width: W,
            background: GREY,
            boxShadow: `${bevel(false)}, 0 12px 34px rgba(0,0,0,0.35)`,
            padding: 4,
            opacity: Math.min(1, anim.open * 1.6) * (1 - anim.gone),
            transform: `scale(${(0.3 + 0.7 * anim.open) * (1 - 0.04 * anim.gone)})`,
            transformOrigin: '50% 50%',
            fontFamily: UI,
          }}
        >
          <div
            style={{
              height: 50,
              background: 'linear-gradient(90deg, #0A2BA6 0%, #1F55D6 55%, #4A8CEB 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 8px 0 16px',
              color: 'white',
              fontWeight: 700,
              fontSize: 30,
            }}
          >
            {/* Its weight said again on the line, so a font without a bold maps it to a weight it has (as
                every other line does) rather than the browser faking one. */}
            <span data-text-part="bar" data-ink="white" style={part({fontWeight: 700}, bar, 'bar')}>{rich(bar, 'bar')}</span>
            <span
              style={{
                width: 38,
                height: 34,
                background: GREY,
                boxShadow: bevel(false),
                color: '#111',
                fontSize: 30,
                lineHeight: '33px',
                textAlign: 'center',
                fontWeight: 700,
              }}
            >
              ×
            </span>
          </div>
          <div style={{display: 'flex', alignItems: 'center', padding: '30px 26px 0 26px', minHeight: 112}}>
            <div
              style={{
                width: 66,
                height: 66,
                flex: '0 0 66px',
                borderRadius: 33,
                background: 'radial-gradient(circle at 35% 30%, #6FA2FF 0%, #2459E0 45%, #1238B0 100%)',
                boxShadow: '0 2px 4px rgba(0,0,0,0.3)',
                color: 'white',
                fontFamily: 'Georgia, "Times New Roman", serif',
                fontWeight: 700,
                fontSize: 46,
                lineHeight: '66px',
                textAlign: 'center',
              }}
            >
              i
            </div>
            <div data-text-part="text" data-ink={item.color ?? '#111'} style={part({marginLeft: 26, color: item.color ?? '#111', fontSize: 40, lineHeight: 1.15}, item.text, 'text')}>{rich(item.text, 'text')}</div>
          </div>
          <div style={{display: 'flex', justifyContent: 'flex-end', padding: '14px 20px 20px'}}>
            <div style={{border: '2px solid #000', padding: 0}}>
              <div
                data-text-part="button"
                data-ink="#111"
                style={part({
                  width: BTN.w - 4,
                  height: BTN.h - 4,
                  background: GREY,
                  boxShadow: bevel(anim.pressed),
                  color: '#111',
                  fontSize: 31,
                  lineHeight: `${BTN.h - 4}px`,
                  textAlign: 'center',
                  transform: anim.pressed ? 'translate(1px, 1px)' : undefined,
                }, button, 'button')}
              >
                {rich(button, 'button')}
              </div>
            </div>
          </div>
        </div>
        <Cursor style={{left: cx, top: cy, opacity: anim.cursor.opacity, transform: anim.pressed ? 'scale(0.92)' : undefined}} />
      </div>
    </AbsoluteFill>
  );
};
