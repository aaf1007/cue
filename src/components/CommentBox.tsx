// The small box a comment is typed in, beside the place on the picture it is about, and the click that opens it.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {DRAFT_LIMIT, spotIn, type Spot} from '../commentDraft.ts';
import type {Comment} from '../../shared/types.ts';
import {IconClose} from './icons.tsx';

const STILL = 4; // screen px: a press that moves more than this is a drag

// A plain click anywhere on the picture. The press still goes to what is under it, so a layer is picked, moved, resized
// and typed into as ever: only a press that let go where it began is a click. onPress comes first, to hold the picture still.
export function usePictureClick(on: boolean, onPress: () => void, onClick: (spot: Spot) => void): React.DOMAttributes<HTMLElement> {
  const from = useRef<{x: number; y: number} | null>(null);
  // Typing in a text on the picture ends with this same press, on the document: whether there was any is seen before that.
  const typed = useRef(false);
  useEffect(() => {
    const look = (): void => {
      typed.current = document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable;
    };
    window.addEventListener('pointerdown', look, true);
    return () => window.removeEventListener('pointerdown', look, true);
  }, []);
  if (!on) return {};
  return {
    onPointerDownCapture: (e) => {
      const other = typed.current || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.fullscreenElement
        || (e.target as Element).closest('.comment-pins, [data-handle], [data-mask-handle]');
      from.current = other ? null : {x: e.clientX, y: e.clientY};
      if (!other) onPress();
    },
    onClick: (e) => {
      const began = from.current;
      from.current = null;
      if (began && Math.hypot(e.clientX - began.x, e.clientY - began.y) <= STILL) onClick(spotIn(e.currentTarget.getBoundingClientRect(), e));
    },
  };
}

type Props = {
  draft: Comment;
  when: string; // its time, as the transport shows it
  asks: string; // the button that hands it to the assistant
  busy: boolean; // the assistant is at work: it can be saved, not asked for
  onSave: (text: string) => void;
  onAsk: (text: string) => void;
  onCancel: () => void;
};

export const CommentBox: React.FC<Props> = ({draft, when, asks, busy, onSave, onAsk, onCancel}) => {
  const [words, setWords] = useState(draft.text);
  const field = useRef<HTMLTextAreaElement>(null);
  const text = words.trim();
  // Also when it moves to another place: the press there took the focus. After the words that are there.
  useLayoutEffect(() => {
    field.current!.focus();
    field.current!.setSelectionRange(DRAFT_LIMIT, DRAFT_LIMIT);
  }, [draft]);
  const save = (): void => {
    if (text) onSave(text);
  };
  const ask = (): void => {
    if (text && !busy) onAsk(text);
  };
  return (
    <form className={`comment-box ${draft.y! > 0.5 ? 'above' : ''}`} data-comment-box style={{'--x': draft.x, '--y': draft.y} as React.CSSProperties}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onPointerDown={(e) => {
        if (e.target !== field.current) e.preventDefault(); // a press on the box itself keeps the focus in the words
      }}
      onBlur={(e) => {
        // Left without a word, it goes. Not when the whole window lost the focus.
        if (!text && document.hasFocus() && !e.currentTarget.contains(e.relatedTarget)) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        onCancel();
      }}>
      <textarea ref={field} value={words} maxLength={DRAFT_LIMIT} aria-label={`New comment at ${when}`} placeholder={`Comment at ${when}`}
        onChange={(e) => setWords(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (e.metaKey || e.ctrlKey) ask();
          else save();
        }} />
      <div>
        <button type="button" className="icon-btn" aria-label="Cancel comment" title="Cancel (Esc)" onClick={onCancel}><IconClose size={14} /></button>
        <button type="submit" disabled={!text} title="Save (Enter)">Save</button>
        <button type="button" className="primary" disabled={!text || busy} title={busy ? 'The assistant is still working' : 'Ask for this change (⌘Enter)'} onClick={ask}>{asks}</button>
      </div>
    </form>
  );
};
