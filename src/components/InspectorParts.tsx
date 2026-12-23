// Pieces of the properties panel: number fields, sections that fold (each remembered per browser, per
// panel) and the "Add text" menu.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {TextKind} from '../../shared/types.ts';
import {NumInput} from './NumInput.tsx';
import {IconChevron, IconPlus} from './icons.tsx';

type Slider = {min: number; max: number; step: number};

// A number field, with a slider beside it when `slider` is given (one undo step per drag: the slider's
// release ends the group, as the field's blur does).
export const Num: React.FC<{label: string; field?: string; value: number; step?: number; min?: number; max?: number; slider?: Slider; onChange: (v: number) => void; onBlur?: () => void}> = ({label, field, value, step = 0.05, min, max, slider, onChange, onBlur}) => (
  <label className="field">
    <span>{label}</span>
    {slider ? (
      <span className="slider-row">
        <input type="range" min={slider.min} max={slider.max} step={slider.step} value={Math.min(slider.max, Math.max(slider.min, value))} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onBlur} onKeyUp={onBlur} onBlur={onBlur} aria-label={label} />
        <NumInput field={field} step={step} min={min} max={max} value={value} onValue={(v) => v != null && onChange(v)} onBlur={onBlur} />
      </span>
    ) : (
      <NumInput field={field} step={step} min={min} max={max} value={value} onValue={(v) => v != null && onChange(v)} onBlur={onBlur} />
    )}
  </label>
);

export const Section: React.FC<{panel: string; title: string; children: React.ReactNode; reveal?: React.Ref<() => void>}> = ({panel, title, children, reveal}) => {
  const key = `studio.section.${panel}.${title}`;
  const section = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== '0';
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(key, open ? '0' : '1');
    } catch {}
  };
  React.useImperativeHandle(reveal, () => () => {
    // A jump from another panel temporarily opens the controls without changing the saved preference.
    setOpen(true);
    requestAnimationFrame(() => section.current?.scrollIntoView({block: 'start'}));
  }, []);
  return (
    <section ref={section} className={`insp-sec ${open ? 'open' : ''}`}>
      <button type="button" className="insp-sec-head" aria-expanded={open} onClick={toggle}>
        <IconChevron size={12} />
        {title}
      </button>
      {open ? <div className="insp-sec-body">{children}</div> : null}
    </section>
  );
};

export type AddItem = {kind: TextKind; label: string; title?: string; add: () => void};

// One button that opens the list of text kinds. The items stay in the page while it's closed (hidden). The
// list opens downward, or upward when the panel has no room for it below.
export const AddTextMenu: React.FC<{items: AddItem[]}> = ({items}) => {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return setUp(false);
    const panel = box.current?.closest('.inspector');
    if (!panel || !list.current || !box.current) return;
    const p = panel.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    if (list.current.getBoundingClientRect().bottom > p.bottom && b.top - p.top > p.bottom - b.bottom) setUp(true);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes the menu only: caught before the editor's own Escape (which drops the selection).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  return (
    <div className="add-menu" ref={box}>
      <button type="button" className="add-menu-btn" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>
        <IconPlus size={13} />
        Add text
        <IconChevron size={12} />
      </button>
      <div ref={list} className={`add-menu-list ${open ? 'open' : ''} ${up ? 'up' : ''}`} role="menu">
        {items.map((x) => (
          <button
            key={x.label}
            type="button"
            role="menuitem"
            className={`add-chip k-${x.kind}`}
            title={x.title}
            onClick={() => {
              setOpen(false);
              x.add();
            }}
          >
            {x.label}
          </button>
        ))}
      </div>
    </div>
  );
};
