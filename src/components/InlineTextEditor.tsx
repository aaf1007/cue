// Typing on the video: a plaintext contenteditable over one line of a text, in the same scaled canvas
// and with the line's own font, size and alignment, while the composition draws that line without
// glyphs underneath. You edit the raw string, so *stars* and line breaks survive. Every keystroke
// updates the doc (one undo group); Esc, ⌘Enter or a click elsewhere commits. A popup's title bar and
// button start with the words they show (their defaults when unset); left at the default, or emptied,
// they are unset again, as the panel's fields leave them.
import React, {useEffect, useLayoutEffect, useRef} from 'react';
import {patchText} from '../../shared/texts.ts';
import type {TextItem} from '../../shared/types.ts';
import {POPUP_WORDS} from '../../remotion/styles.ts';
import {OUTLINE, useCanvasUI, type Box, type TextPart} from './canvasUI.ts';

const isPopupWords = (p: TextPart): p is keyof typeof POPUP_WORDS => p === 'bar' || p === 'button';
const stored = (part: TextPart, v: string): string | undefined => (isPopupWords(part) && (v === '' || v === POPUP_WORDS[part]) ? undefined : v);

// The editable's text: text nodes as they are, <br> and block wrappers as line breaks. The last line
// break never shows by itself (Chrome adds a <br> after one so an empty last line shows; an emptied box
// is one <br>; Enter then Backspace can leave one at the end), so it isn't part of the text.
function readPlain(el: HTMLElement): string {
  let out = '';
  const walk = (n: Node) => {
    n.childNodes.forEach((c) => {
      if (c.nodeType === Node.TEXT_NODE) out += c.textContent ?? '';
      else if (c.nodeName === 'BR') out += '\n';
      else {
        if ((c.nodeName === 'DIV' || c.nodeName === 'P') && out && !out.endsWith('\n')) out += '\n';
        walk(c);
      }
    });
  };
  walk(el);
  return out.endsWith('\n') ? out.slice(0, -1) : out;
}

// Line breaks at the very end show nothing in the video: they go when typing ends.
function trimEnd(el: HTMLElement | null) {
  for (let n = el?.lastChild; el && n; n = el.lastChild) {
    if (n.nodeName === 'BR') n.remove();
    else if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').endsWith('\n')) {
      n.textContent = (n.textContent ?? '').replace(/\n+$/, '');
      if (n.textContent) break;
      n.remove();
    } else break;
  }
}

const SHADOW = '0 2px 14px rgba(0,0,0,0.55), 0 0 3px rgba(0,0,0,0.7)';

export const InlineTextEditor: React.FC<{text: TextItem; part: TextPart; box: Box; look: React.CSSProperties; selectAll?: boolean; shadow: boolean}> = ({text, part, box, look, selectAll, shadow}) => {
  const ui = useCanvasUI();
  const ref = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const done = useRef(false);
  const id = text.id;
  const group = `type:${id}`;

  useLayoutEffect(() => {
    const el = ref.current!;
    el.textContent = text[part] || (isPopupWords(part) ? POPUP_WORDS[part] : '');
    el.focus({preventScroll: true});
    const r = document.createRange();
    r.selectNodeContents(el);
    if (!selectAll) r.collapse(false); // caret at the end; a new text's placeholder is selected instead
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const push = () => {
    if (!ref.current) return;
    const v = stored(part, readPlain(ref.current));
    ui.update((e) => {
      const t = e.texts.find((x) => x.id === id);
      return t && stored(part, t[part] ?? '') !== v ? patchText(e, id, {[part]: v}) : e; // unchanged (as shown): no undo step
    }, {group});
  };
  const commit = () => {
    if (done.current || composing.current) return;
    done.current = true;
    trimEnd(ref.current);
    push();
    ui.finishTyping();
  };

  // A press anywhere outside the box commits (the canvas and the lane don't move focus, so blur alone misses them).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) commit();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={ref}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck={false}
      data-typing={`${id}:${part}`}
      style={{
        position: 'absolute',
        left: box.x,
        top: box.y,
        width: box.width,
        minHeight: box.height,
        boxSizing: 'border-box',
        ...look,
        textShadow: shadow ? SHADOW : 'none',
        whiteSpace: 'pre-wrap',
        outline: 'none',
        caretColor: OUTLINE,
        cursor: 'text',
        userSelect: 'text',
        pointerEvents: 'auto',
      }}
      onInput={() => {
        if (!composing.current) push();
      }}
      onCompositionStart={() => (composing.current = true)}
      onCompositionEnd={() => {
        composing.current = false;
        push();
      }}
      onKeyDown={(e) => {
        e.stopPropagation(); // the editor's shortcuts stay out of the way while typing
        if (e.nativeEvent.isComposing || composing.current) return;
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          commit();
        }
      }}
      onBlur={commit}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
};
