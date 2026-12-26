// The keyboard guide, opened from the settings menu and with the ? key.
import React, {Fragment, useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import {shortcutGroups} from '../keyboard.ts';
import '../keyboard.css';
import {IconClose} from './icons.tsx';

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
        <button type="button" className="icon-btn" aria-label="Close keyboard shortcuts" onClick={onClose}><IconClose /></button>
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
