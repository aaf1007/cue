// The life of an export, apart from how it is made: bundling, rendering, finishing, then done or error.
// A cancel is accepted only before finishing. The job then stays "cancelling" (and keeps the project's
// place, so no retry overlaps it) until its work has stopped and cleaned up.
import {randomUUID} from 'node:crypto';
import {canCancelRender, isRendering, type RenderStatus} from '../shared/types.ts';
import type {ExportFormat} from '../shared/exports.ts';
import {desktopExportJobs, type DesktopExport} from './desktopExports.ts';

type Notify = (status: RenderStatus) => void;
// cancel reaches the renderer through its listeners, so it is dropped when the work ends. Only the status stays.
type Job = {status: RenderStatus; cancel: (() => void) | null};
export type RenderTarget = {desktop: DesktopExport; format?: never} | {desktop?: never; format?: ExportFormat};
export type RenderTask = {
  signal: AbortSignal; // aborted when a cancel is accepted
  report: (progress: number) => void;
  claimOutput: () => void; // call right before publishing the file: throws after a cancel, refuses any later one
};

// One export per project. A returning tab can pick up a job during bundling or after its last event.
const latest = new Map<string, Job>();
export const renderStatus = (project: string): RenderStatus | null =>
  latest.get(project)?.status ?? desktopExportJobs(project)[0]?.status ?? null;

export function runRender(project: string, work: (task: RenderTask) => Promise<string>, notify: Notify, target: RenderTarget = {}): {
  started: boolean; status: RenderStatus;
} {
  const {desktop} = target;
  const current = renderStatus(project);
  if (current && isRendering(current)) {
    desktop?.assertRepeats(current);
    return {started: false, status: current};
  }
  const id = randomUUID();
  const format = desktop?.options.format ?? target.format;
  const jobInfo = format === 'mov' ? {id, format} : {id};
  const abort = new AbortController();
  const job: Job = {
    status: {...jobInfo, progress: 0, stage: 'bundling'},
    cancel: () => {
      publish({...jobInfo, progress: job.status.progress, stage: 'cancelling'});
      abort.abort();
    },
  };
  const publish = (status: RenderStatus): void => {
    job.status = status;
    desktop?.update(status);
    notify(status);
  };
  desktop?.begin(job.status);
  latest.set(project, job);
  publish(job.status);
  void work({
    signal: abort.signal,
    report: progress => {
      // Frames in flight can report progress after a cancel, an error or even a retry.
      if (canCancelRender(job.status)) publish({...jobInfo, progress, stage: 'rendering'});
    },
    claimOutput: () => {
      abort.signal.throwIfAborted();
      publish({...jobInfo, progress: 1, stage: 'finishing'});
    },
  }).then(
    (out): RenderStatus => ({...jobInfo, progress: 1, stage: 'done', out}),
    (error: unknown): RenderStatus => ({...jobInfo, progress: 0, stage: 'error', error: error instanceof Error ? error.message : String(error)}),
  ).then(result => {
    job.cancel = null;
    publish(abort.signal.aborted ? {...jobInfo, progress: 0, stage: 'cancelled'} : result);
  });
  return {started: true, status: job.status};
}

// The id keeps a stale tab from cancelling a newer export. Repeating an accepted cancel is harmless.
export function cancelRender(project: string, id: string): {accepted: boolean; status: RenderStatus | null} {
  const job = latest.get(project);
  if (!job || job.status.id !== id) return {accepted: false, status: job?.status ?? null};
  if (canCancelRender(job.status)) job.cancel?.();
  const {status} = job;
  return {accepted: status.stage === 'cancelling' || status.stage === 'cancelled', status};
}

// Stop waiting for work that other exports may share. The work itself carries on.
export function untilAborted<T>(shared: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(signal.reason);
    // Attached even after a cancel, so a later failure of the shared work is never unhandled.
    void shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, {once: true});
  });
}
