// Spoken words follow the source frames through trims and speed changes. Keep their
// original times so a drag back across the first word can recover it exactly.
import {firstFrame} from './blur.ts';
import {afterMotionSplit} from './originalMotion.ts';
import {secondsFor} from './timing.ts';
import {clipSpeed, type Clip, type EditDoc, type TextFollow, type TextItem} from './types.ts';

export function splitCaption(item: TextItem, cut: number, start: number, fps: number): TextItem {
  const copy = afterMotionSplit(item, cut, cut - start);
  if (item.kind !== 'caption' || !item.follow) return copy;
  const {elapsed = 0, rate = 1} = item.follow.clock ?? {};
  const clock = {elapsed: elapsed + (cut - start) / fps * rate, rate};
  return {...copy, follow: {...item.follow, clock}};
}

type Change = {fps: number; trim: number; before: number; after: number};

function retimeCaption(item: TextItem, follow: TextFollow, {fps, trim, before, after}: Change): TextItem {
  const {clock, ...speech} = follow;
  const oldRate = clock?.rate ?? 1;
  const start = Math.round((item.start ?? 0) * fps);
  // Source frames from the new In to the original start of speech. Whole-clip
  // captions stay at zero. A later caption moves with the words until it hits zero.
  const origin = (start - (clock?.elapsed ?? 0) * fps / oldRate) * before - trim;
  const nextStart = item.start == null ? 0 : Math.max(0, Math.round(origin / after));
  const elapsed = (nextStart * after - origin) * oldRate / (fps * before);
  const rate = oldRate * after / before;
  const unchanged = !item.originalMotion?.split?.caption && Math.abs(elapsed) < 1e-10 && Math.abs(rate - 1) < 1e-10;
  const next: TextItem = {...item, follow: unchanged ? speech : {...speech, clock: {elapsed, rate}}};
  if (nextStart !== start) next.start = secondsFor(nextStart, fps);
  if (item.dur != null && before !== after) next.dur = item.dur * before / after;
  return next;
}

// The Inspector, either trim handle and proposed clip edits share this operation.
// A tail trim or a change of appearance leaves every caption untouched.
export function updateClip(edit: EditDoc, id: string, change: (clip: Clip) => Clip): EditDoc {
  const index = edit.clips.findIndex(c => c.id === id);
  if (index < 0) return edit;
  const old = edit.clips[index];
  const next = change(old);
  const clips = edit.clips.with(index, next);
  const {fps} = edit;
  const trim = firstFrame(next, fps) - firstFrame(old, fps);
  const before = clipSpeed(old);
  const after = clipSpeed(next);
  if (!trim && before === after) return {...edit, clips};
  if (next.visuals?.length) {
    // Anchor starts to speech. Inserts retain normal playback speed.
    const origin = (frame:number) => Math.round((frame * before - trim) / after);
    const visuals = next.visuals.flatMap((item,i) => {
      const start = origin(item.from);
      const nextStart = next.visuals?.[i+1]?.from;
      const end = Math.min(start + item.frames, nextStart == null ? Infinity : origin(nextStart));
      const from = Math.max(0, start);
      if (end <= from) return [];
      const source = item.kind === 'punch' ? item : {...item, in:item.in + (from - start) / fps};
      return [{...source, from, frames:end - from}];
    });
    clips[index] = {...next, visuals};
  }
  const texts = edit.texts.map(item => {
    if (item.kind !== 'caption' || item.clip !== id || !item.follow) return item;
    return retimeCaption(item, item.follow, {fps, trim, before, after});
  });
  return {...edit, clips, texts};
}
