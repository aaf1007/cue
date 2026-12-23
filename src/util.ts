import {canon} from '../shared/comparison.ts';
import {textName} from '../shared/texts.ts';
import type {EditDoc, MediaInfo, TextItem} from '../shared/types.ts';

// Ids for new clips (c…) and texts (t…): time, a counter and a random tail, so ids made in the same
// millisecond (a split copying several texts) never clash.
let n = 0;
export const newId = (prefix = 'c') => `${prefix}${Date.now().toString(36)}${(n++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 4)}`;

export {canon};

// The recordings' names as the media lists show them. Two that differ only in their extension (a take exported
// again as another format) keep it, so they can be told apart.
export function sourceNames(media: readonly Pick<MediaInfo, 'src'>[]): (src: string) => string {
  const bare = (src: string): string => src.replace(/^raw\//, '').replace(/\.[^.]+$/, '');
  const alike = new Map<string, number>();
  for (const {src} of media) alike.set(bare(src).toLowerCase(), (alike.get(bare(src).toLowerCase()) ?? 0) + 1);
  return (src) => ((alike.get(bare(src).toLowerCase()) ?? 0) > 1 ? src.replace(/^raw\//, '') : bare(src));
}

// A text's name as it reads on the video, without the *stars* that mark its highlighted words, or a checklist's [x].
export const plainName = (t: TextItem): string => {
  const name = textName(t).replace(/\*([^*]+)\*/g, '$1');
  return t.card === 'checklist' ? name.replace(/\[[ x]?\] ?/gi, '') : name;
};

// What differs between two edits, in edit.json's words: the ids of texts, clips, sounds and comments added, removed or
// changed, then 'clip order', 'text order' and any other top-level field (style, notes...).
export function editChanges(a: EditDoc, b: EditDoc): string[] {
  const out: string[] = [];
  const lists = ['texts', 'clips', 'sounds', 'comments'] as const;
  for (const key of lists) {
    const before = new Map<string, string>((a[key] ?? []).map((x) => [x.id, canon(x)]));
    const after = new Map<string, string>((b[key] ?? []).map((x) => [x.id, canon(x)]));
    for (const [id, json] of after) if (before.get(id) !== json) out.push(id);
    for (const id of before.keys()) if (!after.has(id)) out.push(id);
    const order = (m: Map<string, string>, other: Map<string, string>) => [...m.keys()].filter((id) => other.has(id)).join();
    if ((key === 'clips' || key === 'texts') && order(before, after) !== order(after, before)) out.push(key === 'clips' ? 'clip order' : 'text order'); // the order of the others says nothing
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!lists.some((key) => key === k) && canon((a as Record<string, unknown>)[k]) !== canon((b as Record<string, unknown>)[k])) out.push(k);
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
