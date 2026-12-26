// Desktop's notices about a cut that isn't on disk: beside the video with Retry, and over the other screens
// while the editor is out of sight.
import React from 'react';
import {HttpError} from '../api.ts';
import '../saveFailure.css';

const SYSTEM_ERROR = /^(E[A-Z]+): ([^,]+)/; // Node's own, which goes on to name a private path

export function saveFailureReason(error: unknown): string {
  // 502 and 503 are the desktop app answering in place of a server that has stopped.
  if (!(error instanceof HttpError) || error.status === 502 || error.status === 503) return 'Cue didn’t answer.';
  const [, code, reason] = SYSTEM_ERROR.exec(error.message) ?? [];
  if (code === 'ENOSPC') return 'This Mac’s disk is full. Free up some space first.';
  return reason ? `The Mac reported: ${reason}.` : error.message;
}

export function SaveFailure({reason, saving, onRetry}: {reason: string; saving: boolean; onRetry: () => void}): React.ReactElement {
  return <div className="banner error save-failure" role="alert">
    <span>Your latest changes are still here, but they aren’t saved. {reason}</span>
    <button type="button" disabled={saving} onClick={onRetry}>Retry</button>
  </div>;
}

export function HiddenSaveProblem({title, conflict, onOpen}: {title: string; conflict: boolean; onOpen: () => void}): React.ReactElement {
  return <div className="cue-app-notice hidden-save-problem" role="alert">
    <span>{conflict
      ? `“${title}” has unsaved changes. Choose which version to keep.`
      : `The latest changes to “${title}” aren’t saved.`}</span>
    <button type="button" className="cue-pill" onClick={onOpen}>Open video</button>
  </div>;
}
