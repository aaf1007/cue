import {recordingSources} from '../shared/visuals.ts';
// The undo history of the cut on screen, kept in this tab as the page goes, so that Back, Forward or a reload doesn't
// clear it. The next load of a project here takes it, if the cut it shows is the one that was left. Best effort:
// storage can be off or full, and no choice waits on it.
import type {EditDoc} from '../shared/types.ts';
import {foldSourceName} from '../shared/sourcePrivacy.ts';
import {canon} from './util.ts';

export type Steps = {past: EditDoc[]; future: EditDoc[]}; // the next undo and the next redo are last

const KEY = 'studio.undo';
const ROOM = 1_000_000; // characters for each direction: together well under what a tab may store

// The latest steps that fit, as a JSON list.
function latest(docs: EditDoc[]): string {
  const kept: string[] = [];
  let left = ROOM;
  for (let i = docs.length - 1; i >= 0; i--) {
    const text = JSON.stringify(docs[i]);
    left -= text.length;
    if (left < 0) break;
    kept.push(text);
  }
  return `[${kept.reverse().join()}]`;
}

export function keepSteps(project: string, edit: EditDoc, {past, future}: Steps): void {
  try {
    sessionStorage.removeItem(KEY);
    if (!past.length && !future.length) return;
    sessionStorage.setItem(KEY, `{"project":${JSON.stringify(project)},"edit":${JSON.stringify(edit)},"past":${latest(past)},"future":${latest(future)}}`);
  } catch {}
}

const isCut = (value: unknown): boolean => {
  const {version, clips, texts} = (value ?? {}) as Partial<EditDoc>;
  return version === 2 && Array.isArray(clips) && Array.isArray(texts);
};

export function stepsUseRecording(steps: Steps, src: string): boolean {
  const source = foldSourceName(src);
  const uses = (doc: EditDoc): boolean => [...recordingSources(doc)].some(src => foldSourceName(src) === source);
  return steps.past.some(uses) || steps.future.some(uses);
}

// On reload the Library can open before the editor has reclaimed its steps.
// Looking up a use must not consume the step that can still bring it back.
export function retainedHistoryOwner(src: string): string | undefined {
  try {
    const text = sessionStorage.getItem(KEY);
    if (!text) return;
    const kept = JSON.parse(text) as Steps & {project: string};
    if (stepsUseRecording(kept, src)) return kept.project;
  } catch {
    // An unreadable session can't be restored by takeSteps either.
    return;
  }
}

// The steps kept for this cut, or null. They are only for the first cut opened after the load, so they go either way.
export function takeSteps(project: string, edit: EditDoc): Steps | null {
  try {
    const text = sessionStorage.getItem(KEY);
    if (!text) return null;
    sessionStorage.removeItem(KEY);
    const kept = JSON.parse(text) as Steps & {project: string; edit: EditDoc};
    if (kept.project !== project || canon(kept.edit) !== canon(edit)) return null;
    return [kept.past, kept.future].every((docs) => Array.isArray(docs) && docs.every(isCut)) ? {past: kept.past, future: kept.future} : null;
  } catch {
    return null; // off, or not something this app wrote
  }
}
