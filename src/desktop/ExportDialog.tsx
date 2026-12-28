import React, {useLayoutEffect, useRef, useState} from 'react';
import {desktopExportFilename, DesktopExportError, type DesktopExportOptions} from '../../shared/desktopExports.ts';
import {isRendering, type RenderStatus} from '../../shared/types.ts';
import type {ExportQuestion} from '../components/ExportControls.tsx';
import {IconCamera, IconClose, IconExport, IconHistory} from '../components/icons.tsx';
import {ExportFiles} from './ExportFiles.tsx';
import {changeExportFormat, exportDraft, exportMix, type DesktopExportDefaults, type ExportAudio, type ExportDraft} from './exportOptions.ts';
import './export.css';

type Props = {
  project: string;
  defaults: DesktopExportDefaults;
  audio: ExportAudio;
  empty: boolean;
  frame: {busy: boolean; status: string; saveFrame: () => Promise<void>};
  saving: boolean;
  question: ExportQuestion | null;
  start: (options: DesktopExportOptions) => Promise<void>;
  status: RenderStatus | null;
  stage: string;
  cancelFailed: boolean;
  cancel?: () => void;
  dismiss: () => void;
};

export function DesktopExport(props: Props): React.ReactElement {
  const {status, stage, frame, question, saving, dismiss} = props;
  const [open, setOpen] = useState(false);
  const active = isRendering(status);
  const close = (): void => {
    if (question) return question.answer(false);
    if (saving && !status) return;
    if (status && !active) dismiss();
    setOpen(false);
  };
  const label = active && status ? stage + ' ' + Math.round(status.progress * 100) + '%'
    : status?.stage === 'error' ? 'Retry export' : status?.stage === 'done' ? (status.format ?? 'mp4').toUpperCase() + ' ready' : 'Export';
  return (
    <>
      <button type="button" data-render aria-haspopup="dialog" className="cue-pill cue-primary cue-export-button"
        onClick={() => setOpen(true)}><IconExport size={18}/><span aria-live="polite">{label}</span></button>
      {(open || question) && <ExportDialog {...props} close={close}/>}
      <span className="unseen" role="status">{frame.status}</span>
    </>
  );
}

function ExportDialog({project, defaults, audio, empty, frame, saving, question, start, status, stage, cancelFailed, cancel, dismiss, close}:
  Props & {close: () => void}): React.ReactElement {
  const modal = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [draft, setDraft] = useState(() => exportDraft(defaults));
  const active = isRendering(status);
  const busy = saving && !status && !question;
  const title = question ? 'Before you export' : history ? 'Past exports' : status?.stage === 'error' ? 'Export failed'
    : status?.stage === 'cancelled' ? 'Export cancelled' : status?.stage === 'done' ? 'Export complete'
    : active ? 'Exporting ' + (status?.format ?? 'mp4').toUpperCase() : 'Export video';
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const retry = (options?: DesktopExportOptions): void => {
    if (status) dismiss();
    if (options) setDraft(exportDraft(defaults, options));
    setRetrying(true);
    setHistory(false);
  };
  return (
    <dialog ref={modal} className="cue-export" aria-label={title} onKeyDown={event => event.stopPropagation()}
      onCancel={event => {event.preventDefault(); close();}}>
      <header>
        <div className="cue-export-symbol">{history ? <IconHistory size={21}/> : <IconExport size={21}/>}</div>
        <h2>{title}</h2>
        <button className="cue-icon" aria-label="Close export" disabled={busy} onClick={close}><IconClose/></button>
      </header>
      {question ? <>
        <div className="cue-export-warning" role="alert">{question.text}</div>
        <footer>
          <button className="cue-pill" onClick={() => question.answer(false)}>Cancel</button>
          <button className="cue-pill cue-primary" onClick={() => question.answer(true)}>Export anyway</button>
        </footer>
      </> : history ? <>
        <ExportFiles project={project} retry={empty || active ? undefined : retry}/>
        <footer><button className="cue-pill" onClick={() => setHistory(false)}>Back</button></footer>
      </> : <>
        {status ? active ? <>
          <div role="status" className="cue-export-progress">
            <strong>{stage} · {Math.round(status.progress * 100)}%</strong>
            <progress aria-label={(status.format ?? 'mp4').toUpperCase() + ' export'} value={status.progress} max={1}/>
            <p>You can keep editing. Changes won’t be added to this export.</p>
          </div>
          {cancelFailed && <p role="alert">Couldn’t cancel. Try again.</p>}
        </> : <>
          {status.stage === 'error' && <p role="alert">{status.error}</p>}
          <ExportFiles key={status.id} project={project} status={status} retry={empty ? undefined : retry}/>
        </> : <>
          {retrying && <p role="status">This exports the current cut, including changes since the previous attempt.</p>}
          {empty ? <p>Add clips to export this video.</p> :
            <Settings {...{defaults, draft, setDraft, audio, start, saving}}/>}
        </>}
        <footer>
          <button className="cue-pill exports-trigger" disabled={busy} onClick={() => setHistory(true)}><IconHistory/>Past exports</button>
          {active ? <>
            <button className="cue-pill" aria-label="Cancel export" disabled={!cancel} onClick={cancel}>Cancel export</button>
            <button className="cue-pill cue-primary" onClick={close}>Hide</button>
          </> : status || empty ? <button className="cue-pill" onClick={close}>Done</button> :
            <button className="cue-pill frame-export" title="Save the frame at the playhead as a full-size PNG" disabled={busy || frame.busy}
              onClick={() => {close(); void frame.saveFrame();}}><IconCamera/>Save this frame</button>}
        </footer>
      </>}
    </dialog>
  );
}

type SettingsProps = Pick<Props, 'defaults' | 'audio' | 'start' | 'saving'> & {
  draft: ExportDraft;
  setDraft: (draft: ExportDraft) => void;
};

function Settings({defaults, draft, setDraft, audio, start, saving}: SettingsProps): React.ReactElement {
  const mix = exportMix(audio, draft);
  const format = draft.format ?? 'mp4';
  let filename = '';
  let error = '';
  try {
    filename = desktopExportFilename(draft.filename, format);
  } catch (problem) {
    if (!(problem instanceof DesktopExportError)) throw problem;
    error = problem.message;
  }
  return (
    <form onSubmit={event => {
      event.preventDefault();
      if (filename && !saving) void start({...draft, filename, includeMusic: mix.includeMusic});
    }}>
      <fieldset disabled={saving}>
        <label className="cue-export-row">Filename
          <input aria-label="Filename" autoComplete="off" spellCheck={false} value={draft.filename}
            aria-invalid={!!error} onChange={event => setDraft({...draft, filename: event.target.value})}/>
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="cue-export-row">Destination
          <div>Library › {defaults.projectTitle} › {defaults.title} › Exports</div>
        </div>
        <label className="cue-export-row">File format
          <select aria-label="File format" value={format}
            onChange={event => setDraft(changeExportFormat(draft, event.target.value === 'mov' ? 'mov' : 'mp4'))}>
            <option value="mp4">MP4 · H.264</option>
            <option value="mov">MOV · QuickTime H.264</option>
          </select>
        </label>
        <label className="cue-export-row">Quality
          <select aria-label="Quality" value={draft.quality}
            onChange={event => setDraft({...draft, quality: event.target.value === 'high' ? 'high' : 'standard'})}>
            <option value="standard">Standard</option>
            <option value="high">High quality</option>
          </select>
        </label>
        <div className="cue-export-row">Sound mix
          <div className="cue-export-mix">
            <label><input type="checkbox" aria-label="Include audio" checked={draft.includeAudio}
              onChange={event => setDraft({...draft, includeAudio: event.target.checked})}/>Include audio</label>
            <label><input type="checkbox" aria-label="Include music" checked={mix.includeMusic} disabled={mix.musicDisabled}
              onChange={event => setDraft({...draft, includeMusic: event.target.checked})}/>Include music</label>
            <small aria-live="polite">{mix.label}</small>
          </div>
        </div>
      </fieldset>
      <div className="cue-export-actions">
        <small>You can save a copy elsewhere when the export is ready.</small>
        <button type="submit" className="cue-pill cue-primary" data-confirm-export disabled={!filename || saving}>
          <IconExport/>{saving ? 'Saving…' : 'Export ' + format.toUpperCase()}
        </button>
      </div>
    </form>
  );
}
