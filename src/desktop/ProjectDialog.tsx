import React, {useLayoutEffect, useRef, useState} from 'react';
import type {DesktopProject, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {DesktopStyle} from '../../shared/desktopStyle.ts';
import {desktopApi} from './api.ts';

export type NameTarget = {kind:'video'; item: DesktopVideo} | {kind:'project'; item?: DesktopProject};

export function ProjectDialog({target, styles, onClose, onSaved}: {
  target: NameTarget;
  styles: DesktopStyle[];
  onClose: () => void;
  onSaved: (created?: DesktopProject) => void;
}): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(target.item?.title ?? '');
  const [styleId, setStyleId] = useState(target.kind === 'project' ? target.item?.defaultStyleId : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = target.kind === 'video' ? 'Rename video' : target.item ? 'Project settings' : 'New project';
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.querySelector('input')?.select();
    return () => modal.close();
  }, []);

  async function save(): Promise<void> {
    if (busy || !title.trim()) return;
    setBusy(true);
    try {
      if (target.kind === 'video') await desktopApi.updateVideo(target.item.id, {title: title.trim()});
      else if (target.item) {
        const rename = {title: title.trim()};
        if (target.item.defaultStyleId === styleId) await desktopApi.updateProject(target.item.id, rename);
        else await desktopApi.updateProject(target.item.id, styleId === undefined
          ? {...rename, inheritStyle: true} : {...rename, defaultStyleId: styleId});
      }
      else return onSaved(await desktopApi.createProject(title.trim()));
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t save. Try again.');
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="cue-modal" aria-label={label}
    onCancel={event => {event.preventDefault(); if (!busy) onClose();}}>
    <form onSubmit={event => {event.preventDefault(); void save();}}>
      <h2>{label}</h2>
      <label>Name<input required autoFocus maxLength={255} value={title} onChange={e => setTitle(e.target.value)} disabled={busy}/></label>
      {target.kind === 'project' && target.item && <label>Default style for new videos
        <select disabled={busy} value={styleId === undefined ? '@default' : styleId ?? ''}
          onChange={({target}) => setStyleId(target.value === '@default' ? undefined : target.value || null)}>
          <option value="@default">Use app default</option>
          <option value="">No style</option>
          {styleId && !styles.some(style => style.id === styleId) && <option value={styleId} disabled>Style unavailable</option>}
          {styles.map(style => <option key={style.id} value={style.id}>{style.title}</option>)}
        </select>
      </label>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="cue-pill" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="cue-pill cue-primary" disabled={busy || !title.trim()}>{target.item ? 'Save' : 'Create project'}</button>
      </footer>
    </form>
  </dialog>;
}
