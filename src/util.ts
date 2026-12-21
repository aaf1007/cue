import type {EditDoc} from '../shared/types.ts';

// Ids for new clips (c…) and texts (t…): time, a counter and a random tail, so ids made in the same
// millisecond (a split copying several texts) never clash.
let n = 0;
export const newId = (prefix = 'c') => `${prefix}${Date.now().toString(36)}${(n++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 4)}`;

// JSON with sorted keys, so two docs compare equal whatever order their keys were written in.
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

// What differs between two edits, in edit.json's words: the ids of texts and clips added, removed or
// changed, then 'clip order', 'text order' and any other top-level field (style, notes...).
export function editChanges(a: EditDoc, b: EditDoc): string[] {
  const out: string[] = [];
  for (const key of ['texts', 'clips'] as const) {
    const before = new Map<string, string>(a[key].map((x) => [x.id, canon(x)]));
    const after = new Map<string, string>(b[key].map((x) => [x.id, canon(x)]));
    for (const [id, json] of after) if (before.get(id) !== json) out.push(id);
    for (const id of before.keys()) if (!after.has(id)) out.push(id);
    const order = (m: Map<string, string>, other: Map<string, string>) => [...m.keys()].filter((id) => other.has(id)).join();
    if (order(before, after) !== order(after, before)) out.push(key === 'clips' ? 'clip order' : 'text order');
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k !== 'texts' && k !== 'clips' && canon((a as Record<string, unknown>)[k]) !== canon((b as Record<string, unknown>)[k])) out.push(k);
  }
  return out;
}

// A press on the video or the timeline takes focus away from a field (the chat box, an Inspector
// input), so the editor's keys work after it. Those handlers preventDefault, which would otherwise
// leave focus where it was.
export function releaseFocus() {
  const a = document.activeElement;
  if (a instanceof HTMLElement && a.matches('input, textarea, select, [contenteditable]')) a.blur();
}
