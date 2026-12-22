// A page being left can only save with a keepalive request: the browser refuses one whose body is over
// 64 KiB, and the page is gone before it knows whether a smaller one, or a save already out, got through. So
// every unsaved cut is also kept in this tab's sessionStorage, for the project's next load here to compare
// with the disk and ask about if they differ. Best effort: storage may be off or full, and closing the tab may
// clear it, so the editor still warns first when a save is unlikely to get through.
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {canon} from './util.ts';

const KEEPALIVE_BYTES = 64 * 1024;

// base: the hash of the edit.json the cut was based on. older: a closed editor's cut, also unsaved, to ask
// about instead if this one turns out to be on disk.
export type Recovery = {project: string; base: string; edit: EditDoc; older?: {base: string; edit: EditDoc}};
// An unsaved cut in this page. recovered: it came from storage and hasn't been saved since, so it's asked about.
export type Draft = {edit: EditDoc; base: string; recovered: boolean};

// Changes that couldn't be saved as their editor closed (edit.json changed on disk just then, or the
// server didn't answer), by project. They come back on screen when the project next opens: saved as usual
// if the file hasn't changed since, otherwise with the banner. order: which editor closed later.
export const leftover = new Map<string, Draft & {order: number}>();
// Closed editors whose last save has no answer yet, always later than the project's leftover. Read when
// needed: an earlier save still out can move the base.
export const closing = new Map<string, () => Draft>();
let closings = 0;

const PREFIX = 'studio.recovery.';
const keyOf = (project: string): string => PREFIX + project;
const known = new Map<string, string>(); // what this page last put in storage or read there, by project
const taken = new Map<string, number>(); // projects whose cut a later page dealt with, and the editors closed by then

// Measures the body api.saveEdit sends. It writes out the whole cut, so only ask while leaving.
export function outgrowsKeepalive(edit: EditDoc): boolean {
  return new TextEncoder().encode(JSON.stringify(edit)).length > KEEPALIVE_BYTES;
}

// An editor closed with unsaved changes. save: its last save, left out when none may go out (its banner
// waits). True when the cut had to be kept. An older editor's late failure never replaces a later cut.
export async function keepUnlessSaved(project: string, draft: () => Draft, save?: Promise<boolean>): Promise<boolean> {
  const order = ++closings;
  if (save) {
    closing.set(project, draft);
    const saved = await save;
    if (closing.get(project) === draft) closing.delete(project);
    if (saved) return false;
  } else closing.delete(project); // an older cut, even with its save still out
  if ((leftover.get(project)?.order ?? 0) > order) return false;
  const cut = draft();
  leftover.set(project, {...cut, recovered: cut.recovered || order <= (taken.get(project) ?? 0), order});
  return true;
}

function keptText(project: string): string | null {
  try {
    return sessionStorage.getItem(keyOf(project));
  } catch {
    return null;
  }
}

// Storage holds a cut this page doesn't know: from before a reload, or from a later page than this one.
export function keptElsewhere(project: string): boolean {
  const text = keptText(project);
  return text !== null && text !== known.get(project);
}

export function stashRecovery(recovery: Recovery): void {
  if (keptElsewhere(recovery.project)) return; // later than anything here, and not offered yet
  try {
    const text = JSON.stringify(recovery);
    sessionStorage.setItem(keyOf(recovery.project), text);
    known.set(recovery.project, text);
  } catch {} // off or full: only the save sent on leaving, or the browser's warning, is left
}

// The closed editors' unsaved cut of a project: the one known not to have been saved, else the one whose save is
// still out.
export function closedDraft(project: string): {base: string; edit: EditDoc} | undefined {
  const draft = leftover.get(project) ?? closing.get(project)?.();
  return draft && {base: draft.base, edit: draft.edit};
}

// The page is being left: keep the closed editors' cuts, a project's latest first in line.
export function stashClosed(): void {
  for (const [project, {edit, base}] of leftover) stashRecovery({project, base, edit});
  for (const [project, draft] of closing) {
    const {edit, base} = draft();
    stashRecovery({project, base, edit, ...(leftover.has(project) ? {older: closedDraft(project)} : {})});
  }
}

// The projects with a cut in storage, for the app to name until they are opened.
export function recoverable(): string[] {
  try {
    const keys = Array.from({length: sessionStorage.length}, (_, i) => sessionStorage.key(i));
    return keys.flatMap((key) => (key?.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : [])).sort();
  } catch {
    return [];
  }
}

// The cut was saved, given up, or can't be shown: it must not come back. One this page never had (a later page in
// this tab kept it, and Back came here) stays.
export function dropRecovery(project: string): void {
  try {
    if (keptText(project) === known.get(project)) sessionStorage.removeItem(keyOf(project));
  } catch {}
  known.delete(project);
}

// The page came back (back/forward cache) with its cuts still in memory: what it put in storage is stale. If that is
// gone or changed, a later page in this tab saved the cut, gave it up or went on from it: it isn't saved unasked.
export function dropStashed(): void {
  for (const project of [...known.keys()]) {
    if (keptText(project) !== known.get(project)) {
      taken.set(project, closings);
      const left = leftover.get(project);
      if (left) left.recovered = true;
    }
    dropRecovery(project);
  }
}

// The open editor's cut was dealt with by a later page. True once: the editor then asks.
export const wasTaken = (project: string): boolean => taken.delete(project);

// Runs `back` when Back or Forward returns to this page as it was left. Not at once: the page being left may keep its
// cut only after this one shows. Returns how to stop listening.
export function onReturn(back: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onShow = (ev: PageTransitionEvent): void => {
    if (ev.persisted) timer = setTimeout(back, 300); // before an edit made now is saved
  };
  window.addEventListener('pageshow', onShow);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('pageshow', onShow);
  };
}

// A kept cut to ask about, or null when it isn't a sound one or the disk has it already (its save got through).
function unsavedCut(project: string, kept: Partial<Recovery> | undefined, disk: EditDoc): Recovery | null {
  if (typeof kept?.base !== 'string') return null;
  if (kept.edit?.version !== 2 || !Array.isArray(kept.edit.texts)) return null;
  const {edit} = normalizeEdit(kept.edit); // read as the server reads edit.json; throws without clips[]
  if (!edit.clips.every(({id, src}) => typeof id === 'string' && id && typeof src === 'string' && src)) return null;
  return canon(edit) === canon(disk) ? null : {project, base: kept.base, edit};
}

function fromText(project: string, text: string, disk: EditDoc): Recovery | null {
  try {
    const kept = JSON.parse(text) as Partial<Recovery> | null;
    return kept?.project === project ? unsavedCut(project, kept, disk) ?? unsavedCut(project, kept.older, disk) : null;
  } catch {
    return null; // not one this app wrote
  }
}

// Whether storage has a cut of this project that the disk doesn't, only looking.
export function stillUnsaved(project: string, disk: EditDoc): boolean {
  const text = keptText(project);
  return text !== null && !!fromText(project, text, disk);
}

// The cut kept for this project, or null when there is none to ask about. It stays in storage until the creator
// chooses (dropRecovery): a tab that crashes or is reloaded before that asks again.
export function readRecovery(project: string, disk: EditDoc): Recovery | null {
  const text = keptText(project);
  if (text === null) return null;
  known.set(project, text);
  const found = fromText(project, text, disk);
  if (!found) dropRecovery(project);
  return found;
}
