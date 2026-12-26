import {useLayoutEffect, useRef, type KeyboardEvent, type RefObject, type SyntheticEvent} from 'react';

type DialogBindings = {
  ref: RefObject<HTMLDialogElement | null>;
  closedby: 'none' | undefined;
  onKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => void;
  onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
};

// A disabled button can leave focus on the document. Chromium can then close a
// dialog on a second Escape without a cancelable event. Block native dismissal
// during a write even when the dialog never receives the key.
export function useDesktopDialog({busy, onClose}: {busy?: boolean; onClose: () => void}): DialogBindings {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    const modal = ref.current;
    if (busy && modal && !modal.contains(document.activeElement)) modal.focus();
  }, [busy]);

  function onCancel(event: SyntheticEvent<HTMLDialogElement>): void {
    event.preventDefault();
    if (!busy) onClose();
  }
  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>): void {
    event.stopPropagation();
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) onCancel(event);
  }
  return {ref, closedby: busy ? 'none' : undefined, onKeyDown, onCancel};
}
