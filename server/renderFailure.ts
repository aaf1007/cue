// What the editor says about a failed export: where it stopped and what to try next. Terminal output and
// local paths stay in the server log.
import path from 'node:path';
import {clipSpans} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {isStartupError} from './renderRecovery.ts';

const DISK_FULL = /\b(?:ENOSPC|EDQUOT)\b|no space left on device|disk quota exceeded/i;
export function diskSpaceFailure(error: unknown): string | undefined {
  // The encoder can wrap the filesystem error. Only return fixed advice,
  // never the underlying error's command line, path or authenticated URL.
  for (let depth=0; error!=null && depth<6; depth++) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code==='ENOSPC' || code==='EDQUOT' || DISK_FULL.test(error instanceof Error ? error.message : String(error))) {
      return 'Not enough disk space. Free up some space, then export again.';
    }
    if (!(error instanceof Error)) break;
    error = error.cause;
  }
}
const UNREADABLE_MEDIA = /moov atom not found|Invalid data found when processing input/;
// A failed command with its arguments, or a stack trace. Any other message is shown as it is.
const TERMINAL_OUTPUT = /^(?:Command|FFmpeg) (?:failed|quit|timed out|was killed)\b|\n\s+at .+:\d+:\d+/;

// The shot drawn at an output frame, or null when that isn't a frame of this cut.
function shotAt(edit: EditDoc, frame: unknown): string | null {
  if (typeof frame !== 'number' || !Number.isInteger(frame)) return null;
  const span = clipSpans(edit).find(({from, len}) => frame >= from && frame < from + len);
  return span ? `shot ${span.index + 1} (${path.basename(span.clip.src)})` : null;
}

export function explainRenderFailure(error: unknown, edit: EditDoc): string {
  const message = error instanceof Error ? error.message : String(error);
  const space = diskSpaceFailure(error);
  if (space) return space;
  if (isStartupError(error)) return "The export page didn't open. Export again. If it keeps happening, restart Studio.";
  if (UNREADABLE_MEDIA.test(message)) {
    // The frame says where the export stopped. The unreadable file could still be another one playing there.
    const shot = shotAt(edit, error instanceof Error && 'frame' in error ? error.frame : null);
    return shot
      ? `At ${shot}, a media file could not be read. Check that recording first. Reimport a complete copy or replace it, then export again.`
      : 'A media file could not be read. Check that your recordings play, reimport or replace any damaged one, then export again.';
  }
  if (TERMINAL_OUTPUT.test(message)) {
    return 'The renderer stopped with an error. Export again. If it keeps happening, check the terminal running Studio for details.';
  }
  return message;
}
