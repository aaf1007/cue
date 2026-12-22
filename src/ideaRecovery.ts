// Ideas changes that weren't on disk as the page was left: a copy for this tab only (sessionStorage), offered when
// the board next loads. Best effort: storage can be off or full, and closing the tab can drop it.
import {canon} from '../shared/comparison.ts';
import type {IdeasDoc} from '../shared/types.ts';
import {couldNotKeep, startingOver} from './startOver.ts';

// `base`: the hash of the ideas.json the change started from. `recovered`: it comes from before a reload and waits
// for a choice, so it is never saved by itself.
export type IdeasDraft = {doc: IdeasDoc; base: string; recovered?: boolean};

const KEY = 'studio.ideasDraft';

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isShot = (value: unknown): boolean => isObject(value) && typeof value.text === 'string';
// What the board needs to show an idea. A hand-written ideas.json may leave the rest out, which is no reason to
// drop the whole copy.
const isIdea = (value: unknown): boolean => isObject(value) &&
  ['id', 'title', 'template', 'status'].every((key) => typeof value[key] === 'string') &&
  ['pillar', 'hook', 'script', 'project', 'created'].every((key) => value[key] == null || typeof value[key] === 'string') &&
  Array.isArray(value.shots) && value.shots.every(isShot);
const isIdeasDoc = (value: unknown): value is IdeasDoc =>
  isObject(value) && value.version === 1 && Array.isArray(value.ideas) && value.ideas.every(isIdea);

export const sameIdeas = (a: IdeasDoc, b: IdeasDoc): boolean => canon(a) === canon(b);

export function keepDraft({doc, base}: IdeasDraft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({doc, base}));
  } catch { // off or full
    couldNotKeep();
  }
}

export function readDraft(): IdeasDraft | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    if (!isObject(value) || typeof value.base !== 'string' || !isIdeasDoc(value.doc)) return null;
    return {doc: value.doc, base: value.base, recovered: true};
  } catch {
    return null;
  }
}

// Saved or discarded: it must not come back.
export function forgetDraft(): void {
  if (startingOver()) return; // what is kept there now is a later page's
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}
