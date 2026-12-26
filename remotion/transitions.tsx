// Draws what transitionLook.ts says of a moment: each shot's picture as it is moved, blurred or cut then, and the light over both.
import React, {useId} from 'react';
import {AbsoluteFill} from 'remotion';
import type {Layer, Over} from './transitionLook.ts';

function layerStyle(layer: Layer, width: number, smear: string): React.CSSProperties {
  const {opacity, x = 0, y = 0, scale = 1, turn = 0, soft = 0, clip, mask} = layer;
  const moves = [
    x || y ? `translate(${x * 100}%, ${y * 100}%)` : '',
    turn ? `rotate(${turn}deg)` : '',
    scale !== 1 ? `scale(${scale})` : '',
  ].filter(Boolean).join(' ');
  const filter = layer.smear ? `url("#${smear}")` : soft ? `blur(${soft * width}px)` : '';
  return {
    ...(opacity !== undefined ? {opacity} : {}),
    ...(moves ? {transform: moves} : {}),
    ...(filter ? {filter} : {}),
    ...(clip ? {clipPath: clip} : {}),
    ...(mask ? {maskImage: mask} : {}),
  };
}

// One shot's picture under a transition, or as it is without a layer. It wraps the picture either way, so a transition
// that is added, changed or over never loads the video again.
export const TransitionLayer: React.FC<{layer?: Layer | null; width: number; children: React.ReactNode}> = ({layer, width, children}) => {
  const smear = `smear${useId().replace(/\W/g, '')}`;
  return (
    <AbsoluteFill style={layer ? layerStyle(layer, width, smear) : undefined}>
      {children}
      {layer?.smear ? (
        <svg width={0} height={0} style={{position: 'absolute'}}>
          <filter id={smear} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation={layer.smear.map((part) => part * width).join(' ')} />
          </filter>
        </svg>
      ) : null}
    </AbsoluteFill>
  );
};

export const TransitionLight: React.FC<{over?: Over}> = ({over}) =>
  over && over.opacity > 0 ? <AbsoluteFill style={{background: over.background, opacity: over.opacity, mixBlendMode: over.blend}} /> : null;
