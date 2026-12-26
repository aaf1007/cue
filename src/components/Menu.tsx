// A button and the small card it opens. The card is in the browser's top layer, so nothing cuts it off, beside its
// button and inside the window. A press outside closes it, and so does Escape, before the editor's own Escape sees it.
import React, {useLayoutEffect, useRef, useState} from 'react';

type CardProps = {
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  className?: string;
  align?: 'start' | 'end';
  onClose: () => void;
  children: React.ReactNode;
};

export const Card: React.FC<CardProps> = ({anchor, label, className = '', align = 'start', onClose, children}) => {
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const el = card.current!;
    el.showPopover();
    const place = (): void => {
      const from = anchor.current?.getBoundingClientRect();
      if (!from) return;
      const {width, height} = el.getBoundingClientRect();
      const left = align === 'end' ? from.right - width : from.left;
      const below = from.bottom + 6;
      const top = below + height <= innerHeight - 8 || from.top - height - 6 < 8 ? below : from.top - height - 6;
      el.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
      el.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    const away = (e: PointerEvent): void => {
      const target = e.target as Node;
      if (!el.contains(target) && !anchor.current?.contains(target)) close.current();
    };
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.stopPropagation();
      if (el.contains(document.activeElement)) anchor.current?.focus();
      close.current();
    };
    window.addEventListener('resize', place);
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      resized.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [anchor, align]);
  return <div ref={card} popover="manual" className={`card ${className}`} role="group" aria-label={label}>{children}</div>;
};

type MenuProps = {
  label: string; // the card's name, and the button's where it shows no words of its own
  name?: string; // the button's, where it does
  title?: string;
  button: React.ReactNode;
  className?: string; // the button's
  card?: string; // the card's
  align?: 'start' | 'end';
  disabled?: boolean;
  children: (close: () => void) => React.ReactNode;
};

export const Menu: React.FC<MenuProps> = ({label, name = label, title = label, button, className, card, align, disabled, children}) => {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  const close = (): void => setOpen(false);
  // From the keyboard, the card's first control takes the focus.
  useLayoutEffect(() => {
    if (open && byKey.current) trigger.current?.nextElementSibling?.querySelector<HTMLElement>('button, input, select, a')?.focus();
  }, [open]);
  return (
    <>
      <button ref={trigger} type="button" className={`${className ?? ''} ${open ? 'open' : ''}`} aria-label={name} title={title} aria-expanded={open} disabled={disabled}
        onClick={(e) => {
          byKey.current = !e.detail;
          setOpen(!open);
        }}>{button}</button>
      {open ? <Card anchor={trigger} label={label} className={card} align={align} onClose={close}>{children(close)}</Card> : null}
    </>
  );
};
