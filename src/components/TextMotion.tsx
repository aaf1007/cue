// How the text selected comes on and goes. Each choice plays on a sample under the pointer, and on the video once picked.
import React, {useEffect, useRef, useState} from 'react';
import {movedBy, movedStyle} from '../../remotion/textMotion.ts';
import {lookFor, type Look} from '../../remotion/styles.ts';
import {isDrawn, isLaid} from '../../shared/cards.ts';
import {MOTION_NAMES, movingLines, type MotionSide} from '../../shared/motion.ts';
import {patchText, textSpan} from '../../shared/texts.ts';
import {TEXT_MOTIONS, type EditDoc, type TextItem, type TextMotion as Motion} from '../../shared/types.ts';
import {CopyToOthers} from './CopyToOthers.tsx';
import {CaptionDrawing} from './CaptionDrawing.tsx';
import type {Update} from './EditView.tsx';
import {Check, Section} from './InspectorParts.tsx';
import {IconBlur, IconFullscreen, IconMotionAuto, IconMotionDown, IconMotionFade, IconMotionPop, IconMotionSide, IconMotionType, IconMotionUp, IconMotionWords, IconNone, IconRefresh, IconZoomIn} from './icons.tsx';
import '../motion.css';

const ICONS: Record<Motion, React.FC<{size?: number}>> = {
  none: IconNone, fade: IconMotionFade, slide: IconMotionSide, scale: IconFullscreen, pop: IconMotionPop, fall: IconMotionDown, blur: IconBlur, zoom: IconZoomIn, rise: IconMotionUp, spin: IconRefresh,
  type: IconMotionType, words: IconMotionWords,
};

// What a kind does by itself, and the choice that comes nearest to it.
function ownWay(text: TextItem, side: MotionSide, look: Look): {near: Motion; does: string} {
  const {kind} = text;
  if (isLaid(text)) return side === 'exit' ? {near: 'fade', does: 'fades out'} : isDrawn(text) ? {near: 'fade', does: 'is drawn'} : {near: 'pop', does: 'pops in'};
  if (side === 'exit') return kind === 'title' || kind === 'end' ? {near: 'fade', does: 'fades out'} : {near: 'none', does: 'goes at once'};
  if (kind === 'caption' || kind === 'bubble') return {near: 'pop', does: 'pops in'};
  if (kind === 'label') return look.labelFade ? {near: 'rise', does: 'fades up'} : {near: 'none', does: 'is there at once'};
  return kind === 'end' || look.titleFade ? {near: 'fade', does: 'fades in'} : {near: 'none', does: 'is there at once'};
}

const SMALL = 0.16; // of the distances in a video
const [MOVE, REST] = [650, 750]; // ms on the way (slower than in a video) and at rest
const SAMPLES: Partial<Record<Motion, string[]>> = {type: ['A', 'b', 'c'], words: ['A ', 'b ', 'c']};

const Sample: React.FC<{motion: Motion; side: MotionSide}> = ({motion, side}) => {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      setMs(Math.max(0, now - start) % (MOVE + REST));
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const p = side === 'enter' ? Math.min(1, ms / MOVE) : 1 - Math.max(0, ms - REST) / MOVE;
  const parts = SAMPLES[motion];
  if (parts) return <b>{parts.map((part, i) => <span key={part} style={{opacity: Math.max(0, Math.min(1, p * parts.length - i))}}>{part}</span>)}</b>;
  return <b style={movedStyle(movedBy(motion, p, side), SMALL)}>Aa</b>;
};

const Tile: React.FC<{motion?: Motion; near: Motion; side: MotionSide; on: boolean; title?: string; onPress: () => void}> = ({motion, near, side, on, title, onPress}) => {
  const [playing, setPlaying] = useState(false);
  const Icon = motion ? ICONS[motion] : IconMotionAuto;
  return (
    <button type="button" className={`motion-tile ${on ? 'on' : ''}`} aria-pressed={on} title={title} data-motion={motion ?? 'auto'} onClick={onPress}
      onPointerEnter={() => setPlaying(true)} onPointerLeave={() => setPlaying(false)} onFocus={(e) => e.target.matches(':focus-visible') && setPlaying(true)} onBlur={() => setPlaying(false)}>
      <span className="motion-face">{playing && near !== 'none' ? <Sample motion={near} side={side} /> : <Icon size={18} />}</span>
      <span className="preset-name">{motion ? MOTION_NAMES[motion] : 'Auto'}</span>
    </button>
  );
};

type Props = {
  edit: EditDoc;
  text: TextItem;
  update: Update;
  onPlay: (id: string, part: MotionSide | 'shake') => void; // once, on the video
};

export const TextMotion: React.FC<Props> = ({edit, text, update, onPlay}) => {
  if (text.kind === 'popup') return <Section panel="text" title="Animation"><p className="muted small">A popup opens, is clicked and closes by itself.</p></Section>;
  const set = (patch: Partial<TextItem>, part: MotionSide | 'shake') => {
    update((e) => patchText(e, text.id, patch));
    onPlay(text.id, part);
  };
  const side = (key: MotionSide) => {
    const own = ownWay(text, key, lookFor(edit.style));
    const wordless = !movingLines(text, key).some((line) => line.trim());
    return (
      <div className="motion-grid" role="group" aria-label={key === 'enter' ? 'How it comes in' : 'How it goes out'} data-side={key}>
        <Tile near={own.near} side={key} on={!text[key]} title={`${isLaid(text) ? 'By itself' : "The style's own"}: ${text.kind === 'end' ? 'an end card' : `a ${text.kind}`} ${own.does}`} onPress={() => set({[key]: undefined}, key)} />
        {TEXT_MOTIONS.filter((motion) => !wordless || (motion !== 'type' && motion !== 'words')).map((motion) => <Tile key={motion} motion={motion} near={motion} side={key} on={text[key] === motion} onPress={() => set({[key]: motion}, key)} />)}
      </div>
    );
  };
  const onCover = text.kind === 'title' && text.enter && text.enter !== 'none' && textSpan(edit, text)?.from === 0;
  return (
    <>
      {text.kind === 'caption' && <CaptionDrawing edit={edit} text={text} update={update} tab="motion" />}
      <Section panel="text" title="In">
        {side('enter')}
        {onCover ? <p className="muted small">The first frame, often the cover, won't show the title.</p> : null}
      </Section>
      <Section panel="text" title="Out">{side('exit')}</Section>
      <Section panel="text" title="Throughout">
        <Check label="Shake" checked={!!text.shake} onChange={(shake) => set({shake: shake || undefined}, 'shake')} />
        <CopyToOthers what="animation" edit={edit} text={text} update={update} />
      </Section>
    </>
  );
};
