import {accessSync, constants, realpathSync, statSync} from 'node:fs';
import path from 'node:path';
import {DESKTOP, STUDIO} from './paths.ts';

export class DesktopResourceError extends Error {}

// Only the app's own files may serve as packaged tools. Reject links out of the
// bundle, including a redirected parent directory, before launching anything.
export function desktopResource(name: string, kind: 'executable' | 'document'): string {
  if (!DESKTOP) throw new DesktopResourceError('Cue Desktop is missing its app directory. Restart Cue and try again.');
  const file = path.join(STUDIO, name);
  try {
    const root = realpathSync(STUDIO);
    const actual = realpathSync(file);
    const stat = statSync(actual);
    if (!actual.startsWith(root + path.sep) || path.relative(root, actual) !== name || !stat.isFile() || !stat.size) {
      throw new Error('Invalid app resource');
    }
    accessSync(actual, kind === 'executable' ? constants.X_OK : constants.R_OK);
    return file;
  } catch (cause) {
    throw new DesktopResourceError(`Cue Desktop can’t use ${name}. Reinstall Cue and try again.`, {cause});
  }
}
