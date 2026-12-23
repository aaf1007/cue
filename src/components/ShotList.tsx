// The Ideas drawer's shot list. Mount it with the idea's id as its key, so the filter and the copy note start
// fresh on each idea. Shots have no ids: every row carries its index in the full list, also while filtered.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Idea} from '../../shared/types.ts';
import {listShots, moveShot, shotChecklist, type Shot} from '../shots.ts';
import {IconCopy, IconDown, IconUp} from './icons.tsx';
import '../shots.css';

type Props = {idea: Idea; onChange: (shots: Shot[]) => void};

// A click made with a key has no click count. Focus follows a row only then: a control the mouse used doesn't
// keep the keyboard (focusRelease.ts).
const byKeyboard = (event: React.SyntheticEvent): boolean => (event.nativeEvent as UIEvent).detail === 0;

export const ShotList: React.FC<Props> = ({idea, onChange}) => {
  const {shots} = idea;
  const [remainingOnly, setRemainingOnly] = useState<boolean>(false);
  const [copied, setCopied] = useState<{note: string; failed: boolean} | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const manualCopy = useRef<HTMLTextAreaElement>(null);
  const focusNext = useRef<string | null>(null); // a selector, focused once the change is on screen

  const listed = listShots(shots, remainingOnly);
  const total = shots.length;
  const done = shots.filter((shot) => shot.done).length;
  const {text, note} = shotChecklist(idea, remainingOnly);

  useLayoutEffect((): void => {
    const selector = focusNext.current;
    if (!selector) return;
    focusNext.current = null;
    root.current?.querySelector<HTMLElement>(selector)?.focus();
  });
  // What was copied is no longer what the list shows.
  useEffect((): void => setCopied(null), [text, note]);
  useEffect((): void => {
    if (copied?.failed) manualCopy.current?.focus();
  }, [copied]);

  const followWithFocus = (event: React.SyntheticEvent, selector: string): void => {
    if (byKeyboard(event)) focusNext.current = selector;
  };

  const patch = (index: number, change: Partial<Shot>): void =>
    onChange(shots.map((shot, i) => (i === index ? {...shot, ...change} : shot)));

  const add = (): void => {
    focusNext.current = `[data-shot="${total}"] .shot-text`;
    onChange([...shots, {text: '', done: false}]);
  };

  const check = (event: React.ChangeEvent<HTMLInputElement>, position: number): void => {
    const near = listed[position + 1] ?? listed[position - 1];
    // Checked while only remaining shots show, the row goes away.
    if (remainingOnly) followWithFocus(event, near ? `[data-shot="${near.index}"] .shot-done` : '.shots-filter');
    patch(listed[position].index, {done: event.target.checked});
  };

  const move = (event: React.MouseEvent, position: number, by: -1 | 1): void => {
    const target = listed[position + by];
    if (!target) return;
    followWithFocus(event, `[data-shot="${target.index}"] .shot-${by < 0 ? 'up' : 'down'}`);
    onChange(moveShot(shots, listed[position].index, target.index));
  };

  const remove = (event: React.MouseEvent, position: number): void => {
    const {index} = listed[position];
    const near = listed[position + 1] ?? listed[position - 1];
    const nearIndex = near && near.index > index ? near.index - 1 : near?.index;
    followWithFocus(event, near ? `[data-shot="${nearIndex}"] .shot-remove` : '.shots-add');
    onChange(shots.filter((_, i) => i !== index));
  };

  const toggleFilter = (event: React.MouseEvent): void => {
    if (remainingOnly && done === total) followWithFocus(event, '.shots-copy'); // the toggle goes away
    setRemainingOnly(!remainingOnly);
  };

  const copy = async (): Promise<void> => {
    if (!text) return setCopied({note, failed: false});
    try {
      await navigator.clipboard.writeText(text);
      setCopied({note, failed: false});
    } catch {
      setCopied({note: "The browser didn't allow the copy. Copy the selected text below, or try Copy list again.", failed: true});
    }
  };

  const hideManualCopy = (event: React.MouseEvent): void => {
    followWithFocus(event, '.shots-copy');
    setCopied(null);
  };

  return (
    <div className="shots" ref={root} role="group" aria-label="Shot list">
      <div className="shots-head">
        <span className="field-label">Shot list</span>
        <span className={`shots-progress ${total && done === total ? 'complete' : ''}`} role="status">{total ? `${done} of ${total} done` : 'No shots yet'}</span>
        <div className="spacer" />
        {remainingOnly || (done > 0 && done < total) ? (
          <button className="link shots-filter" onClick={toggleFilter}>{remainingOnly ? 'Show all' : 'Show remaining'}</button>
        ) : null}
        {total ? (
          <button className="link shots-copy" title={`Copy the ${remainingOnly ? 'remaining shots' : 'shots'} as a text checklist`} onClick={() => void copy()}><IconCopy size={13} />Copy list</button>
        ) : null}
      </div>
      {total ? <div className="shots-bar" aria-hidden="true"><span style={{width: `${(done / total) * 100}%`}} /></div> : null}
      <div className="shots-note muted small" role="status">{copied?.note}</div>
      {copied?.failed ? (
        <div className="shots-manual">
          <textarea ref={manualCopy} readOnly rows={6} value={text} aria-label="Shot list as text" onFocus={(event) => event.currentTarget.select()} />
          <button className="link" onClick={hideManualCopy}>Hide text</button>
        </div>
      ) : null}
      {total && !listed.length ? <div className="muted small">Every shot is done. Show all to see or copy the full list.</div> : null}
      {listed.map(({shot, index}, position) => {
        const name = shot.text.trim() || `shot ${index + 1}`;
        return (
          <div key={index} className={`shot ${shot.done ? 'done' : ''}`} data-shot={index}>
            <input type="checkbox" className="shot-done" aria-label={`Done: ${name}`} checked={shot.done} onChange={(event) => check(event, position)} />
            <input className="grow shot-text" aria-label={`Shot ${index + 1}`} placeholder="Describe the shot" value={shot.text} onChange={(event) => patch(index, {text: event.target.value})} />
            {listed.length > 1 ? (
              // aria-disabled, not disabled: a shot moved to either end keeps the focus on its button.
              <span className="shot-moves">
                <button className="icon-btn shot-up" title="Move up" aria-label={`Move ${name} up`} aria-disabled={position === 0} onClick={(event) => move(event, position, -1)}><IconUp size={14} /></button>
                <button className="icon-btn shot-down" title="Move down" aria-label={`Move ${name} down`} aria-disabled={position === listed.length - 1} onClick={(event) => move(event, position, 1)}><IconDown size={14} /></button>
              </span>
            ) : null}
            <button className="link shot-remove" title="Remove shot" aria-label={`Remove ${name}`} onClick={(event) => remove(event, position)}>×</button>
          </div>
        );
      })}
      <button className="link shots-add" onClick={add}>+ shot</button>
    </div>
  );
};
