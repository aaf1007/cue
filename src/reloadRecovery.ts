// A page being left can only save with a keepalive request, and the browser refuses one whose body is
// over 64 KiB. An unsaved cut that is larger, whose save failed or may not get through, or whose editor has
// closed is kept in this tab's sessionStorage instead, for the project's next load here to ask about. A last
// resort: closing the tab may clear it, so the editor warns first.
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {canon} from './util.ts';

const KEEPALIVE_BYTES = 64 * 1024;

// base: the hash of the edit.json the cut was based on.
export type Recovery = {project: string; base: string; edit: EditDoc};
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

const keyOf = (project: string): string => `studio.recovery.${project}`;
const stashed = new Set<string>(); // the projects whose cut this page put in storage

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
  leftover.set(project, {...draft(), order});
  return true;
}

export function stashRecovery(recovery: Recovery): void {
  try {
    sessionStorage.setItem(keyOf(recovery.project), JSON.stringify(recovery));
    stashed.add(recovery.project);
  } catch {} // off or full: the browser's warning was the only safeguard
}

// The page is being left: keep the closed editors' cuts, a project's latest last.
export function stashClosed(): void {
  for (const [project, {edit, base}] of leftover) stashRecovery({project, base, edit});
  for (const [project, draft] of closing) {
    const {edit, base} = draft();
    stashRecovery({project, base, edit});
  }
}

function dropRecovery(project: string): void {
  try {
    sessionStorage.removeItem(keyOf(project));
  } catch {}
}

// The page came back (back/forward cache) with its cuts still in memory: what it put in storage is stale.
// One from an earlier load, for a project not opened since, stays.
export function dropStashed(): void {
  stashed.forEach(dropRecovery);
  stashed.clear();
}

// The cut kept for this project, handed over once: it leaves storage as it is read, so it can't come back
// stale (the editor keeps it again if the page is left before it is saved or given up). Null when there is
// none, it isn't a sound cut of this project, or the disk has it already (the save got through after all).
export function takeRecovery(project: string, disk: EditDoc): Recovery | null {
  try {
    const stored = sessionStorage.getItem(keyOf(project));
    if (stored === null) return null;
    dropRecovery(project);
    const kept = JSON.parse(stored) as Partial<Recovery> | null;
    if (kept?.project !== project || typeof kept.base !== 'string') return null;
    if (kept.edit?.version !== 2 || !Array.isArray(kept.edit.texts)) return null;
    const {edit} = normalizeEdit(kept.edit); // read as the server reads edit.json; throws without clips[]
    if (!edit.clips.every(({id, src}) => typeof id === 'string' && id && typeof src === 'string' && src)) return null;
    return canon(edit) === canon(disk) ? null : {project, base: kept.base, edit};
  } catch {
    return null;
  }
}
