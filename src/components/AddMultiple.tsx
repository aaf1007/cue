import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Clip, MediaInfo} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {DEFAULT_SECONDS, isCurrent, isShotLength, isUsable, MIN_SECONDS, shotSeconds, type BatchRequest} from '../batchEdit.ts';
import {sourceNames} from '../util.ts';
import {IconCheck, IconClose, IconDown, IconPlus, IconUp} from './icons.tsx';
import {SourcePoster} from './TimelineMedia.tsx';
import '../addMultiple.css';

type DialogProps = {
  project: string;
  media: MediaInfo[];
  selected?: Clip;
  used: Set<string>;
  onInsert: (request: BatchRequest) => void;
  onClose: () => void;
};
type Props = Omit<DialogProps, 'onClose'> & {onOpen?: () => void};

const time = (seconds: number): string => {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export function AddMultiple({onOpen, ...props}: Props): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  if (!open && props.media.filter(isUsable).length < 2) return null;
  return <>
    <button type="button" className="batch-open" aria-haspopup="dialog" title="Add multiple" aria-label="Add multiple"
      onClick={() => {onOpen?.(); setOpen(true);}}><IconPlus/></button>
    {open && <AddMultipleDialog {...props} onClose={() => setOpen(false)}/>}
  </>;
}

function AddMultipleDialog({project, media, selected, used, onInsert, onClose}: DialogProps): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const order = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<MediaInfo[]>([]); // as they were when tapped, in play order
  const [length, setLength] = useState(String(DEFAULT_SECONDS));
  const [anchor, setAnchor] = useState(selected); // the shot they go after, as the dialog opened
  // A layout effect closes the dialog while it is still in the page, so focus returns to the button.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const shotName = useMemo(() => sourceNames(media), [media]);
  const usable = media.filter(isUsable);
  const isPicked = (source: MediaInfo): boolean => picked.some(item => item.src === source.src);
  const unused = usable.filter(source => !used.has(source.src) && !isPicked(source));
  const seconds = length === '' ? NaN : Number(length);
  const validLength = isShotLength(seconds);
  const moved = anchor?.id !== selected?.id;
  const problem = !validLength ? `Enter a length of ${MIN_SECONDS} seconds or more.`
    : !picked.every(source => isCurrent(source, media)) ? 'A picked recording changed or is gone. Remove it, then pick it again.'
    : moved ? 'The selected shot changed while this was open.' : '';
  const shots = `${picked.length} shot${picked.length === 1 ? '' : 's'}`;
  const total = validLength ? picked.reduce((sum, source) => sum + shotSeconds(source, seconds), 0) : 0;
  const place = anchor ? `After the selected shot, ${shotName(anchor.src)}` : used.size ? 'At the end of the cut' : 'At the start of the cut';

  const toggle = (source: MediaInfo): void => setPicked(items => {
    const others = items.filter(item => item.src !== source.src);
    return others.length < items.length ? others : [...items, source];
  });
  const move = (index: number, by: -1 | 1): void => setPicked(items => {
    if (!items[index + by]) return items;
    const next = [...items];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  });
  // The pressed button is about to go: keep the keyboard's place in the dialog.
  const focusOrder = (): void => order.current?.focus();
  const insert = (): void => {
    if (problem || !picked.length) return;
    onInsert({sources: picked, seconds, afterId: anchor?.id});
    onClose();
  };

  return createPortal(
    <dialog ref={dialog} className="cut-review batch" aria-label="Add multiple recordings"
      onCancel={e => {e.preventDefault(); onClose();}} onKeyDown={e => e.stopPropagation()}>
      <div className="review-top"><b>Add multiple</b><button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><IconClose/></button></div>
      <form className="review-body" noValidate onSubmit={e => {e.preventDefault(); insert();}}>
        <div className="batch-library">
          <div className="batch-head">
            <span className="muted">Tap in the order they should play</span>
            {unused.length > 1 && <button type="button" className="link"
              onClick={() => {setPicked([...picked, ...unused]); focusOrder();}}>Select all unused ({unused.length})</button>}
          </div>
          <div className="batch-grid" role="group" aria-label="Recordings">
            {usable.map(source => {
              const position = picked.findIndex(item => item.src === source.src) + 1;
              return (
                <button key={source.src} type="button" className={`bin-item ${position ? 'picked' : ''}`} aria-pressed={position > 0} title={source.src}
                  aria-label={`${shotName(source.src)}, ${time(source.duration)}${used.has(source.src) ? ', used in this cut' : ''}${position ? `, shot ${position}` : ''}`}
                  onClick={() => toggle(source)}>
                  <span className="bin-thumb">
                    {source.thumb ? <img loading="lazy" src={mediaUrl(project, source.thumb, source.revision)} alt=""/>
                      : <SourcePoster project={project} src={source.src} at={source.duration / 2}/>}
                    <span className="bin-len">{time(source.duration)}</span>
                    {used.has(source.src) && <span className="bin-used" title="Used in this cut"><IconCheck size={11}/></span>}
                    {position > 0 && <b className="batch-number">{position}</b>}
                  </span>
                  <span className="name">{shotName(source.src)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="review-meta">
          <div className="batch-order" ref={order} tabIndex={-1} role="group" aria-label="Picked shots, in play order">
            {picked.length ? <ol>
              {picked.map((source, index) => {
                const name = shotName(source.src);
                return (
                  <li key={source.src} className={isCurrent(source, media) ? undefined : 'stale'}>
                    <b>{index + 1}</b>
                    <span className="name" title={source.src}>{name}</span>
                    <small>{validLength ? (source.duration < seconds ? 'full ' : '') + time(shotSeconds(source, seconds)) : '–'}</small>
                    {/* Not `disabled`: a shot moved to either end would drop the keyboard's focus. */}
                    <button type="button" className="icon-btn" aria-label={`Move ${name} earlier`} aria-disabled={index === 0}
                      onClick={() => move(index, -1)}><IconUp size={14}/></button>
                    <button type="button" className="icon-btn" aria-label={`Move ${name} later`} aria-disabled={index === picked.length - 1}
                      onClick={() => move(index, 1)}><IconDown size={14}/></button>
                    <button type="button" className="icon-btn" aria-label={`Remove ${name}`}
                      onClick={() => {toggle(source); focusOrder();}}><IconClose size={14}/></button>
                  </li>
                );
              })}
            </ol> : <p>Nothing picked yet</p>}
          </div>
          <label className="batch-length">Seconds per shot
            <input type="number" inputMode="decimal" min={MIN_SECONDS} step={0.1} value={length}
              aria-invalid={!validLength} onChange={e => setLength(e.target.value)}/>
          </label>
          <div className="batch-summary" role="status">
            {problem ? <span className="bin-error">{problem}</span> : <b>{shots} · {time(total)} total</b>}
            <span className="muted">{place}</span>
          </div>
          {moved && <button type="button" onClick={() => {setAnchor(selected); focusOrder();}}>
            {selected ? 'Add after the shot selected now' : 'Add at the end instead'}</button>}
          <div className="row">
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary" disabled={!!problem || !picked.length}>{picked.length ? `Insert ${shots}` : 'Insert'}</button>
          </div>
        </div>
      </form>
    </dialog>, document.body,
  );
}
