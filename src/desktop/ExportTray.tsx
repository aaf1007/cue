import React, {useEffect, useRef, useState} from 'react';
import {canCancelRender, isRendering, type RenderStatus} from '../../shared/types.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {api, onEvent} from '../api.ts';
import {IconClose} from '../components/icons.tsx';

type Props = {
  videos: DesktopVideo[]; activeId: string; notifications: boolean;
  onOpen: (id: string) => void; onIssue: (issue: string) => void;
};

type Queue = Record<string, RenderStatus>;
function label(status: RenderStatus): string {
  if (status.stage === 'done') return (status.format ?? 'mp4').toUpperCase() + ' ready';
  if (status.stage === 'error') return 'Export failed';
  if (status.stage === 'cancelled') return 'Export cancelled';
  if (status.stage === 'cancelling') return 'Cancelling…';
  return 'Exporting ' + Math.round(status.progress * 100) + '%';
}

export function ExportTray(props: Props): React.ReactElement {
  const [jobs, setJobs] = useState<Queue>({});
  const current = useRef(props);
  current.current = props;
  useEffect(() => {
    let alive = true;
    const revisions = new Map<string, number>();
    function resume(): void {
      for (const {id} of current.current.videos) {
        const at = revisions.get(id);
        void api.renderStatus(id).then(status => {
          if (!alive || at !== revisions.get(id)) return;
          setJobs(previous => {
            const next = {...previous};
            if (status && isRendering(status)) next[id] = status;
            else delete next[id];
            return next;
          });
        }).catch(() => { /* The per-video export dialog shows read failures. */ });
      }
    }
    if (performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload')) resume();
    const off = onEvent(event => {
      if (event.type === 'resync') return resume();
      if (event.type !== 'render') return;
      const id = event.project;
      const {activeId, notifications, videos} = current.current;
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      setJobs(previous => {
        const next = {...previous};
        if (isRendering(event) || id !== activeId) next[id] = event;
        else delete next[id];
        return next;
      });
      if (event.stage !== 'done' || !notifications || typeof Notification === 'undefined') return;
      const name = videos.find(video => video.id === id)?.title;
      const notice = new Notification('Export complete', {body: name ? name + ' is ready.' : 'Your video is ready.', tag:event.id});
      notice.onclick = () => {window.focus(); current.current.onOpen(id);};
    });
    return () => {alive = false; off();};
  }, []);

  function dismiss(id: string): void {
    setJobs(previous => {
      const next = {...previous};
      delete next[id];
      return next;
    });
  }
  async function cancel(id: string, job: string): Promise<void> {
    try {
      const result = await api.cancelRender(id, job);
      if (!result.accepted && result.status?.id === job && isRendering(result.status))
        props.onIssue('This export is already finishing.');
    } catch (error) {
      props.onIssue(error instanceof Error ? error.message : 'Couldn’t stop the export.');
    }
  }
  const visible = props.videos.filter(video => video.id !== props.activeId && jobs[video.id]);
  return <div className="cue-export-tray">
    {visible.map(({id, title}) => {
      const status = jobs[id];
      return <div className="cue-app-notice" key={id}>
        <button onClick={() => {if (!isRendering(status)) dismiss(id); props.onOpen(id);}}>
          <strong>{title}</strong> · {label(status)}
        </button>
        {canCancelRender(status) && <button className="cue-pill" onClick={() => void cancel(id,status.id)}>Cancel</button>}
        {!isRendering(status) && <button aria-label="Dismiss export" className="cue-icon" onClick={() => dismiss(id)}><IconClose/></button>}
      </div>;
    })}
  </div>;
}
