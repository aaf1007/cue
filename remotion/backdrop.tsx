// Draws a shot with something behind its person. The matte is a video as long as the recording, white where the person is and
// black elsewhere. The picture is two layers added up: what is behind times (1 - matte), and the recording times the matte.
// Both come from blend modes, so the person keeps the recording's own pixels, at its full size.
import React from 'react';
import {AbsoluteFill} from 'remotion';
import {BACKDROP_COLOR} from '../shared/backdrop.ts';
import type {Backdrop} from '../shared/types.ts';
import {ShotVideo} from './shotVideo.tsx';

type Video = Omit<React.ComponentProps<typeof ShotVideo>, 'src' | 'style' | 'muted'>; // which moment of it

// A decoded matte's white can be a few levels short of white, which would darken the person: this brings it there.
const SURE = 'contrast(1.06)';

const roomStyle = ({type, amount = 1}: Backdrop): React.CSSProperties => {
  if (type === 'blur') return {filter: `blur(${(4 + 30 * amount).toFixed(2)}px)`, scale: '1.06'}; // larger, so its soft edge stays out of sight
  if (type === 'grey') return {filter: `grayscale(${amount})`};
  return type === 'dark' ? {filter: `brightness(${(1 - 0.85 * amount).toFixed(3)})`} : {};
};

// room: the recording with its sound. person and matte: how to play them silently. children: between the room and the person.
export const PersonLayers: React.FC<{room: React.ReactNode; backdrop?: Backdrop; person: string; matte: string; video: Video; style: React.CSSProperties; children?: React.ReactNode}> = ({room, backdrop, person, matte, video, style, children}) => (
  <AbsoluteFill style={{isolation: 'isolate', backgroundColor: 'black'}}>
    <AbsoluteFill style={{isolation: 'isolate'}}>
      <AbsoluteFill style={backdrop && roomStyle(backdrop)}>{room}</AbsoluteFill>
      {backdrop?.type === 'color' ? <AbsoluteFill style={{backgroundColor: backdrop.color ?? BACKDROP_COLOR}} /> : null}
      {children}
      <ShotVideo {...video} src={matte} muted style={{...style, position: 'absolute', inset: 0, filter: SURE + ' invert(1)', mixBlendMode: 'multiply'}} />
    </AbsoluteFill>
    <AbsoluteFill style={{isolation: 'isolate', mixBlendMode: 'plus-lighter'}}>
      <ShotVideo {...video} src={person} muted style={style} />
      <ShotVideo {...video} src={matte} muted style={{...style, position: 'absolute', inset: 0, filter: SURE, mixBlendMode: 'multiply'}} />
    </AbsoluteFill>
  </AbsoluteFill>
);
