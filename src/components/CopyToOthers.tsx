import React, {useId, useRef, useState} from 'react';
import {MOTION_KEYS} from '../../shared/motion.ts';
import type {EditDoc, TextItem, TextKind} from '../../shared/types.ts';
import {TYPOGRAPHY_KEYS, copyToPeers, countPeers} from '../peers.ts';
import type {Update} from './EditView.tsx';
import '../peers.css';

export const kindName = (kind: TextKind, count: number): string => `${kind === 'end' ? 'end card' : kind}${count === 1 ? '' : 's'}`;

const COPIES = {
  typography: {keys: TYPOGRAPHY_KEYS, name: 'Font, size and colors', match: 'match', own: 'custom font, size or colors'},
  animation: {keys: MOTION_KEYS, name: 'Animation', match: 'matches', own: 'other animations'},
} as const;

// Copies this text's typography or animation to the others of its kind, as one undo step. It asks first when
// that replaces any of their own; any change to the edit takes the question back.
export const CopyToOthers: React.FC<{what: keyof typeof COPIES; edit: EditDoc; text: TextItem; update: Update}> = ({what, edit, text, update}) => {
  const [asked, setAsked] = useState<EditDoc | null>(null); // the edit the question is about
  const trigger = useRef<HTMLButtonElement>(null);
  const byKeyboard = useRef(false);
  const question = useId();
  if (asked && asked !== edit) setAsked(null);
  const {keys, name, match, own} = COPIES[what];
  const {peers, changed, overwritten} = countPeers(edit, text, keys);
  if (!peers) return null;

  const apply = (): void => update((e) => copyToPeers(e, text.id, keys));
  const start = (e: React.MouseEvent): void => {
    if (!overwritten) return apply();
    byKeyboard.current = e.detail === 0;
    setAsked(edit);
  };
  // Focus goes back to the button only if the keyboard opened the question (see focusRelease.ts).
  const cancel = (): void => {
    setAsked(null);
    if (byKeyboard.current) requestAnimationFrame(() => trigger.current?.focus());
  };
  // Enter and Space press the focused button, not the editor's type and play; Escape closes only the question.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') return e.stopPropagation();
    if (e.key !== 'Escape' || !asked) return;
    e.stopPropagation();
    cancel();
  };

  return (
    <div className="field col to-peers" role="group" aria-label={name} data-field={`copy-${what}`} onKeyDown={onKeyDown}>
      <span role="status">{name}{changed ? '' : ` ${match} ${peers === 1 ? 'the' : `all ${peers}`} other ${kindName(text.kind, peers)}`}</span>
      {!changed ? null : asked ? (
        <div className="to-peers-ask" role="group" aria-labelledby={question}>
          <p id={question}>This replaces {own} on {overwritten} {kindName(text.kind, overwritten)}.</p>
          <div className="insp-btns">
            <button autoFocus onClick={cancel}>Cancel</button>
            <button className="primary" onClick={apply}>Apply to {changed} {kindName(text.kind, changed)}</button>
          </div>
        </div>
      ) : (
        <div className="insp-btns">
          <button ref={trigger} onClick={start} title="Hidden ones too. Words, timing and position stay as they are">Apply to {changed} other {kindName(text.kind, changed)}</button>
        </div>
      )}
    </div>
  );
};
