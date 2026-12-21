// Which clips the Main track's speaker muted, per project, so its unmute brings back only those and a clip
// muted on purpose stays muted. Each mute-all adds the clips it mutes. A clip whose mute changes some other
// way is forgotten, so the speaker never undoes that choice: by hand (the clip panel's checkbox), by a write
// from outside (Claude's) while the project is open, or while it was closed (noticed when it opens). Each
// version of the edit keeps the memory it had, so undo and redo bring the memory back with the version. The
// latest is kept per browser, with the remembered clips' mutes as the editor last saw them.
import type {EditDoc} from '../../shared/types.ts';

type Kept = {ids: string[]; seen?: Record<string, boolean>};
const key = (project: string) => `studio.mutedHere.${project}`;

const read = (project: string): Kept => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key(project)) ?? 'null');
    if (Array.isArray(v)) return {ids: v.filter((x): x is string => typeof x === 'string')};
    if (v && typeof v === 'object' && Array.isArray((v as Kept).ids)) return v as Kept;
  } catch {}
  return {ids: []};
};

const write = (project: string, k: Kept) => {
  try {
    const s = JSON.stringify(k);
    if (!k.ids.length) localStorage.removeItem(key(project));
    else if (localStorage.getItem(key(project)) !== s) localStorage.setItem(key(project), s);
  } catch {}
};

const setIds = (project: string, ids: Iterable<string>) => write(project, {...read(project), ids: [...new Set(ids)]});

const byVersion = new WeakMap<EditDoc, readonly string[]>();

// The memory of the version on screen: its own (one that undo or redo brought back), else the latest (a
// version just made from the one on screen).
export const mutedHere = (project: string, doc: EditDoc): Set<string> => new Set(byVersion.get(doc) ?? read(project).ids);

// Each version once it's on screen (EditView): it keeps its memory, and the latest notes the remembered
// clips' mutes.
export const noteVersion = (project: string, doc: EditDoc) => {
  const ids = byVersion.get(doc) ?? read(project).ids;
  byVersion.set(doc, ids);
  const seen: Record<string, boolean> = {};
  for (const c of doc.clips) if (ids.includes(c.id)) seen[c.id] = !!c.muted;
  write(project, {ids: [...ids], seen});
};

// Mute-all: add the clips it mutes, and drop ids no longer in the video (deleted clips, undone splits).
export const rememberMuted = (project: string, doc: EditDoc, ids: string[]) => {
  const here = new Set(doc.clips.map((c) => c.id));
  setIds(project, [...[...mutedHere(project, doc)].filter((id) => here.has(id)), ...ids]);
};

// A split-off half or a duplicate is remembered like the clip it came from.
export const copyMuted = (project: string, doc: EditDoc, from: string, to: string) => {
  const ids = mutedHere(project, doc);
  if (ids.has(from)) setIds(project, [...ids, to]);
};

// A mute changed by hand.
export const forgetMuted = (project: string, doc: EditDoc, id: string) => {
  const ids = mutedHere(project, doc);
  if (ids.delete(id)) setIds(project, ids);
};

const unchanged = (was: boolean | undefined, doc: EditDoc, id: string) => {
  const c = doc.clips.find((x) => x.id === id);
  return !c || was === undefined || was === !!c.muted;
};

// A reload from disk while the project is open: forget each remembered clip whose mute the file changed.
export const forgetChangedMutes = (project: string, before: EditDoc, after: EditDoc) => {
  const was = new Map(before.clips.map((c) => [c.id, !!c.muted]));
  const ids = [...mutedHere(project, before)];
  const keep = ids.filter((id) => unchanged(was.get(id), after, id));
  if (keep.length !== ids.length) setIds(project, keep);
};

// The project opening: forget each remembered clip whose mute changed since the editor last saw it.
export const forgetUnseen = (project: string, doc: EditDoc) => {
  const k = read(project);
  if (!k.seen) return;
  const keep = k.ids.filter((id) => unchanged(k.seen?.[id], doc, id));
  if (keep.length !== k.ids.length) setIds(project, keep);
};
