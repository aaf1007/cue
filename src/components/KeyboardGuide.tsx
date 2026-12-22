// The keyboard guide: its button in the timeline's bar, and the dialog the button and the ? key open (EditView).
import React, {Fragment, createContext, useContext, useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import {shortcutGroups} from '../keyboard.ts';
import '../keyboard.css';
import {IconKeyboard} from './icons.tsx';

export const KeyboardGuideContext = createContext<(open: boolean) => void>(() => {});

export function KeyboardButton(): React.ReactElement {
  const setOpen = useContext(KeyboardGuideContext);
  return (
    <button
      type="button"
      className="icon-btn tl-keys"
      aria-haspopup="dialog"
      title="Keyboard shortcuts (?)"
      aria-label="Keyboard shortcuts"
      onClick={(e) => {
        // Closing the guide puts the focus back where it was. After a mouse click (detail counts them, a key has
        // none) that must not be this button, so the editor's keys work again (focusRelease.ts).
        if (e.detail) e.currentTarget.blur();
        setOpen(true);
      }}
    >
      <IconKeyboard />
    </button>
  );
}

function Keys({keys}: {keys: string[]}): React.ReactElement {
  return (
    <dd>
      {keys.map((chord, i) => (
        <Fragment key={chord}>
          {i ? ' or ' : null}
          {chord.split(' ').map((key) => <Fragment key={key}> <kbd>{key}</kbd></Fragment>)}
        </Fragment>
      ))}
    </dd>
  );
}

export function KeyboardGuide({onClose}: {onClose: () => void}): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  // A layout effect closes it while it is still in the page: only then does the browser put the focus back.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className="cut-review keys-guide" aria-label="Keyboard shortcuts" onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <div className="review-top">
        <b>Keyboard shortcuts <kbd>?</kbd></b>
        <button type="button" aria-label="Close keyboard shortcuts" onClick={onClose}>×</button>
      </div>
      <div className="keys-groups">
        {shortcutGroups(navigator.userAgent.includes('Mac OS X')).map(({title, shortcuts}) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {shortcuts.map(({action, keys}) => (
                <div key={action} className="keys-row">
                  <dt>{action}</dt>
                  <Keys keys={keys} />
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>, document.body,
  );
}
