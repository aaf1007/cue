import React, {useEffect, useRef, useState} from 'react';
import {canCancelRender, isRendering, type RenderStatus} from '../../shared/types.ts';
import {api, mediaUrl, onEvent} from '../api.ts';
import styles from './ExportControls.module.css';
import {IconChevron, IconExport} from './icons.tsx';

const INTERRUPTED: RenderStatus = {id: '', stage: 'error', progress: 0, error: 'Export interrupted. Try again.'};
const STAGE_LABEL = {starting: 'Preparing', bundling: 'Preparing', rendering: 'Exporting', finishing: 'Finishing', cancelling: 'Cancelling'} as const;

type Props = {
  project: string;
  empty: boolean;
  audio: {silent: boolean; label: string}; // what the MP4 will carry (exportAudio)
  saveCut: () => Promise<string | null>;
};

export function ExportControls({project, empty, audio, saveCut}: Props): React.ReactElement {
  const [render, setRender] = useState<RenderStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [cancelRequest, setCancelRequest] = useState<{id: string; failed: boolean} | null>(null);
  const revision = useRef(0);
  const storageKey = 'studio.dismissedExport.' + project;
  const busy = isRendering(render);
  // A cancel sent for an earlier export says nothing about this one.
  const sent = cancelRequest?.id === render?.id ? cancelRequest : null;
  const cancellable = !!render && canCancelRender(render) && (!sent || sent.failed);
  const cancelFailed = cancellable && !!sent;

  useEffect(() => {
    // A late status read must never replace fresher progress or reopen a dismissed result.
    const sync = async () => {
      const request = ++revision.current;
      const status = await api.renderStatus(project).catch(() => undefined);
      if (status === undefined || revision.current !== request) return;
      if (status && !isRendering(status)) {
        try {if (sessionStorage.getItem(storageKey) === status.id) return;} catch {}
      }
      setRender(current => !status && isRendering(current) ? INTERRUPTED : status);
    };
    const unsubscribe = onEvent(event => {
      if (event.type === 'resync') void sync();
      if (event.type !== 'render' || event.project !== project) return;
      revision.current++;
      setRender(event);
    });
    void sync();
    return () => {
      revision.current++;
      unsubscribe();
    };
  }, [project, storageKey]);

  const dismiss = () => {
    revision.current++;
    if (render?.id) {
      try {sessionStorage.setItem(storageKey, render.id);} catch {}
    }
    setRender(null);
  };
  const start = async () => {
    setSaving(true);
    try {
      const base = await saveCut();
      if (base === null) return;
      const request = ++revision.current;
      setRender({id: '', stage: 'starting', progress: 0});
      try {
        const {status} = await api.render(project, base);
        if (revision.current === request) setRender(status);
      } catch (error) {
        if (revision.current === request) {
          setRender({id: '', stage: 'error', progress: 0, error: error instanceof Error ? error.message : String(error)});
        }
      }
    } finally {
      setSaving(false);
    }
  };
  const cancel = async (id: string): Promise<void> => {
    const request = ++revision.current;
    setCancelRequest({id, failed: false});
    try {
      const {status} = await api.cancelRender(project, id);
      // The server has the last word: the export may have finished, or be a newer one than this tab showed.
      if (revision.current === request) setRender(status ?? INTERRUPTED);
    } catch {
      setCancelRequest({id, failed: true});
    }
  };

  return (
    <div className="export-ctl">
      {render && (
        <div className={`render ${render.stage}`} role={render.stage === 'error' ? 'alert' : 'status'}
          title={render.stage === 'error' ? render.error : undefined}>
          {render.stage === 'error' && <ErrorToggle />}
          {render.stage === 'done' ? (
            <>
              <a href={mediaUrl(project, render.out)} target="_blank" rel="noreferrer" title={`Play ${render.out}`}>Open MP4</a>
              <a href={mediaUrl(project, render.out)} download={render.out.split('/').at(-1)} title="Save a copy">Download</a>
            </>
          ) : render.stage === 'error' ? (
            <span>Render failed · {render.error}</span>
          ) : render.stage === 'cancelled' ? (
            <span>Export cancelled</span>
          ) : (
            <>
              <span>{cancelFailed ? 'Cancel failed ·' : STAGE_LABEL[render.stage]} {Math.round(render.progress * 100)}%</span>
              <progress aria-label="MP4 export" value={render.progress} max={1} />
              <button className="render-cancel" aria-label="Cancel export" disabled={!cancellable}
                onClick={() => void cancel(render.id)}>Cancel</button>
            </>
          )}
          {!busy && <button className="render-close" aria-label="Dismiss export status" onClick={dismiss}>×</button>}
        </div>
      )}
      <button className="primary export-btn" data-render disabled={saving || busy || empty} onClick={start}
        title={empty ? 'Add clips first' : audio.label}>
        <IconExport />
        <span>Export</span>
        {audio.silent && <span className="export-silent">Silent</span>}
      </button>
    </div>
  );
}

// Opens the line to the whole error, which touch can't read from its title (the CSS module follows
// aria-expanded). It unmounts with the error, so the next one starts closed.
function ErrorToggle(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const keepKey = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    // The editor's own keys would play on Space, type on Enter and drop the selection on Escape.
    if (event.key === 'Escape' && open) setOpen(false);
    else if (event.key !== 'Enter' && event.key !== ' ') return;
    event.stopPropagation();
  };
  return (
    <button type="button" className={styles.toggle} aria-label="Full export error" aria-expanded={open}
      onKeyDown={keepKey} onClick={() => setOpen(!open)}>
      <IconChevron size={12} />
    </button>
  );
}
