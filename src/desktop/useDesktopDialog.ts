import {useLayoutEffect, useRef, type KeyboardEvent, type RefObject, type SyntheticEvent} from 'react';

type DialogBindings = {
  ref: RefObject<HTMLDialogElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => void;
  onCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
};

// Chromium can close a modal on a second Escape without a cancellable cancel event.
// Consume the key in the dialog, including while the button that started the work is disabled.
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
  return {ref, onKeyDown, onCancel};
}
