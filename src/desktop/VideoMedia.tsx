import React, {useLayoutEffect, useRef, useState} from 'react';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {EditDoc} from '../../shared/types.ts';
import {IconPlus} from '../components/icons.tsx';
import {ACCEPT} from '../newProject.ts';
import {desktopApi} from './api.ts';
import {filename} from './library.ts';

type Props = {
  video: DesktopVideo;
  edit: EditDoc;
  rows: DesktopMedia[];
  onClose: () => void;
  onSaved: () => Promise<void>;
};

export function VideoMedia({video, edit, rows, onClose, onSaved}: Props): React.ReactElement {
  const modal = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [media, setMedia] = useState(rows);
  const [selection, setSelection] = useState(video.mediaIds);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const used = new Set(edit.clips.map(clip => clip.src));
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function add(files: File[]): Promise<void> {
    setIssue('');
    setBusy(true);
    try {
      for (const file of files) {
        const {mediaId} = await desktopApi.importMedia(video.projectId,file);
        setSelection(ids => [...ids, mediaId]);
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : 'Couldn’t import this recording.');
    } finally {
      try { setMedia(await desktopApi.media(video.projectId)); }
      catch { setIssue('Reopen Media to check which recordings were added to the project.'); }
      setBusy(false);
    }
  }
  async function apply(): Promise<void> {
    setBusy(true);
    try {
      await desktopApi.updateVideo(video.id, {mediaIds: selection});
      await onSaved();
      onClose();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : 'Couldn’t update this video.');
      setBusy(false);
    }
  }

  return <dialog className="cue-modal cue-media-dialog" ref={modal} aria-label="Video media"
    onCancel={event => {event.preventDefault(); if (!busy) onClose();}}>
    <h2>Media for {video.title}</h2>
    <p>Choose recordings in the order you want. Removing one from this selection keeps the original in Library.</p>
    <input hidden type="file" multiple accept={ACCEPT} ref={picker} onChange={event => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = '';
      if (files.length) void add(files);
    }}/>
    <button className="cue-pill" onClick={() => picker.current?.click()} disabled={busy}><IconPlus/>Import footage</button>
    <div className="cue-media-list">
      {media.map(row => {
        const index = selection.indexOf(row.id);
        const pinned = used.has(row.src);
        const hint = row.missing ? 'Relink in Library' : row.protected ? 'Protected' : pinned ? 'In use' : '';
        return <label key={row.id}>
          <input type="checkbox" checked={index >= 0} disabled={busy || (pinned && index >= 0) || (row.missing && index < 0)}
            onChange={() => setSelection(ids => index >= 0 ? ids.filter(id => id !== row.id) : [...ids,row.id])}/>
          <span>{filename(row)}</span>{hint && <small>{hint}</small>}
          {index >= 0 && <b>{index+1}</b>}
        </label>;
      })}
    </div>
    {issue && <p role="alert">{issue}</p>}
    <footer>
      <button type="button" className="cue-pill" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-primary" disabled={busy} onClick={() => void apply()}>{busy ? 'Working…' : 'Done'}</button>
    </footer>
  </dialog>;
}
