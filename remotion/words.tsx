// A line's words: plain, coming on one after another, or keeping up with what is said.
import React from 'react';
import {graphemes, pieces, unitsOf} from '../shared/motion.ts';
import type {Reveal} from './textMotion.ts';

// *starred* words switch to the look's highlight style (or the text's highlight colour). `chars`
// shows only the first characters (the typed-on sub).
export const Rich: React.FC<{text: string; style: React.CSSProperties; chars?: number}> = ({text, style, chars = Infinity}) => {
  let left = chars;
  return (
    <>
      {pieces(text).map(({words, starred}, i) => {
        const g = graphemes(words);
        const shown = left >= g.length ? words : g.slice(0, Math.max(0, left)).join('');
        left -= g.length;
        if (!shown) return null;
        return starred ? <span key={i} style={style}>{shown}</span> : <React.Fragment key={i}>{shown}</React.Fragment>;
      })}
    </>
  );
};

// The same words, coming on one after another. The ones still to come keep their place, so no line moves or breaks
// elsewhere when they do.
export const Revealed: React.FC<{text: string; style: React.CSSProperties; reveal: Reveal}> = ({text, style, reveal: {by, shown}}) => {
  let left = shown;
  return (
    <>
      {pieces(text).map(({words, starred}, i) => {
        const units = unitsOf(words, by);
        const whole = Math.max(0, Math.min(units.length, Math.floor(left)));
        const part = by === 'words' && whole < units.length ? Math.max(0, left - whole) : 0; // a word fades on
        left -= units.length;
        const next = whole + (part > 0 ? 1 : 0);
        const drawn = (
          <>
            {units.length ? units.slice(0, whole).join('') : words}
            {part > 0 ? <span style={{opacity: part}}>{units[whole]}</span> : null}
            {next < units.length ? <span style={{opacity: 0}}>{units.slice(next).join('')}</span> : null}
          </>
        );
        return starred ? <span key={i} style={style}>{drawn}</span> : <React.Fragment key={i}>{drawn}</React.Fragment>;
      })}
    </>
  );
};

// The same words, with the one being said in the highlight's colour.
export const Followed: React.FC<{text: string; style: React.CSSProperties; said: number}> = ({text, style, said}) => {
  let left = said;
  return (
    <>
      {pieces(text).map(({words, starred}, i) => {
        const units = unitsOf(words, 'words');
        return (
          <span key={i} style={starred ? style : undefined}>
            {units.length ? units.map((word, j) => <span key={j} style={--left === 0 ? {color: style.color} : undefined}>{word}</span>) : words}
          </span>
        );
      })}
    </>
  );
};
