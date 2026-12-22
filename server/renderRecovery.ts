// One second chance for an export whose renderer page never opened. Remotion serves the bundle on a local
// port of its own, and once in a while the browser's visit to it gets no answer. A fresh start succeeds.
import type {RenderTask} from './renderJobs.ts';

export type RenderAttempt = Omit<RenderTask, 'report'> & {
  report: (progress: number, renderedFrames: number) => void;
  concurrency?: number; // set only on the second attempt, otherwise Remotion decides
};

// The whole message, so a missing clip, another address or any other failure never matches.
const STARTUP_ERRORS = [
  /^Visited "http:\/\/localhost:\d+\/index\.html" but got no response\.$/,
  /^net::ERR_CONNECTION_REFUSED at http:\/\/localhost:\d+\/index\.html$/,
];
export const isStartupError = (error: unknown): boolean =>
  error instanceof Error && STARTUP_ERRORS.some(pattern => pattern.test(error.message));

export async function withStartupRetry(
  task: RenderTask, render: (attempt: RenderAttempt) => Promise<string>,
): Promise<string> {
  let started = false; // a frame has rendered or the file is being published: too late to start over
  const run = async (concurrency?: number): Promise<string> => {
    task.signal.throwIfAborted();
    // A signal per attempt, so listeners of a failed one don't stay on the job's.
    const abort = new AbortController();
    const forwardCancel = (): void => abort.abort(task.signal.reason);
    task.signal.addEventListener('abort', forwardCancel, {once: true});
    let ended = false;
    try {
      return await render({
        signal: abort.signal,
        concurrency,
        report: (progress, renderedFrames) => {
          if (ended) return;
          if (progress > 0 || renderedFrames > 0) started = true;
          task.report(progress);
        },
        claimOutput: () => {
          started = true;
          task.claimOutput();
        },
      });
    } finally {
      ended = true;
      task.signal.removeEventListener('abort', forwardCancel);
    }
  };
  try {
    return await run();
  } catch (error) {
    if (started || task.signal.aborted || !isStartupError(error)) throw error;
    return run(1); // a single page: slower, but one visit instead of many at once
  }
}
