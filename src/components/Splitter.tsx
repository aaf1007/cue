import React, {useEffect, useState} from 'react';

// The timeline's height, as --tl-h on the page (styles.css reads it for the editor grid). Dragging the timeline's top
// edge sets it; a double-click goes back to the default. Kept per browser.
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
    setActive(true);
    let moved = false;
    const follow = (ev: PointerEvent) => {
      moved = true;
      setHeight(h0 + y0 - ev.clientY);
    };
    const finish = () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setActive(false);
      if (!moved) return; // a click: nothing to keep
      // The grid clamps the height for the current layout. Keep the visible size even after a window resize.
      const height = Math.round(el.getBoundingClientRect().height);
      setHeight(height);
      try { localStorage.setItem(KEY, String(height)); } catch {}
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
