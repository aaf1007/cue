import React, {useEffect, useRef, useState} from 'react';
import {isRendering, type RenderStatus} from '../../shared/types.ts';
import {api, mediaUrl, onEvent} from '../api.ts';
import styles from './ExportControls.module.css';
import {IconChevron, IconExport} from './icons.tsx';

type Props = {
  project: string;
  empty: boolean;
  silent: boolean;
  saveCut: () => Promise<string | null>;
};

export function ExportControls({project, empty, silent, saveCut}: Props): React.ReactElement {
  const [render, setRender] = useState<RenderStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const storageKey = 'studio.dismissedExport.' + project;
  const busy = isRendering(render);

  useEffect(() => {
    // A late status read must never replace fresher progress or reopen a dismissed result.
    const sync = async () => {
      const request = ++revision.current;
      const status = await api.renderStatus(project).catch(() => undefined);
      if (status === undefined || revision.current !== request) return;
      if (status && !isRendering(status)) {
        try {if (sessionStorage.getItem(storageKey) === status.id) return;} catch {}
      }
      setRender(current => !status && isRendering(current)
        ? {id: '', stage: 'error', progress: 0, error: 'Export interrupted. Try again.'}
        : status);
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
          ) : (
            <>{render.stage === 'rendering' ? 'Exporting' : 'Preparing'} {Math.round(render.progress * 100)}%
              <progress aria-label="MP4 export" value={render.progress} max={1} /></>
          )}
          {!busy && <button className="render-close" aria-label="Dismiss export status" onClick={dismiss}>×</button>}
        </div>
      )}
      <button className="primary export-btn" data-render disabled={saving || busy || empty} onClick={start}
        title={empty ? 'Add clips first' : silent
          ? 'All camera audio is muted. This MP4 will be silent. External mixes are separate.'
          : 'Export MP4 with camera audio. External mixes are separate.'}>
        <IconExport />
        <span>Export</span>
        {silent && <span className="export-silent">Silent</span>}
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
