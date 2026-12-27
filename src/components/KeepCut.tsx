import React, {useId, useRef, useState} from 'react';
import {CUT_NAME_MAX, type KeptCut} from '../../shared/keptCuts.ts';
import {api, HttpError} from '../api.ts';
import '../keptCuts.css';

type Props = {
  project: string;
  base: string; // the hash of the current cut on disk
  disabled: boolean;
  status: string; // what was last kept or removed
  onStatus: (status: string) => void;
  onKept: (cut: KeptCut) => void;
};

// Saves the current cut by name. The hash from when the panel opened goes with it, so a cut written
// since (by Chat or another window) is refused, never saved in place of the one on screen.
export function KeepCut({project, base, disabled, status, onStatus, onKept}: Props): React.ReactElement {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [seen] = useState(base);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const show = (next: boolean): void => {
    if (saving) return;
    setOpen(next);
    setName(''); // a cancelled name must not lead the next one
    setError('');
    if (next) onStatus('');
    else toggle.current?.focus();
  };
  const keep = async (): Promise<void> => {
    if (saving || disabled) return;
    setSaving(true);
    setError('');
    try {
      const cut = await api.keepCut(project, name, seen);
      onKept(cut);
      onStatus(`Saved “${cut.name}”. Find it at the top of the list.`);
      setName('');
      setOpen(false);
      toggle.current?.focus();
    } catch (err) {
      setError(err instanceof HttpError ? err.message : 'Studio isn’t answering. Check that it is running, then try again.');
      field.current?.focus();
    }
    setSaving(false);
  };
  return (
    <div className="keep-cut" onKeyDown={e => {
      if (!open || e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      e.preventDefault(); // Escape closes the form first, then the panel
      show(false);
    }}>
      <button ref={toggle} type="button" aria-expanded={open} disabled={disabled} onClick={() => show(!open)}>Keep the current cut…</button>
      {open && (
        // Stays up if the cut changes meanwhile: without it, the rest of a name would reach the editor's shortcuts.
        <form onSubmit={e => {e.preventDefault(); void keep();}}>
          <label htmlFor={id}>Name for the current cut</label>
          <input ref={field} id={id} value={name} maxLength={CUT_NAME_MAX} placeholder="Before tightening" autoComplete="off" autoFocus
            readOnly={saving} aria-invalid={!!error} aria-describedby={error ? `${id}error ${id}hint` : id + 'hint'}
            onChange={e => {setName(e.target.value); setError('');}}/>
          <button type="submit" disabled={disabled}>{saving ? 'Saving…' : 'Save'}</button>
          <p id={id + 'hint'}>Keeps the edit past the last 60 saves. Leave the original recordings and pictures in place.</p>
          {error && <div id={id + 'error'} className="msg error" role="alert">{error}</div>}
        </form>
      )}
      <p role="status">{status}</p>
    </div>
  );
}
