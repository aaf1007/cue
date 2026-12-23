// Pieces of the properties panel: number fields, switches, the pad that places something in the frame, sections that
// fold (each remembered per browser, per panel) and the "Add text" menu.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {clipAtFrame} from '../../shared/timing.ts';
import type {EditDoc, TextKind} from '../../shared/types.ts';
import {NumInput} from './NumInput.tsx';
import {IconChevron, IconPlus} from './icons.tsx';

type NumProps<T> = {
  label: string;
  unit?: string;
  field?: string;
  value: T;
  placeholder?: string;
  step?: number;
  min?: number;
  max?: number;
  slider?: {min: number; max: number; step: number; rest?: number}; // rest: where it sits without a value
  disabled?: boolean;
  onChange: (v: T) => void;
  onBlur?: () => void;
};

// A number that may be unset: empty, it shows its placeholder. With `slider` its whole field is a slider under the
// number (one undo step per drag: the slider's release ends the group, as the number's blur does).
export const OptNum: React.FC<NumProps<number | undefined>> = ({label, unit, field, value, placeholder, step = 0.05, min, max, slider, disabled, onChange, onBlur}) => {
  const at = slider ? Math.min(slider.max, Math.max(slider.min, value ?? slider.rest ?? slider.min)) : 0;
  return (
    <label className="field">
      <span>{label}</span>
      <span className={slider ? 'num slid' : 'num'}>
        {slider ? (
          <input type="range" min={slider.min} max={slider.max} step={slider.step} value={at} disabled={disabled} style={{'--at': (at - slider.min) / (slider.max - slider.min)} as React.CSSProperties}
            onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onBlur} onKeyUp={onBlur} onBlur={onBlur} aria-label={label} />
        ) : null}
        <NumInput field={field} label={slider && label} step={step} min={min} max={max} value={value} placeholder={placeholder} disabled={disabled} onValue={onChange} onBlur={onBlur} />
        {unit && (value != null || Number(placeholder) >= 0) ? <i className="unit">{unit}</i> : null}
      </span>
    </label>
  );
};
export const Num: React.FC<NumProps<number>> = ({onChange, ...rest}) => <OptNum {...rest} onChange={(v) => v != null && onChange(v)} />;

export const Check: React.FC<{label: string; checked: boolean; onChange: (checked: boolean) => void}> = ({label, checked, onChange}) => (
  <label className="field check">
    <span>{label}</span>
    <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
  </label>
);

// Whether a text or a sound is stuck to a clip, and to which. Switched on, it takes the clip at the first of the frames `at`
// that has one.
export const StickTo: React.FC<{edit: EditDoc; clip?: string; missing: boolean; at: number[]; onChange: (clip: string | null) => void}> = ({edit, clip, missing, at, onChange}) => (
  <>
    <Check label="Stick to clip" checked={!!clip} onChange={(stick) => {
      if (!stick) return onChange(null);
      const found = at.map((frame) => clipAtFrame(edit, frame)).find(Boolean);
      if (found) onChange(found.clip.id);
    }} />
    {clip ? (
      <select className="insp-clip" aria-label="The clip it sticks to" value={clip} onChange={(e) => onChange(e.target.value)}>
        {missing ? <option value={clip}>{clip} (missing)</option> : null}
        {edit.clips.map((c, i) => <option key={c.id} value={c.id}>{i + 1} · {c.src.replace(/^raw\//, '')}</option>)}
      </select>
    ) : null}
  </>
);

// The frame in small, with a handle on the point x, y of it (0 to 1). The fields beside it do the same by keyboard.
export const Pad: React.FC<{x: number; y: number; disabled?: boolean; title?: string; onMove: (x: number, y: number) => void; onDone: () => void}> = ({x, y, disabled, title, onMove, onDone}) => {
  const handle = useRef<HTMLSpanElement>(null);
  const begin = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || e.ctrlKey) return;
    e.preventDefault();
    const pad = e.currentTarget;
    const size = handle.current!.offsetWidth; // the handle stays inside the pad
    const box = pad.getBoundingClientRect();
    const grabbed = handle.current!.contains(e.target as Node);
    const x0 = e.clientX;
    const y0 = e.clientY;
    const from = grabbed ? {x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y))} : {x: (x0 - box.left - size / 2) / (box.width - size), y: (y0 - box.top - size / 2) / (box.height - size)};
    const put = (ev: {clientX: number; clientY: number}) => {
      const place = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
      onMove(place(from.x + (ev.clientX - x0) / (box.width - size)), place(from.y + (ev.clientY - y0) / (box.height - size)));
    };
    let moved = !grabbed; // a press beside the handle takes it there; a press on it only starts a drag
    if (moved) put(e);
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      moved = true;
      put(ev);
    };
    const end = () => {
      pad.removeEventListener('pointermove', move);
      pad.removeEventListener('lostpointercapture', end);
      if (moved) onDone();
    };
    pad.setPointerCapture(e.pointerId);
    pad.addEventListener('pointermove', move);
    pad.addEventListener('lostpointercapture', end); // released or cancelled
  };
  const at = (v: number) => Math.min(1, Math.max(0, v));
  return (
    <div className={`pad ${disabled ? 'off' : ''}`} aria-hidden="true" title={title} onPointerDown={begin}>
      <span ref={handle} className="pad-handle" style={{'--x': at(x), '--y': at(y)} as React.CSSProperties} />
    </div>
  );
};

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
        <span>{title}</span>
        <IconChevron />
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
        <IconPlus />
        Add text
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
