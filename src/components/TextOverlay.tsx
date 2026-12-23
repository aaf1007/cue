// Outlines, handles and guides over the Player, in the composition's 1080x1920 units. Pointer deltas,
// outline widths and handle sizes are divided by the Player's scale, so they are screen pixels.
// While the video plays nothing is drawn or measured.
import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {AbsoluteFill, useCurrentFrame, useCurrentScale} from 'remotion';
import {isWhole, lookFor, placementOf} from '../../remotion/styles.ts';
import {isLaid} from '../../shared/cards.ts';
import {clipAtFrame, patchText} from '../../shared/texts.ts';
import type {EditDoc, TextAlign, TextItem} from '../../shared/types.ts';
import {GUIDE, OUTLINE, useCanvasUI, type Box, type TextPart} from './canvasUI.ts';
import {InlineTextEditor} from './InlineTextEditor.tsx';
import {releaseFocus} from '../util.ts';

const SNAP_IN = 8; // screen px: snapping engages
const SNAP_OUT = 14; // screen px: and lets go
const HANDLE = 7; // screen px
const HANDLE_HIT = 18; // screen px
const GRAB = 6; // screen px around a text that still counts as on it
const round4 = (v: number) => Math.round(v * 10000) / 10000;

// How a card or picture is turned, in degrees. Its box is measured, and drawn over, as if it weren't.
const turnOf = (t?: TextItem): number => (t && isLaid(t) ? t.turn ?? 0 : 0);
const middle = (r: Box) => ({x: r.x + r.width / 2, y: r.y + r.height / 2});
// A point of the video as it lies on a box that is turned.
function onBox(p: {x: number; y: number}, r: Box, turn: number): {x: number; y: number} {
  if (!turn) return p;
  const c = middle(r);
  const [sin, cos] = [Math.sin((-turn * Math.PI) / 180), Math.cos((-turn * Math.PI) / 180)];
  return {x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin, y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos};
}

// Texts are measured where they come to rest, whatever moment of their way in or out is on screen: what is
// dragged, snapped and saved is that place. (Its animation is only a transform on [data-text-moves], and a turn one on
// [data-text-turn].)
function atRest<T>(host: HTMLElement, measure: () => T): T {
  const moving = [...host.querySelectorAll<HTMLElement>('[data-text-moves], [data-text-turn]')].map((el) => ({el, transform: el.style.transform}));
  for (const {el} of moving) el.style.transform = 'none';
  try {
    return measure();
  } finally {
    for (const {el, transform} of moving) el.style.transform = transform;
  }
}
export const measureTexts = (root: HTMLElement, edit: EditDoc): Map<string, Box> => atRest(root.parentElement!, () => measureDrawn(root, edit));

// Where each drawn text's glyphs are, in composition px: the union of its lines (a Range over each
// [data-text-part]), since every text sits in a full-frame box. A bubble's box is its own div, and a
// popup's, a card's or a picture's is [data-text-box].
function measureDrawn(root: HTMLElement, edit: EditDoc): Map<string, Box> {
  const host = root.parentElement!;
  const o = root.getBoundingClientRect();
  const s = o.width / edit.width;
  const kinds = new Map(edit.texts.map((t) => [t.id, t.kind]));
  const out = new Map<string, Box>();
  for (const el of host.querySelectorAll<HTMLElement>('[data-text-id]')) {
    if (root.contains(el)) continue;
    const id = el.dataset.textId!;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (r: DOMRect) => {
      if (r.width <= 0 || r.height <= 0) return;
      x0 = Math.min(x0, r.left);
      y0 = Math.min(y0, r.top);
      x1 = Math.max(x1, r.right);
      y1 = Math.max(y1, r.bottom);
    };
    const box = el.querySelector<HTMLElement>('[data-text-box]');
    if (box) add(box.getBoundingClientRect());
    else for (const part of el.querySelectorAll<HTMLElement>('[data-text-part]')) {
      if (kinds.get(id) === 'bubble') add(part.getBoundingClientRect());
      else {
        const range = document.createRange();
        range.selectNodeContents(part);
        for (const r of range.getClientRects()) add(r);
      }
    }
    if (x1 > x0) out.set(id, {x: (x0 - o.left) / s, y: (y0 - o.top) / s, width: (x1 - x0) / s, height: (y1 - y0) / s});
  }
  return out;
}

// A drawn text's block, in composition px: the union of its lines' boxes (each line is a block as wide
// as the text's block, or is the block). Changing align keeps this box where it is. Null when the text
// isn't drawn at the playhead.
export function measureBlock(id: string, edit: EditDoc): Box | null {
  const root = document.querySelector<HTMLElement>('[data-overlay]');
  const host = root?.parentElement;
  if (!root || !host) return null;
  const o = root.getBoundingClientRect();
  const s = o.width / edit.width;
  const el = [...host.querySelectorAll<HTMLElement>('[data-text-id]')].find((e) => e.dataset.textId === id && !root.contains(e));
  if (!el || !s) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const box = el.querySelector<HTMLElement>('[data-text-box]');
  atRest(host, () => {
    for (const part of box ? [box] : el.querySelectorAll<HTMLElement>('[data-text-part]')) {
      const r = part.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      x0 = Math.min(x0, r.left);
      y0 = Math.min(y0, r.top);
      x1 = Math.max(x1, r.right);
      y1 = Math.max(y1, r.bottom);
    }
  });
  return x1 > x0 ? {x: (x0 - o.left) / s, y: (y0 - o.top) / s, width: (x1 - x0) / s, height: (y1 - y0) / s} : null;
}

// Whether a point is on a text's box, or within `pad` of it.
function isOn(t: TextItem, r: Box | undefined, at: {x: number; y: number}, pad: number): boolean {
  if (!r) return false;
  const p = onBox(at, r, turnOf(t));
  return p.x >= r.x - pad && p.x <= r.x + r.width + pad && p.y >= r.y - pad && p.y <= r.y + r.height + pad;
}

const same = (a: Map<string, Box>, b: Map<string, Box>) =>
  a.size === b.size && [...a].every(([k, r]) => {
    const q = b.get(k);
    return !!q && Math.abs(q.x - r.x) < 0.01 && Math.abs(q.y - r.y) < 0.01 && Math.abs(q.width - r.width) < 0.01 && Math.abs(q.height - r.height) < 0.01;
  });

// Move a value so one of `features` (+ d) lands on a target. The nearest target within SNAP_IN wins;
// a target already held is kept until SNAP_OUT, unless another one is nearer.
function snap1D(d: number, features: number[], targets: number[], held: number | null, s: number, on: boolean): {d: number; held: number | null} {
  if (!on) return {d, held: null};
  let best = Infinity;
  let target: number | null = null;
  for (const f of features) for (const t of targets) if (Math.abs(t - (f + d)) < Math.abs(best)) [best, target] = [t - (f + d), t];
  let keep = Infinity;
  if (held != null) for (const f of features) if (Math.abs(held - (f + d)) < Math.abs(keep)) keep = held - (f + d);
  if (Math.abs(best) <= SNAP_IN / s && Math.abs(best) < Math.abs(keep)) return {d: d + best, held: target};
  if (Math.abs(keep) <= SNAP_OUT / s) return {d: d + keep, held};
  return {d, held: null};
}

// The line being typed into: its box (a little wider, so the typed copy never wraps sooner than the
// text underneath) and the resolved style of that line.
type TypingTarget = {part: TextPart; box: Box; look: React.CSSProperties};
const SLACK = 4; // composition px

function typingTarget(root: HTMLElement, edit: EditDoc, id: string, want: TextPart): TypingTarget | null {
  const el = root.parentElement!.querySelector(`[data-text-id="${CSS.escape(id)}"]`);
  const partEl = el?.querySelector<HTMLElement>(`[data-text-part="${want}"]`);
  if (!partEl) return null;
  const t = edit.texts.find((x) => x.id === id);
  const o = root.getBoundingClientRect();
  const s = o.width / edit.width;
  const r = partEl.getBoundingClientRect();
  const cs = getComputedStyle(partEl);
  const shift = cs.textAlign === 'center' ? -SLACK / 2 : cs.textAlign === 'right' || cs.textAlign === 'end' ? -SLACK : 0;
  // A popup or a card is sized by a transform, which the computed style doesn't show: typed into, it is drawn
  // settled, so the transform is exactly its size. Every other kind is sized in its own px (k = 1).
  const k = t && isWhole(t) && t.scale && t.scale > 0 ? t.scale : 1;
  const px = (v: string) => (Math.abs(k - 1) < 0.001 ? v : v.replace(/(-?[\d.]+)px/g, (_, n: string) => `${Number(n) * k}px`));
  return {
    part: partEl.dataset.textPart as TextPart,
    box: {x: (r.left - o.left) / s + shift, y: (r.top - o.top) / s, width: r.width / s + SLACK, height: r.height / s},
    look: {
      fontFamily: cs.fontFamily, fontSize: px(cs.fontSize), fontWeight: cs.fontWeight, fontStyle: cs.fontStyle, letterSpacing: px(cs.letterSpacing),
      lineHeight: px(cs.lineHeight), textAlign: cs.textAlign as React.CSSProperties['textAlign'], textTransform: cs.textTransform as React.CSSProperties['textTransform'],
      // (Drawn without glyphs while typed into, so its own colour is gone: a popup's line names it.)
      padding: px(cs.padding), color: partEl.dataset.ink ?? t?.color ?? 'white',
    },
  };
}

// Which line of a text is under the pointer (for double-click typing).
function partAt(root: HTMLElement | null, id: string, e: {clientX: number; clientY: number}): TextPart | undefined {
  const el = root?.parentElement?.querySelector(`[data-text-id="${CSS.escape(id)}"]`);
  for (const p of el?.querySelectorAll<HTMLElement>('[data-text-part]') ?? []) {
    const r = p.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return p.dataset.textPart as TextPart;
  }
  return undefined;
}

type Corner = 'nw' | 'ne' | 'sw' | 'se';
type Side = 'w' | 'e';

export const TextOverlay: React.FC<{edit: EditDoc}> = ({edit}) => {
  const ui = useCanvasUI();
  const frame = useCurrentFrame();
  const scale = useCurrentScale();
  const root = useRef<HTMLDivElement>(null);
  const [rects, setRects] = useState<Map<string, Box>>(() => new Map());
  const [hover, setHover] = useState<string | null>(null);
  const [guides, setGuides] = useState<{x: number | null; y: number | null}>({x: null, y: null});
  const [typingAt, setTypingAt] = useState<TypingTarget | null>(null);
  const W = edit.width;
  const H = edit.height;
  const live = ui.active && !ui.playing;

  const measure = useCallback(() => {
    if (!root.current) return new Map<string, Box>();
    const m = measureTexts(root.current, edit);
    setRects((old) => (same(old, m) ? old : m));
    const ta = ui.typing ? typingTarget(root.current, edit, ui.typing.id, ui.typing.part) : null;
    setTypingAt((old) => (old && ta && old.part === ta.part && same(new Map([['', old.box]]), new Map([['', ta.box]])) ? old : ta));
    return m;
  }, [edit, ui.typing]);

  // After every render while paused (an edit, a seek, a selection): the texts' layout is in the DOM.
  useLayoutEffect(() => {
    if (live) measure();
  });
  // Fonts that load late, or anything else that resizes a text: measure again.
  useEffect(() => {
    if (!live || !root.current) return;
    const ro = new ResizeObserver(() => measure());
    root.current.parentElement!.querySelectorAll('[data-text-part], [data-text-box]').forEach((p) => ro.observe(p));
    const onFonts = () => measure();
    document.fonts.addEventListener('loadingdone', onFonts);
    return () => {
      ro.disconnect();
      document.fonts.removeEventListener('loadingdone', onFonts);
    };
  }, [live, frame, edit, measure]);

  // Typing whose line isn't on screen (it moved off, or never showed) ends after a moment, so the
  // save hold it keeps can't stick.
  const typingKey = ui.typing ? `${ui.typing.id}:${ui.typing.part}` : null;
  const lost = !!typingKey && live && !typingAt;
  const finishTyping = ui.finishTyping;
  useEffect(() => {
    if (!lost) return;
    const t = setTimeout(finishTyping, 800);
    return () => clearTimeout(t);
  }, [lost, typingKey, finishTyping]);

  const toComp = (e: {clientX: number; clientY: number}) => {
    const o = root.current!.getBoundingClientRect();
    const s = o.width / W;
    return {x: (e.clientX - o.left) / s, y: (e.clientY - o.top) / s, s};
  };
  const textById = (id: string) => edit.texts.find((t) => t.id === id);
  const placement = (t: TextItem) => {
    const p = placementOf(t, lookFor(edit.style), W, H);
    return {...p, align: p.align as TextAlign, k: t.kind !== 'picture' && t.scale && t.scale > 0 ? t.scale : 1}; // a picture only has a width
  };

  // Pointer helper: calls `step` once per animation frame while dragging past 3 px, `done` on release.
  const track = (e: React.PointerEvent, step: (ev: PointerEvent) => void, done: (moved: boolean) => void) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    let raf = 0;
    let last: PointerEvent | null = null;
    const run = () => {
      raf = 0;
      if (last) step(last);
    };
    const move = (ev: PointerEvent) => {
      last = ev;
      if (!moved) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return; // a click, not a drag
        moved = true;
        ui.onGesture(true);
      }
      if (!raf) raf = requestAnimationFrame(run);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (raf) cancelAnimationFrame(raf);
      if (moved && last) step(last);
      if (moved) {
        ui.endGroup();
        ui.onGesture(false);
      }
      setGuides({x: null, y: null});
      done(moved);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const startMove = (id: string, e: React.PointerEvent, m: Map<string, Box>) => {
    const t = textById(id);
    const r0 = m.get(id);
    if (!t || !r0) return;
    const p0 = toComp(e);
    const pl = placement(t);
    const turned = turnOf(t) !== 0; // only its middle snaps
    const others = [...m].filter(([k]) => k !== id).map(([, r]) => r);
    const tx = [W / 2, W * 0.85, ...others.flatMap((r) => [r.x, r.x + r.width / 2, r.x + r.width])];
    const ty = [H / 2, H * 0.1, H * 0.75, ...others.flatMap((r) => [r.y, r.y + r.height / 2, r.y + r.height])];
    let hx: number | null = null;
    let hy: number | null = null;
    const group = `canvas:${id}:move:${Date.now()}`;
    track(e, (ev) => {
      const p = toComp(ev);
      let dx = p.x - p0.x;
      let dy = p.y - p0.y;
      if (ev.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const on = !ev.metaKey; // hold ⌘ to place freely
      ({d: dx, held: hx} = snap1D(dx, turned ? [middle(r0).x] : [r0.x, r0.x + r0.width / 2, r0.x + r0.width], tx, hx, p.s, on && !(ev.shiftKey && dx === 0)));
      ({d: dy, held: hy} = snap1D(dy, turned ? [middle(r0).y] : [r0.y, r0.y + r0.height / 2, r0.y + r0.height], ty, hy, p.s, on && !(ev.shiftKey && dy === 0)));
      setGuides({x: hx, y: hy});
      ui.update((ed) => patchText(ed, id, {x: round4(pl.x + dx / W), y: round4(pl.y + dy / H)}), {group});
    }, () => {});
  };

  // Turns a card or picture around its middle. It stops at the upright and the flat, and with Shift at every 15°.
  const startTurn = (id: string, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || e.ctrlKey) return;
    releaseFocus();
    const t = textById(id);
    const r0 = rects.get(id);
    if (!t || !r0) return;
    const c = middle(r0);
    const angle = (p: {x: number; y: number}): number => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
    const from = angle(toComp(e)) - turnOf(t);
    const group = `canvas:${id}:turn:${Date.now()}`;
    track(e, (ev) => {
      let turn = angle(toComp(ev)) - from;
      const flat = Math.round(turn / 90) * 90;
      if (ev.shiftKey) turn = Math.round(turn / 15) * 15;
      else if (!ev.metaKey && Math.abs(turn - flat) < 4) turn = flat;
      turn = Math.round((((turn + 180) % 360) + 360) % 360 * 10) / 10 - 180;
      ui.update((ed) => patchText(ed, id, {turn: Math.round(turn * 10) / 10 || undefined}), {group});
    }, () => {});
  };

  // Corners scale the text (and its wrap width with it) around its anchor; sides change the wrap width. A picture only has
  // a width, and what is turned grows around its middle.
  const startResize = (id: string, handle: Corner | Side, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || e.ctrlKey) return; // ctrl-click is the Mac's right click: its menu takes the release
    releaseFocus();
    const t = textById(id);
    const r0 = rects.get(id);
    if (!t || !r0) return;
    const pl = placement(t);
    const ax = pl.x * W; // the anchor: left edge, centre or right edge
    const top = pl.y * H;
    const s = toComp(e).s;
    const turn = turnOf(t);
    const near = (v: number, targets: number[]) => (turn ? undefined : targets.find((T) => Math.abs(T - v) <= SNAP_IN / s));
    const group = `canvas:${id}:${handle}:${Date.now()}`;
    track(e, (ev) => {
      const p = onBox(toComp(ev), r0, turn);
      if (handle === 'w' || handle === 'e') {
        let px = p.x;
        const snapped = ev.metaKey ? undefined : near(px, [0, W / 2, W * 0.85, W]);
        if (snapped != null) px = snapped;
        setGuides({x: snapped ?? null, y: null});
        let patch: Partial<TextItem>;
        if (pl.align === 'center') patch = {w: Math.max(0.05, (2 * Math.abs(px - ax)) / W)};
        else if ((pl.align === 'left') === (handle === 'e')) patch = {w: Math.max(0.05, Math.abs(px - ax) / W)};
        else {
          // The far edge of the wrap box stays; the anchor moves to the pointer.
          const far = pl.align === 'left' ? ax + pl.w * W : ax - pl.w * W;
          patch = {x: round4(px / W), w: Math.max(0.05, Math.abs(far - px) / W)};
        }
        ui.update((ed) => patchText(ed, id, {...patch, w: round4(patch.w!)}), {group});
        return;
      }
      const cx = handle.endsWith('w') ? r0.x : r0.x + r0.width;
      const cy = handle.startsWith('n') ? r0.y : r0.y + r0.height;
      // The text scales around its anchor (x and y stay), but a corner that is (nearly) the anchor
      // itself (top left of a left-aligned title) would barely move it: that one scales around the
      // opposite corner, which stays put while the anchor follows.
      const own = Math.hypot(cx - ax, cy - top) < 0.25 * Math.hypot(r0.width, r0.height);
      const fx = turn ? middle(r0).x : own ? (handle.endsWith('w') ? r0.x + r0.width : r0.x) : ax;
      const fy = turn ? middle(r0).y : own ? (handle.startsWith('n') ? r0.y + r0.height : r0.y) : top;
      const v0 = {x: cx - fx, y: cy - fy};
      const v = {x: p.x - fx, y: p.y - fy};
      const len2 = v0.x * v0.x + v0.y * v0.y;
      if (len2 < 1) return;
      let f = (v.x * v0.x + v.y * v0.y) / len2;
      // The moving corner snaps to the frame's edges and centre.
      const edge = fx + v0.x * f;
      const snapped = ev.metaKey || Math.abs(v0.x) < 1 ? undefined : near(edge, [0, W / 2, W]);
      if (snapped != null) f = (snapped - fx) / v0.x;
      setGuides({x: snapped ?? null, y: null});
      const [size, least, most] = t.kind === 'picture' ? [pl.w, 0.03, 4] : [pl.k, 0.2, 5];
      const k = Math.min(most, Math.max(least, size * f));
      f = k / size;
      // An aligned popup without x takes its default x from its size (its default box grows with it),
      // so the anchor is written down to keep it where it is. (Other kinds' default x comes from the
      // look, which they keep following.)
      const moved = own || turn ? {x: round4((fx + (ax - fx) * f) / W), y: round4((fy + (top - fy) * f) / H)} : isWhole(t) && t.x == null && t.align != null ? {x: round4(ax / W)} : {};
      ui.update((ed) => patchText(ed, id, {...(t.kind === 'picture' ? {} : {scale: Math.round(k * 1000) / 1000}), w: round4(pl.w * f), ...moved}), {group});
    }, () => {});
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!ui.active || e.button !== 0 || e.ctrlKey) return; // not ctrl-click, the Mac's right click
    e.stopPropagation();
    e.preventDefault();
    releaseFocus();
    if (ui.playing) ui.pause();
    const m = root.current ? measureTexts(root.current, edit) : rects; // the frame on screen now
    const drawn = root.current ? measureDrawn(root.current, edit) : rects;
    const p = toComp(e);
    const pad = GRAB / p.s;
    const hits = [...edit.texts]
      .reverse() // later texts draw on top
      .filter((t) => isOn(t, m.get(t.id), p, pad) || (!turnOf(t) && isOn(t, drawn.get(t.id), p, pad))) // on its way too, it is picked where it is seen
      .map((t) => t.id);
    let id = hits[0] ?? null;
    if (e.altKey && ui.selection?.kind === 'text' && hits.includes(ui.selection.id)) id = hits[(hits.indexOf(ui.selection.id) + 1) % hits.length]; // ⌥-click: the one below
    if (!id) {
      const at = clipAtFrame(edit, frame);
      ui.onSelect(at ? {kind: 'clip', id: at.clip.id} : null);
      return;
    }
    ui.onSelect({kind: 'text', id});
    startMove(id, e, m);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!live || e.buttons) return;
    const p = toComp(e);
    const pad = GRAB / p.s;
    const hit = [...edit.texts].reverse().find((t) => isOn(t, rects.get(t.id), p, pad));
    setHover(hit?.id ?? null);
  };

  const sel = ui.selection?.kind === 'text' ? ui.selection.id : null;
  const selBox = sel ? rects.get(sel) : undefined;
  const typing = ui.typing ? textById(ui.typing.id) : undefined;
  const px = (n: number) => n / scale; // screen px in composition units
  const ring = (id: string, style: React.CSSProperties, extra: Record<string, string>) => {
    const r = rects.get(id)!;
    const turn = turnOf(textById(id));
    return (
      <div
        {...extra}
        style={{position: 'absolute', left: r.x - px(4), top: r.y - px(4), width: r.width + px(8), height: r.height + px(8), boxSizing: 'border-box', pointerEvents: 'none', transform: turn ? `rotate(${turn}deg)` : undefined, ...style}}
      />
    );
  };
  const selText = sel ? textById(sel) : undefined;
  const selTurn = turnOf(selText);

  return (
    <AbsoluteFill
      ref={root}
      data-overlay=""
      data-scale={scale}
      style={{pointerEvents: ui.active ? 'auto' : 'none', touchAction: 'none', userSelect: 'none', cursor: hover && live ? 'move' : 'default'}}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={(e) => {
        if (sel && selBox && !ui.typing) {
          e.stopPropagation();
          ui.onType(sel, partAt(root.current, sel, e));
        }
      }}
    >
      {live ? (
        <>
          {[...ui.flash].map((id) => (rects.get(id) ? <React.Fragment key={`f:${id}`}>{ring(id, {border: `${px(2)}px solid ${GUIDE}`, animation: 'studio-flash 2s ease-out forwards'}, {'data-flash': id})}</React.Fragment> : null))}
          {hover && hover !== sel && rects.get(hover) ? ring(hover, {border: `${px(1)}px dashed ${OUTLINE}`}, {'data-hover': hover}) : null}
          {selBox && !typing ? (
            <>
              {ring(sel!, {border: `${px(1.5)}px solid ${OUTLINE}`}, {'data-outline': sel!})}
              {/* Its handles, turned with it. */}
              <div style={{position: 'absolute', left: selBox.x, top: selBox.y, width: selBox.width, height: selBox.height, pointerEvents: 'none', transform: selTurn ? `rotate(${selTurn}deg)` : undefined}}>
              {selText && isLaid(selText) ? (
                <div data-handle="turn" title="Turn" onPointerDown={(e) => startTurn(sel!, e)}
                  style={{position: 'absolute', left: selBox.width / 2 - px(HANDLE_HIT / 2), top: selBox.height + px(18), width: px(HANDLE_HIT), height: px(HANDLE_HIT), display: 'grid', placeItems: 'center', cursor: 'grab', pointerEvents: 'auto'}}>
                  <div style={{width: px(11), height: px(11), borderRadius: px(6), background: 'white', border: `${px(1.5)}px solid ${OUTLINE}`, boxSizing: 'border-box'}} />
                </div>
              ) : null}
              {(['nw', 'ne', 'sw', 'se', ...(selText?.kind === 'picture' ? [] : ['w', 'e'] as const)] as const).map((h) => {
                const x = h.includes('w') ? -px(4) : selBox.width + px(4);
                const y = h === 'w' || h === 'e' ? selBox.height / 2 : h.startsWith('n') ? -px(4) : selBox.height + px(4);
                return (
                  <div
                    key={h}
                    data-handle={h}
                    onPointerDown={(e) => startResize(sel!, h, e)}
                    style={{position: 'absolute', left: x - px(HANDLE_HIT / 2), top: y - px(HANDLE_HIT / 2), width: px(HANDLE_HIT), height: px(HANDLE_HIT), pointerEvents: 'auto', cursor: h === 'w' || h === 'e' ? 'ew-resize' : h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize'}}
                  >
                    <div style={{position: 'absolute', left: px((HANDLE_HIT - HANDLE) / 2), top: px((HANDLE_HIT - HANDLE) / 2), width: px(HANDLE), height: px(HANDLE), background: 'white', border: `${px(1.5)}px solid ${OUTLINE}`, boxSizing: 'border-box'}} />
                  </div>
                );
              })}
              </div>
            </>
          ) : null}
          {guides.x != null ? <div data-guide="x" style={{position: 'absolute', left: guides.x - px(0.5), top: 0, width: px(1), height: H, background: GUIDE, pointerEvents: 'none'}} /> : null}
          {guides.y != null ? <div data-guide="y" style={{position: 'absolute', top: guides.y - px(0.5), left: 0, height: px(1), width: W, background: GUIDE, pointerEvents: 'none'}} /> : null}
          {ui.typing && typing && typingAt ? (
            // The typed words stand in for the text, so they're clipped to the frame like it. 'clip', not
            // 'hidden': a hidden overflow can still scroll, and typing past the edge would scroll it.
            <AbsoluteFill style={{overflow: 'clip', pointerEvents: 'none'}}>
              <InlineTextEditor key={`${typing.id}:${typingAt.part}`} text={typing} part={typingAt.part} box={typingAt.box} look={typingAt.look} shadow={typing.kind !== 'bubble' && !isWhole(typing) && typing.kind !== 'picture'} selectAll={ui.typing.selectAll} />
            </AbsoluteFill>
          ) : null}
        </>
      ) : null}
    </AbsoluteFill>
  );
};
