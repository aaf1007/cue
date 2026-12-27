import {recordingSources} from '../shared/visuals.ts';
// A page being left can only save with a keepalive request: the browser refuses one whose body is over
// 64 KiB, and the page is gone before it knows whether a smaller one, or a save already out, got through. So
// browsers keep unsaved cuts in this tab's sessionStorage on pagehide. Desktop also needs to survive losing
// the renderer without pagehide, so it checkpoints in the app's localStorage while editing. Both are best
// effort: the next load compares with disk and asks before saving anything different.
import {normalizeEdit} from '../shared/texts.ts';
import {foldSourceName} from '../shared/sourcePrivacy.ts';
import type {EditDoc} from '../shared/types.ts';
import {couldNotKeep, startingOver} from './startOver.ts';
import {canon} from './util.ts';

const KEEPALIVE_BYTES = 64 * 1024;

// base: the hash of the edit.json the cut was based on. older: a closed editor's cut, also unsaved, to ask
// about instead if this one turns out to be on disk.
export type Recovery = {project: string; base: string; edit: EditDoc; older?: {base: string; edit: EditDoc}};
export type LostCutDraft = Pick<Recovery, 'project' | 'edit'>;
// An unsaved cut in this page. recovered: ask before saving it, even when its base is still on disk.
export type Draft = {edit: EditDoc; base: string; recovered: boolean};

// Changes that couldn't be saved as their editor closed (edit.json changed on disk just then, or the
// server didn't answer), by project. Browsers retry on reopen if the file hasn't changed. Desktop offers the
// same choice as after a restart. order: which editor closed later.
export const leftover = new Map<string, Draft & {order: number}>();
// Closed editors whose last save has no answer yet, always later than the project's leftover. Read when
// needed: an earlier save still out can move the base.
export const closing = new Map<string, () => Draft>();
let closings = 0;

const PREFIX = 'studio.recovery.';
const keyOf = (project: string): string => PREFIX + project;
const desktop = (): boolean => typeof location !== 'undefined' && location.protocol === 'cue:' && location.host === 'app';
const storage = (): Storage => desktop() ? localStorage : sessionStorage;

// An editor owns its draft until it saves, discards it, or another editor takes it over.
type Tracked = {editor: object; latest: Recovery; writtenAt: number; timer?: ReturnType<typeof setTimeout>};
const tracked = new Map<string, Tracked>();
const CHECKPOINT_MS = 200;

function checkpoint(draft: Tracked): void {
  clearTimeout(draft.timer);
  draft.timer = undefined;
  draft.writtenAt = Date.now();
  if (!startingOver()) stashRecovery(draft.latest);
}

// Keep the first change immediately. A continuous gesture must neither starve recovery nor serialize every frame.
export function trackDraft(recovery: Recovery, editor: object): void {
  if (!desktop() || startingOver()) return;
  const {project} = recovery;
  let draft = tracked.get(project);
  if (!draft || draft.editor !== editor) {
    clearTimeout(draft?.timer);
    closing.delete(project);
    draft = {editor, latest: recovery, writtenAt: 0};
    tracked.set(project, draft);
    return checkpoint(draft);
  }
  draft.latest = recovery;
  if (draft.timer !== undefined) return;
  const delay = draft.writtenAt + CHECKPOINT_MS - Date.now();
  if (delay <= 0) return checkpoint(draft);
  draft.timer = setTimeout(checkpoint, delay, draft);
}

// Saves are serialized within one editor. Acknowledging a previous edit moves the base of any later one.
export function savedDraft({project, edit, hash}: {project: string; edit: EditDoc; hash: string}, editor: object): void {
  if (!desktop()) return dropRecovery(project);
  const draft = tracked.get(project);
  if (draft?.editor !== editor) return;
  if (draft.latest.edit === edit) return dropRecovery(project);
  draft.latest = {...draft.latest, base: hash};
  checkpoint(draft);
}

// Measures the body api.saveEdit sends. It writes out the whole cut, so only ask while leaving.
export function outgrowsKeepalive(edit: EditDoc): boolean {
  return new TextEncoder().encode(JSON.stringify(edit)).length > KEEPALIVE_BYTES;
}

// An editor closed with unsaved changes. save: its last save, left out when none may go out (its banner
// waits). True when the cut had to be kept. An older editor's late failure never replaces a later cut.
export async function keepUnlessSaved(project: string, draft: () => Draft, save?: Promise<boolean>): Promise<boolean> {
  const order = ++closings;
  const current = tracked.get(project);
  if (current) checkpoint(current);
  if (save) {
    closing.set(project, draft);
    const saved = await save;
    if (closing.get(project) === draft) closing.delete(project);
    if (saved || (current && tracked.get(project) !== current)) return false;
  } else closing.delete(project); // an older cut, even with its save still out
  if ((leftover.get(project)?.order ?? 0) > order) return false;
  const cut = draft();
  leftover.set(project, {...cut, recovered: !!current || cut.recovered, order});
  return true;
}

export function stashRecovery(recovery: Recovery): void {
  try {
    storage().setItem(keyOf(recovery.project), JSON.stringify(recovery));
  } catch { // off or full: only the save sent on leaving, or the browser's warning, is left
    couldNotKeep();
  }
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
    const store = storage();
    const keys = Array.from({length: store.length}, (_, i) => store.key(i));
    return keys.flatMap((key) => (key?.startsWith(PREFIX) ? [key.slice(PREFIX.length)] : [])).sort();
  } catch {
    return [];
  }
}

// The cut was saved, given up, or can't be shown: it must not come back.
export function dropRecovery(project: string): void {
  if (startingOver()) return; // what is kept there now is a later page's
  clearTimeout(tracked.get(project)?.timer);
  if (tracked.delete(project)) closing.delete(project);
  try {
    storage().removeItem(keyOf(project));
  } catch {}
}

// A kept cut to ask about, or null when it isn't a sound one or the disk has it already (its save got through).
// disk: null when the saved cut is lost.
function unsavedCut(project: string, kept: Partial<Recovery> | undefined, disk: EditDoc | null): Recovery | null {
  if (typeof kept?.base !== 'string') return null;
  if (kept.edit?.version !== 2 || !Array.isArray(kept.edit.texts)) return null;
  const {edit} = normalizeEdit(kept.edit); // read as the server reads edit.json; throws without clips[]
  if (!edit.clips.every(({id, src}) => typeof id === 'string' && id && typeof src === 'string' && src)) return null;
  return disk && canon(edit) === canon(disk) ? null : {project, base: kept.base, edit};
}

function kept(project: string): string | null {
  try {
    // The previous editor may still be saving a cut that no longer fit in storage.
    const pending = tracked.get(project);
    if (pending && closing.has(project)) return JSON.stringify(pending.latest);
    return storage().getItem(keyOf(project));
  } catch {
    return null;
  }
}

function fromText(project: string, text: string, disk: EditDoc): Recovery | null {
  try {
    const value = JSON.parse(text) as Partial<Recovery> | null;
    return value?.project === project ? unsavedCut(project, value, disk) ?? unsavedCut(project, value.older, disk) : null;
  } catch {
    return null; // not one this app wrote
  }
}

// Whether storage has a cut of this project that the disk doesn't, only looking.
export function stillUnsaved(project: string, disk: EditDoc): boolean {
  const text = kept(project);
  return text !== null && !!fromText(project, text, disk);
}

// The cut kept for this project, or null when there is none to ask about. It stays in storage until the creator
// chooses (dropRecovery): a tab that crashes or is reloaded before that asks again.
export function readRecovery(project: string, disk: EditDoc): Recovery | null {
  const text = kept(project);
  if (text === null) return null;
  const found = fromText(project, text, disk);
  if (!found) dropRecovery(project);
  return found;
}

// The server checks saved cuts. A different video may still have an unsaved
// checkpoint in this renderer, including one kept behind an in-flight save.
export function draftUsesRecording(project: string, src: string): boolean {
  const name = foldSourceName(src);
  const uses = (edit?: EditDoc): boolean => [...recordingSources(edit)].some(src => foldSourceName(src) === name);
  if (uses(closedDraft(project)?.edit) || uses(tracked.get(project)?.latest.edit)) return true;
  try {
    const text = storage().getItem(keyOf(project));
    if (text === null) return false;
    const stored: Recovery = JSON.parse(text);
    return stored.project !== project || !stored.edit || uses(stored.edit) || uses(stored.older?.edit);
  } catch {
    return true;
  }
}

// The latest cut kept for a project whose edit.json is lost, exactly as it was kept. Never an older one. Only
// looks: the draft stays until the editor opens the project and finds it on disk (readRecovery).
export function lostCutDraft(project: string): LostCutDraft | null {
  try {
    const closed = closedDraft(project);
    const latest: Partial<Recovery> | null = closed ? {project, ...closed} : JSON.parse(kept(project) ?? 'null');
    if (latest?.project !== project || !latest.edit || !unsavedCut(project, latest, null)) return null;
    return {project, edit: latest.edit};
  } catch {
    return null;
  }
}

// The server read this draft back from disk. A copy still in this page would be asked about again. A later one stays.
export function restoredDraft({project, edit}: LostCutDraft): void {
  const left = leftover.get(project);
  if (left && canon(left.edit) === canon(edit)) leftover.delete(project);
}
