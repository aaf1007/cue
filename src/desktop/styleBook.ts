import {isStarter, STARTER_STYLES, StyleError, validateDesktopStyle, type DesktopStyle} from '../../shared/desktopStyle.ts';

const key = 'cue.desktop.styles.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

function readBook(storage?: Store): {history: DesktopStyle[]; latest: Map<string, DesktopStyle>} {
  try {
    const history: unknown = JSON.parse((storage ?? localStorage).getItem(key) ?? '[]');
    if (!Array.isArray(history)) throw new StyleError('Expected a list of styles.');
    const latest = new Map<string, DesktopStyle>();
    for (const style of history) {
      validateDesktopStyle(style);
      if (isStarter(style.id) || style.version !== (latest.get(style.id)?.version ?? 0) + 1)
        throw new StyleError('Invalid style history.');
      latest.delete(style.id);
      latest.set(style.id, style);
    }
    return {history, latest};
  } catch (cause) {
    throw new StyleError('Could not read personal styles. The saved data was left untouched.', {cause});
  }
}

export function loadStyles(storage?: Store): DesktopStyle[] {
  return [...Array.from(readBook(storage).latest.values()).reverse(), ...STARTER_STYLES];
}

export function saveStyle(style: DesktopStyle, storage?: Store): DesktopStyle[] {
  validateDesktopStyle(style);
  const {history, latest} = readBook(storage);
  if (isStarter(style.id)) throw new StyleError('Duplicate a starter to customize it.');
  if ((latest.get(style.id)?.version ?? 0) + 1 !== style.version)
    throw new StyleError('This style changed. Reopen it or save a copy.');
  const snapshot = structuredClone(style);
  try {
    (storage ?? localStorage).setItem(key, JSON.stringify([...history, snapshot]));
  } catch (cause) {
    throw new StyleError('Could not save the style. Check available storage and try again.', {cause});
  }
  latest.delete(style.id);
  return [snapshot, ...Array.from(latest.values()).reverse(), ...STARTER_STYLES];
}
