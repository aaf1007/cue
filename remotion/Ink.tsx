import React, {useMemo} from 'react';
import type {InkStroke} from '../shared/freehand.ts';

// Round the joins through successive midpoints. The pen, replay and export all
// use this same path, including the last sample when the pointer lifts.
function trace({points, width}: InkStroke): {path: string; length: number} {
  let path = 'M' + points[0].join(' ');
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    const [px, py] = points[i - 1];
    length += Math.hypot(x - px, y - py);
    const next = points[i + 1];
    path += next ? `Q${x} ${y} ${(x + next[0]) / 2} ${(y + next[1]) / 2}` : `L${x} ${y}`;
  }
  return {path, length: Math.max(length, width)};
}

type Props = {strokes: InkStroke[]; progress?: number};

export const Ink = React.memo(function Ink({strokes, progress = 1}: Props): React.ReactElement {
  const lines = useMemo(() => strokes.map(trace), [strokes]);
  let remaining = progress * lines.reduce((sum, line) => sum + line.length, 0);
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    {lines.map(({path, length}, i) => {
      const amount = remaining / length;
      remaining -= length;
      if (amount <= 0) return null;
      const {width, color, points} = strokes[i];
      if (points.length === 1) return <circle key={i} data-ink-stroke={i} cx={points[0][0]} cy={points[0][1]} r={width / 2} fill={color} />;
      return <path key={i} data-ink-stroke={i} d={path} stroke={color} strokeWidth={width}
        {...(amount < 1 ? {pathLength: 1, strokeDasharray: 1, strokeDashoffset: 1 - amount} : {})} />;
    })}
  </g>;
});
