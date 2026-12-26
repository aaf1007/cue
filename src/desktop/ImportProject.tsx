import React, {useLayoutEffect, useRef, useState} from 'react';
import type {MigrationResult} from '../../shared/desktopMigration.ts';
import {IconCheck, IconImport} from '../components/icons.tsx';
import {importedCounts, requestImport} from './importProject.ts';
import './importProject.css';

type Props = {onClose: () => void; onImported: (videoId: string) => void};

export function ImportProject({onClose, onImported}: Props): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<MigrationResult | null>(null);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      request.current?.abort();
      modal.close();
    };
  }, []);
  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLElement>(busy ? 'h2' : '.cue-primary')?.focus();
  }, [busy]);

  async function choose(): Promise<void> {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setProblem('');
    try {
      const summary = await requestImport(controller.signal);
      if (!controller.signal.aborted) setResult(summary);
    } catch (error) {
      if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : 'Could not import this project.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <dialog ref={dialog} className="cue-import" aria-labelledby="cue-import-heading"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => {event.preventDefault(); if (!busy) onClose();}}>
    <header>
      <span>{result ? <IconCheck size={23}/> : <IconImport size={23}/>}</span>
      <h2 id="cue-import-heading" tabIndex={-1}>{result ? 'Project imported' : busy ? 'Importing a copy…' : 'Import a browser project'}</h2>
    </header>
    {busy ? <div role="status">
      <p>After you choose a folder, Cue copies the files and verifies the media and saved edits. Keep Cue open until this finishes.</p>
      <progress aria-label="Importing a copy"/>
    </div> : result ? <>
      <p role="status">Cue verified the copy and added the current edit as the first video in a new project.</p>
      <dl>
        {importedCounts.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{result[key].toLocaleString()}</dd></div>)}
      </dl>
      {result.warnings.length > 0 && <section aria-labelledby="cue-import-warnings">
        <strong id="cue-import-warnings">Check {result.warnings.length === 1 ? 'one item' : result.warnings.length + ' items'}</strong>
        <p>Keep the original project until you have looked at these.</p>
        {result.warnings.map(({file, message}) => <p key={file}><strong>{file}</strong><br/>{message}</p>)}
      </section>}
      <p className="cue-import-note">Chats, drafts and preferences remain in the browser and need a separate transfer.</p>
    </> : <>
      <p>Save your changes and close the browser editor. Choose the project folder that contains <strong>edit.json</strong>.</p>
      <section>
        <strong>Import a copy</strong>
        <p>Cue creates a new project with the edit, media, comments, saved versions, named cuts and exports. The original stays untouched.</p>
        <p>Make sure this Mac has enough disk space for a second copy.</p>
      </section>
      <p className="cue-import-note">Browser chats, drafts and preferences need a separate transfer.</p>
      {problem && <p role="alert" style={{whiteSpace: 'pre-line'}}>{problem}</p>}
    </>}
    {!busy && <footer>
      <button type="button" className="cue-pill" onClick={onClose}>{result ? 'Done' : 'Cancel'}</button>
      {result ? <button type="button" className="cue-pill cue-primary" onClick={() => onImported(result.videoId)}>Open video</button> :
        <button type="button" className="cue-pill cue-primary" onClick={() => void choose()}>Choose folder…</button>}
    </footer>}
  </dialog>;
}
