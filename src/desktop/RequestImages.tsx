import React, {useRef, useState} from 'react';
import type {RequestPreview} from '../../shared/desktopAgent.ts';
import {IconChevron, IconClose, IconZoomIn, IconZoomOut} from '../components/icons.tsx';
import {useDesktopDialog} from './useDesktopDialog.ts';

type Images = RequestPreview['frames'];

export function RequestImages({frames, className}: {
  frames: Images; className: 'cue-request-frames' | 'motion-stills';
}): React.ReactElement | null {
  const [selected, select] = useState<number>();
  if (!frames.length) return null;
  return <>
    <div className={className} data-sheets={frames.some(frame => frame.cells)}
      role="group" aria-label="Images to send">
      {frames.map(({description, url, cells}, index) =>
        <figure key={index} data-sheet={cells}>
          <button type="button" className="cue-image-thumbnail" title="Enlarge and inspect before sending"
            aria-label={'Inspect ' + description} onClick={() => select(index)}>
            <img src={url} alt={description}/><IconZoomIn/>
          </button>
          <figcaption>{description}</figcaption>
        </figure>)}
    </div>
    {selected !== undefined && <ImageReview frames={frames} start={selected} close={() => select(undefined)}/>}
  </>;
}

function ImageReview({frames, start, close}: {
  frames: Images; start: number; close: () => void;
}): React.ReactElement {
  const dialog = useDesktopDialog({onClose: close});
  const viewer = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(start);
  const [actualSize, setActualSize] = useState(false);
  const {description, url} = frames[index];
  const zoom = actualSize ? 'Fit to window' : 'Show actual size';
  function move(by: number): void {
    if (!frames[index + by]) return;
    setActualSize(false);
    setIndex(index + by);
  }
  return <dialog {...dialog} className="cue-chat-dialog cue-image-review" aria-label="Inspect images to send"
    onCancel={event => {event.stopPropagation(); dialog.onCancel(event);}}
    onKeyDown={event => {
      dialog.onKeyDown(event);
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }}>
    <div className="cue-dialog-title" onClick={event=>{
      // The editor releases a clicked button after the event. Keep the
      // arrows in this modal, while leaving keyboard users on their button.
      if (event.detail) viewer.current?.focus({preventScroll:true});
    }}>
      <b aria-live="polite">{description}</b>
      <button className="cue-icon" type="button" title="Previous image (←)" aria-label="Previous image"
        aria-disabled={index === 0} onClick={() => move(-1)}><IconChevron className="cue-image-prev"/></button>
      <span>{index + 1} / {frames.length}</span>
      <button className="cue-icon" type="button" title="Next image (→)" aria-label="Next image"
        aria-disabled={index === frames.length - 1} onClick={() => move(1)}><IconChevron className="cue-image-next"/></button>
      <button className="cue-icon" type="button" title={zoom} aria-label={zoom}
        onClick={() => setActualSize(!actualSize)}>{actualSize ? <IconZoomOut/> : <IconZoomIn/>}</button>
      <button className="cue-icon" type="button" title="Close (Esc)" aria-label="Close image review"
        onClick={close}><IconClose/></button>
    </div>
    <div ref={viewer} className="cue-image-view" data-actual={actualSize} tabIndex={0}>
      <img src={url} alt={description}/>
    </div>
  </dialog>;
}
