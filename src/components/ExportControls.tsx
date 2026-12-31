// Export, and what is made of a cut besides: a frame as a picture, and the movies so far. While an export runs, its
// progress takes the button's place. What it has to ask first, and how it ended, open under it.
import React, {useEffect, useRef, useState} from 'react';
import {canCancelRender, isRendering, type RenderStatus} from '../../shared/types.ts';
import type {ExportFormat} from '../../shared/exports.ts';
import type {DesktopExportOptions} from '../../shared/desktopExports.ts';
import {api, mediaUrl, onEvent, req} from '../api.ts';
import {DesktopExport} from '../desktop/ExportDialog.tsx';
import type {DesktopExportDefaults, ExportAudio} from '../desktop/exportOptions.ts';
import {ExportHistory} from './ExportHistory.tsx';
import {useFrameExport, type FrameCut} from './FrameExport.tsx';
import {IconCamera, IconChevron, IconClose, IconExport, IconHistory} from './icons.tsx';
import {Card, Menu} from './Menu.tsx';

const INTERRUPTED: RenderStatus = {id: '', stage: 'error', progress: 0, error: 'Export interrupted. Try again.'};
const STAGE_LABEL = {starting: 'Preparing', bundling: 'Preparing', rendering: 'Exporting', finishing: 'Finishing', cancelling: 'Cancelling'} as const;

export type ExportQuestion = {text: string; answer: (yes: boolean) => void};

type Props = {
  project: string;
  empty: boolean;
  audio: ExportAudio;
  desktop?: DesktopExportDefaults;
  saveCut: () => Promise<string | null>;
  captureFrame: () => Promise<FrameCut | null>;
  notify: (message: string, ms?: number, warn?: boolean) => void;
  question: ExportQuestion | null; // asked by saveCut or captureFrame
};

export function ExportControls(props: Props): React.ReactElement {
  // A video switch starts a fresh status check. A null result for B cannot interrupt A's export.
  return <VideoExports key={props.project} {...props}/>;
}

function VideoExports({project, empty, audio, desktop, saveCut, captureFrame, notify, question}: Props): React.ReactElement {
  const [render, setRender] = useState<RenderStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [cancelRequest, setCancelRequest] = useState<{id: string; failed: boolean} | null>(null);
  const [history, setHistory] = useState(false);
  const frame = useFrameExport({project, capture: captureFrame, notify});
  const root = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const storageKey = 'studio.dismissedExport.' + project;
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
  const start = async (options?: DesktopExportOptions | Pick<DesktopExportOptions, 'format'>): Promise<void> => {
    setSaving(true);
    try {
      const base = await saveCut();
      if (base === null) return;
      const request = ++revision.current;
      setRender({id: '', stage: 'starting', progress: 0, format: options?.format});
      try {
        const {status} = desktop && options
          ? await req<{started: boolean; status: RenderStatus}>('POST', `/api/project/${encodeURIComponent(project)}/render`, options, {'X-Base-Hash': base})
          : await api.render(project, base, options?.format);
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

  const result = render && !isRendering(render) ? render : null;
  if (desktop) {
    return <DesktopExport project={project} defaults={desktop} audio={audio} empty={empty}
      frame={frame} saving={saving} question={question} start={start} status={render} dismiss={dismiss}
      stage={render && !result ? STAGE_LABEL[render.stage as keyof typeof STAGE_LABEL] : ''}
      cancelFailed={cancelFailed} cancel={cancellable && render ? () => void cancel(render.id) : undefined}/>;
  }
  const format: ExportFormat = render?.format ?? 'mp4';
  const [asks, ...why] = question?.text.split('\n\n') ?? [];
  return (
    <div className="export-ctl" ref={root}>
      {render && isRendering(render) ? (
        <div className={`render ${render.stage}`} role="status">
          <progress aria-label={format.toUpperCase() + ' export'} value={render.progress} max={1}/>
          <span>{cancelFailed ? 'Cancel failed ·' : STAGE_LABEL[render.stage as keyof typeof STAGE_LABEL]} {Math.round(render.progress * 100)}%</span>
          <button className="render-cancel" aria-label="Cancel export" title="Cancel export" disabled={!cancellable} onClick={() => void cancel(render.id)}><IconClose size={14}/></button>
        </div>
      ) : (
        <>
          <button className="primary export-btn" data-render disabled={saving || empty} onClick={() => void start()} title={empty ? 'Add clips first' : audio.label}>
            <IconExport/>
            <span>Export</span>
            {audio.silent && !empty && <span className="export-silent">Silent</span>}
          </button>
          <Menu label="More to export" className="primary export-more" align="end" button={<IconChevron/>}>
            {(close) => (
              <>
                <button type="button" className="card-row mov-export" disabled={saving || empty}
                  onClick={() => {close(); void start({format:'mov'});}}><IconExport/><span>Export QuickTime</span><small>MOV</small></button>
                <button type="button" className="card-row frame-export" disabled={empty || frame.busy} title={empty ? 'Add clips first' : 'The frame at the playhead, full size and without guides'}
                  onClick={() => {close(); void frame.saveFrame();}}><IconCamera/><span>Save this frame</span><small>PNG</small></button>
                <button type="button" className="card-row exports-trigger" aria-haspopup="dialog" onClick={() => {close(); setHistory(true);}}><IconHistory/><span>Past exports</span></button>
              </>
            )}
          </Menu>
        </>
      )}
      {result ? (
        <div className={`export-card render ${result.stage}`} role={result.stage === 'error' ? 'alert' : 'status'}>
          <b>{result.stage === 'done' ? 'Your ' + format.toUpperCase() + ' is ready' : result.stage === 'error' ? 'Export failed' : 'Export cancelled'}</b>
          <button className="icon-btn render-close" aria-label="Dismiss export status" title="Dismiss" onClick={dismiss}><IconClose/></button>
          {result.stage === 'done' ? (
            <div className="export-files">
              <a className="button" href={mediaUrl(project, result.out)} target="_blank" rel="noreferrer" title={`Play ${result.out}`}>Open {format.toUpperCase()}</a>
              <a className="button primary" href={mediaUrl(project, result.out)} download={result.out.split('/').at(-1)} title="Save a copy">Download</a>
            </div>
          ) : result.stage === 'error' ? <p>{result.error}</p> : null}
        </div>
      ) : null}
      {question ? (
        <Card anchor={root} label="Before you export" className="export-ask" align="end" onClose={() => question.answer(false)}>
          <b>{asks}</b>
          {why.map((line, i) => <p key={i}>{line}</p>)}
          <div className="row">
            <button type="button" onClick={() => question.answer(false)}>Cancel</button>
            <button type="button" className="primary" onClick={() => question.answer(true)}>Export anyway</button>
          </div>
        </Card>
      ) : null}
      {history ? <ExportHistory project={project} onClose={() => setHistory(false)}/> : null}
      <span className="unseen" role="status">{frame.status}</span>
    </div>
  );
}
