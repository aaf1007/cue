// A look's part shrunk to a tile: its family, weight and case at `size` px, letter spacing scaled with it.
import type React from 'react';

export const mini = (s: React.CSSProperties, size: number, extra?: React.CSSProperties): React.CSSProperties => {
  const f = typeof s.fontSize === 'number' ? s.fontSize : 40;
  const k = size / f;
  return {
    fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontStyle: s.fontStyle, textTransform: s.textTransform,
    fontSize: size, lineHeight: typeof s.lineHeight === 'number' ? Math.max(0.9, s.lineHeight) : 1.12,
    letterSpacing: typeof s.letterSpacing === 'number' ? s.letterSpacing * k : undefined, color: '#fff', ...extra,
  };
};
