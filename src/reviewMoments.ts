import {focusFrame} from '../shared/assistant.ts';
import {clipSpans, textName} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {canon} from './util.ts';

type ReviewMoment = {frame: number; label: string};

// The same timeline frame is compared on both sides. Seeking to the moved
// clip's id on each side would show the same shot twice after a reorder.
export function reviewMoments(before: EditDoc, after: EditDoc): ReviewMoment[] {
  const moments: ReviewMoment[] = [];
  const original = clipSpans(before);
  const changed = clipSpans(after);
  for (let i = 0; i < Math.max(original.length, changed.length); i++) {
    const from = original[i];
    const to = changed[i];
    if (canon(from?.clip) === canon(to?.clip)) continue;
    const name = (path?: string) => path?.split('/').at(-1) || '—';
    const label = from?.clip.src === to?.clip.src
      ? 'Shot ' + (i + 1) + ' · ' + name(to?.clip.src)
      : name(from?.clip.src) + ' → ' + name(to?.clip.src);
    moments.push({frame: to?.from ?? from.from, label});
  }
  const was = new Map(before.texts.map(text => [text.id, text]));
  const next = new Map(after.texts.map(text => [text.id, text]));
  for (const id of new Set([...was.keys(), ...next.keys()])) {
    const old = was.get(id);
    const text = next.get(id);
    if (canon(old) === canon(text)) continue;
    const target = {kind: 'text' as const, id};
    const frame = focusFrame(after, target) ?? focusFrame(before, target);
    if (frame == null) continue;
    const label = (text ? text.kind : 'Remove ' + old!.kind) + ' · ' + textName(text ?? old!);
    moments.push({frame, label});
  }
  return moments.sort((a, b) => a.frame - b.frame);
}
