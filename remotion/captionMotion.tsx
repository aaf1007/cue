import React, {useLayoutEffect, useRef, useState} from 'react';
import {getRemotionEnvironment, useDelayRender} from 'remotion';
import {MotionError} from '../shared/motionDesign.ts';
import type {ResolvedMotion} from '../shared/originalMotion.ts';
import {linePath, MOVES, strokeAt, type LineBox} from './textMotion.ts';

// Read only glyph runs, never the containing span (which may include spaces, the
// next word, or another line). A reveal can split one word across several nodes.
function measureLines(part: HTMLElement, words: ResolvedMotion['words']): LineBox[] {
  const host = part.parentElement!;
  const transform = host.style.transform;
  host.style.transform = 'none'; // the local drawing will inherit the same pop, spin or shake
  try {
    const origin = part.getBoundingClientRect();
    const scale = origin.width / parseFloat(getComputedStyle(part).width);
    if (!Number.isFinite(scale) || scale <= 0) return [];
    const tree = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const lines: LineBox[] = [];
    let offset = 0;
    let index = 0;
    for (let node = tree.nextNode(); node && index < words.length; node = tree.nextNode()) {
      const end = offset + node.textContent!.length;
      while (index < words.length && words[index].start < end) {
        const word = words[index];
        range.setStart(node, Math.max(0, word.start - offset));
        range.setEnd(node, Math.min(end, word.end) - offset);
        for (const r of range.getClientRects()) {
          if (!r.width || !r.height) continue;
          const x = (r.left - origin.left) / scale;
          const y = (r.top - origin.top) / scale;
          const width = r.width / scale;
          const height = r.height / scale;
          // Different fonts can share a baseline without sharing the top of their line.
          const row = lines.find(line => Math.abs(line.y + line.height / 2 - y - height / 2) < Math.max(line.height, height) / 2);
          if (row) {
            const right = Math.max(row.x + row.width, x + width);
            const bottom = Math.max(row.y + row.height, y + height);
            row.x = Math.min(row.x, x);
            row.y = Math.min(row.y, y);
            row.width = right - row.x;
            row.height = bottom - row.y;
          } else {
            if (lines.length === words.length) return [];
            lines.push({x, y, width, height});
          }
        }
        if (word.end > end) break;
        index++;
      }
      offset = end;
    }
    return index === words.length ? lines : [];
  } finally {
    host.style.transform = transform;
  }
}

type Props = {
  drawing: ResolvedMotion;
  progress: number;
  movement: React.CSSProperties;
  style: React.CSSProperties;
  children: React.ReactNode;
};

export const DrawnCaption: React.FC<Props> = ({drawing, progress, movement, style, children}) => {
  const part = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<LineBox[] | null>(null);
  const {delayRender, continueRender} = useDelayRender();
  const pending = useRef<number | null>(null);

  useLayoutEffect(() => {
    const element = part.current!;
    let mounted = true;
    const measure = (): void => {
      if (mounted) setLines(measureLines(element, drawing.words));
    };
    const observer = new ResizeObserver(measure);
    const ready = (): void => {
      if (!mounted) return;
      measure();
      observer.observe(element);
      document.fonts.addEventListener('loadingdone', measure);
    };
    if (document.fonts.status === 'loaded') ready();
    else {
      pending.current = delayRender('Measuring caption motion after font loading', {timeoutInMilliseconds: 10000});
      void document.fonts.ready.then(ready);
    }
    return () => {
      mounted = false;
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', measure);
      if (pending.current !== null) continueRender(pending.current);
      pending.current = null;
    };
  }, [drawing, delayRender, continueRender]);

  // Release the frame only once React has committed its measured paths.
  useLayoutEffect(() => {
    if (lines && pending.current !== null) {
      continueRender(pending.current);
      pending.current = null;
    }
  }, [lines, continueRender]);

  if (lines?.length === 0 && getRemotionEnvironment().isRendering) {
    throw new MotionError('Could not measure the motion words. Select a shorter phrase or adjust the caption width.');
  }
  return (
    <div {...MOVES} style={{position: 'relative', maxWidth: style.maxWidth, ...movement}}>
      <div ref={part} data-text-part="text" style={style}>{children}</div>
      <svg data-caption-motion="" aria-hidden="true" width="100%" height="100%"
        style={{position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible'}}
        fill="none" strokeLinecap="round" strokeLinejoin="round">
        {drawing.design.layers.map((layer, i) => {
          const {draw, x, y, opacity} = strokeAt(layer, progress);
          return lines?.map((box, j) => (
            <path key={i + '-' + j} d={linePath(layer.path, box)} stroke={layer.color} strokeWidth={layer.width}
              transform={`translate(${x * box.width} ${y * box.height})`} opacity={draw ? opacity : 0}
              pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - draw} />
          ));
        })}
      </svg>
    </div>
  );
};
