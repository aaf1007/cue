import React, {useEffect, useState} from 'react';

// The timeline's height, as --tl-h on the page (styles.css reads it for the editor grid and the Claude
// panel). Dragging the timeline's top edge sets it; a double-click goes back to the default. Kept per browser.
const KEY = 'studio.tlHeight';
const setHeight = (px: number | null) => {
  const root = document.documentElement.style;
  if (px == null) root.removeProperty('--tl-h');
  else root.setProperty('--tl-h', `${Math.round(px)}px`);
};

export const TimelineSplitter: React.FC<{target: React.RefObject<HTMLElement | null>}> = ({target}) => {
  const [active, setActive] = useState(false);
  useEffect(() => {
    try {
      const v = Number(localStorage.getItem(KEY));
      if (v > 0) setHeight(v);
    } catch {}
  }, []);

  const begin = (e: React.PointerEvent) => {
    const el = target.current;
    if (e.button || !el) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = el.getBoundingClientRect().height;
    // The same limits as the .edit grid row in styles.css: at least 220 px, and at least 340 px left above.
    const grid = el.parentElement;
    const pad = grid ? parseFloat(getComputedStyle(grid).paddingTop) + parseFloat(getComputedStyle(grid).paddingBottom) : 0;
    const max = (grid ? grid.clientHeight - pad : window.innerHeight) - 340;
    setActive(true);
    let moved = false;
    const follow = (ev: PointerEvent) => {
      moved = true;
      setHeight(Math.max(220, Math.min(max, h0 + y0 - ev.clientY)));
    };
    const finish = () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setActive(false);
      if (!moved) return; // a click: nothing to keep
      try {
        localStorage.setItem(KEY, String(Math.round(el.getBoundingClientRect().height)));
      } catch {}
    };
    window.addEventListener('pointermove', follow);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const reset = () => {
    setHeight(null);
    try {
      localStorage.removeItem(KEY);
    } catch {}
  };

  return <div className={`tl-resize ${active ? 'on' : ''}`} onPointerDown={begin} onDoubleClick={reset} title="Drag to resize the timeline · double-click for the default size" />;
};
