// Draws a shot's effects: its picture as effectLook.ts moves and colours it, and what lies on top.
import React, {useLayoutEffect, useRef} from 'react';
import {AbsoluteFill, random} from 'remotion';
import {amountOf} from '../shared/effects.ts';
import type {ClipEffects, OverType} from '../shared/types.ts';
import {effectLook} from './effectLook.ts';

type At = {frame: number; frames: number; fps: number; seed: string; width: number; height: number}; // width and height: of the picture as drawn
type Over = React.FC<At & {k: number}>; // k: how strong, 0 to 1

const HIDE: React.CSSProperties = {pointerEvents: 'none'};

// Grey specks, new ones every frame. Drawn at a quarter of the video's size, so each is four pixels wide in it.
const Grain: Over = ({frame, seed, width, height, k}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const across = Math.max(1, Math.min(270, Math.round(width / 2)));
  const down = Math.max(1, Math.round((across * height) / width));
  useLayoutEffect(() => {
    const paint = canvas.current?.getContext('2d');
    if (!paint) return;
    const image = paint.createImageData(across, down);
    const specks = new Uint32Array(image.data.buffer);
    let roll = Math.floor(random(`${seed}grain${frame}`) * 2 ** 32) | 1;
    for (let i = 0; i < specks.length; i++) {
      roll ^= roll << 13;
      roll ^= roll >>> 17;
      roll ^= roll << 5;
      const grey = roll & 255;
      specks[i] = 0xff000000 | (grey << 16) | (grey << 8) | grey;
    }
    paint.putImageData(image, 0, 0);
  }, [across, down, frame, seed]);
  return <canvas ref={canvas} width={across} height={down} style={{...HIDE, position: 'absolute', inset: 0, width: '100%', height: '100%', mixBlendMode: 'overlay', opacity: 0.42 * k}} />;
};

// Specks and now and then a scratch, for two frames each.
const Dust: Over = ({frame, seed, width, height, k}) => {
  const step = Math.floor(frame / 2);
  const roll = (name: string): number => random(`${seed}dust${step}${name}`);
  const tall = (1080 * height) / width;
  const specks = Array.from({length: Math.floor(roll('n') * 9)}, (_, i) => (
    <ellipse key={i} cx={roll('x' + i) * 1080} cy={roll('y' + i) * tall} rx={2 + roll('w' + i) ** 3 * 16} ry={2 + roll('h' + i) ** 3 * 9} transform={`rotate(${roll('r' + i) * 180} ${roll('x' + i) * 1080} ${roll('y' + i) * tall})`} />
  ));
  const x = 60 + roll('sx') * 960;
  return (
    <svg viewBox={`0 0 1080 ${tall}`} preserveAspectRatio="none" style={{...HIDE, position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.75 * k}} fill="#f4ead8" stroke="none">
      {specks}
      {roll('s') > 0.72 ? <rect x={x} y={roll('sy') * tall * 0.5} width={2.5} height={tall * (0.3 + roll('sh') * 0.7)} opacity={0.5} /> : null}
      {roll('hair') > 0.86 ? <path d={`M${x} ${tall * 0.4}q${roll('a') * 90} ${roll('b') * 60} ${40 + roll('c') * 60} ${roll('d') * 130}`} fill="none" stroke="#f4ead8" strokeWidth={3} /> : null}
    </svg>
  );
};

const LightLeak: Over = ({frame, fps, seed, k}) => {
  const t = frame / fps;
  const from = random(seed + 'leak');
  const sway = (hz: number, by: number): number => Math.sin(2 * Math.PI * (hz * t + from + by));
  const spot = (x: number, y: number, size: number, inner: string, outer: string): string => `radial-gradient(${size}% ${size * 0.8}% at ${x.toFixed(2)}% ${y.toFixed(2)}%, ${inner}, ${outer} 45%, transparent 76%)`;
  return (
    <AbsoluteFill
      style={{
        ...HIDE, mixBlendMode: 'screen', opacity: (0.78 + 0.22 * sway(0.31, 0.2)) * k,
        background: [
          spot(103 + 9 * sway(0.13, 0), 22 + 14 * sway(0.09, 0.4), 74, 'rgba(255, 148, 54, 0.95)', 'rgba(255, 66, 62, 0.5)'),
          spot(-6 + 8 * sway(0.11, 0.6), 84 + 9 * sway(0.07, 0.1), 58, 'rgba(255, 92, 120, 0.7)', 'rgba(170, 60, 200, 0.3)'),
        ].join(', '),
      }}
    />
  );
};

const Vignette: Over = ({k}) => <AbsoluteFill style={{...HIDE, background: `radial-gradient(ellipse at center, transparent 42%, rgba(0, 0, 0, ${0.34 * k}) 72%, rgba(0, 0, 0, ${0.82 * k}) 108%)`}} />;

const ScanLines: Over = ({frame, fps, width, k}) => {
  const line = Math.max(1, width / 360);
  const at = (((frame / fps) * 26) % 130) - 15; // the bright band that rolls down
  return (
    <AbsoluteFill
      style={{
        ...HIDE, opacity: k,
        background: `linear-gradient(transparent ${at - 7}%, rgba(255, 255, 255, 0.1) ${at}%, transparent ${at + 1.5}%), repeating-linear-gradient(rgba(0, 0, 0, 0.34) 0 ${line}px, transparent ${line}px ${2 * line}px)`,
      }}
    />
  );
};

const Camcorder: Over = ({frame, fps, width, height, k}) => {
  const tall = (1080 * height) / width;
  const [left, right, top, bottom] = [70, 1010, tall * 0.13, tall * 0.8];
  const seconds = Math.floor(frame / fps);
  const two = (n: number): string => String(n).padStart(2, '0');
  const corner = (x: number, y: number, across: number, down: number): string => `M${x + 70 * across} ${y}H${x}V${y + 70 * down}`;
  const words: React.CSSProperties = {fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 40, fontWeight: 600, letterSpacing: 1};
  return (
    <svg viewBox={`0 0 1080 ${tall}`} style={{...HIDE, position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: k, filter: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45))'}} fill="#fff">
      <path d={[corner(left, top, 1, 1), corner(right, top, -1, 1), corner(left, bottom, 1, -1), corner(right, bottom, -1, -1)].join('')} fill="none" stroke="#fff" strokeWidth={5} />
      {frame % (2 * fps) < fps * 1.4 ? <circle cx={left + 52} cy={top + 60} r={13} fill="#ff3b30" /> : null}
      <text x={left + 80} y={top + 74} style={words}>REC</text>
      <g transform={`translate(${right - 128} ${top + 42})`}>
        <rect width={76} height={36} rx={6} fill="none" stroke="#fff" strokeWidth={4} />
        <rect x={80} y={11} width={6} height={14} rx={2} />
        {[8, 29, 50].map((x) => <rect key={x} x={x} y={8} width={17} height={20} />)}
      </g>
      <text x={left + 40} y={bottom - 42} style={words}>{two(Math.floor(seconds / 60))}:{two(seconds % 60)}:{two(Math.floor(frame % fps))}</text>
      <path d={`M540 ${tall / 2 - 26}v52M514 ${tall / 2}h52`} stroke="#fff" strokeWidth={3} opacity={0.75} />
    </svg>
  );
};

const Bars: Over = ({k}) => (
  <>
    {(['top', 'bottom'] as const).map((side) => <div key={side} style={{...HIDE, position: 'absolute', left: 0, right: 0, [side]: 0, height: `${12 * k}%`, background: '#000'}} />)}
  </>
);

const Round: Over = ({width, k}) => (
  <div style={{...HIDE, position: 'absolute', inset: width * 0.035 * k, borderRadius: width * 0.075 * k, boxShadow: `0 0 0 ${width}px #000`}} />
);

const OVERS: Record<OverType, Over> = {grain: Grain, dust: Dust, 'light-leak': LightLeak, vignette: Vignette, scanlines: ScanLines, camcorder: Camcorder, bars: Bars, round: Round};

// A picture under its effects, or as it is without any. It wraps the picture either way, so an effect that is added or
// taken off never loads the video again. What lies on top stays inside the picture's own frame, also as a transition
// moves it.
export const EffectLayer: React.FC<At & {effects?: ClipEffects; children: React.ReactNode}> = ({effects, children, ...at}) => {
  const look = effects && effectLook(effects, at.frame, at.frames, at.fps, at.seed);
  return (
    <AbsoluteFill style={effects ? {overflow: 'hidden', isolation: 'isolate'} : undefined}>
      <AbsoluteFill style={look?.picture}>{children}</AbsoluteFill>
      {look?.tint.map(({background, blend, opacity}, i) => <AbsoluteFill key={i} style={{...HIDE, background, mixBlendMode: blend, opacity}} />)}
      {effects?.over?.map((one) => {
        const Top = OVERS[one.type];
        return <Top key={one.type} {...at} k={amountOf(one)} />;
      })}
    </AbsoluteFill>
  );
};
