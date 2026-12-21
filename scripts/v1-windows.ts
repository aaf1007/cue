// When each word shows in a version 1 doc, written straight from the live v1 Vlog.tsx (the one frozen
// in the sandbox's studio-v1). check-texts.ts tests normalizeEdit() against this, so the check isn't
// the code checking itself. Version 1's rules:
// - Big titles: the opening one, then each clip's own (from that clip's start, in clip order), a clip's
//   one cut short so it clears before the end card; a title with no frames is dropped.
// - Clip words (label, caption) wait until every title over the clip's start is gone (one pass over the
//   titles in that order) and clear before the end card. A bubble starts 0.15 s after them and runs to
//   the clip's end.
// - A label equal to the previous clip's (same time and text), or a caption equal to the previous clip's,
//   is held: it doesn't rise or pop again, when this clip's words start with it and the previous clip's
//   showed.
// - A popup starts `at` seconds (0.25) into its clip and stays `seconds` (2), cut short before the end
//   card, and is drawn only when that leaves more than 6 frames.
// - Drawn in this order, later on top: clip words (label, caption, bubble, clip by clip), popups, the
//   titles, the end card.
import {clipFrames, type EditDocV1, type TextKind} from '../shared/types.ts';

export type V1Text = {
  id: string;
  kind: TextKind;
  from: number;
  len: number; // 0: never shown
  words: Record<string, string>; // the text's words, by the v2 field that holds them
  fields?: Record<string, unknown>; // other v1 fields a v2 text must carry over (a popup's y)
  held?: boolean; // a label or caption that continues the previous clip's: no new rise or pop
};

const sameLabel = (a?: {time?: unknown; text?: unknown} | null, b?: {time?: unknown; text?: unknown} | null) => !!a && !!b && a.time === b.time && a.text === b.text;

export function v1Texts(doc: EditDocV1): V1Text[] {
  const fps = doc.fps;
  let at0 = 0;
  const seqs = doc.clips.map((c) => {
    const len = clipFrames(c, fps);
    const start = at0;
    at0 += len;
    return {c, len, start};
  });
  const total = at0;
  const titleFrames = doc.title ? Math.round(doc.title.seconds * fps) : 0;
  const endFrames = doc.endCard ? Math.min(total, Math.round(doc.endCard.seconds * fps)) : 0;
  const clipTitleFrames = (c: (typeof seqs)[number]['c'], start: number) => Math.min(Math.round(c.title!.seconds * fps), total - endFrames - start);
  const titles = [
    ...(doc.title && titleFrames > 0 ? [{from: 0, frames: titleFrames}] : []),
    ...seqs.flatMap(({c, start}) => (c.title?.text ? [{from: start, frames: clipTitleFrames(c, start)}] : [])),
  ].filter((t) => t.frames > 0);
  const spans = seqs.map(({start, len}) => {
    let at = start;
    for (const t of titles) if (t.from <= at && at < t.from + t.frames) at = t.from + t.frames;
    return {textFrom: at - start, textLen: Math.min(len, total - endFrames - start) - (at - start)};
  });

  const out: V1Text[] = [];
  const never = {from: 0, len: 0};
  seqs.forEach(({c, len, start}, i) => {
    const {textFrom, textLen} = spans[i];
    const prev = seqs[i - 1];
    const carried = !!prev && textFrom === 0 && spans[i - 1].textLen > 0;
    const held = carried && sameLabel(prev.c.label, c.label);
    const capHeld = carried && !!c.caption && prev.c.caption === c.caption;
    const win = textLen > 0 ? {from: start + textFrom, len: textLen} : never;
    if (c.label) out.push({id: `${c.id}.label`, kind: 'label', ...win, words: {time: c.label.time ?? '', text: c.label.text ?? ''}, held});
    if (c.caption) out.push({id: `${c.id}.caption`, kind: 'caption', ...win, words: {text: c.caption}, held: capHeld});
    if (c.bubble) {
      // <Sequence from={textFrom + round(0.15 fps)}> with no duration, inside the clip's Sequence.
      const b = textFrom + Math.round(0.15 * fps);
      out.push({id: `${c.id}.bubble`, kind: 'bubble', ...(textLen > 0 && b < len ? {from: start + b, len: len - b} : never), words: {text: c.bubble}});
    }
  });
  for (const {c, start} of seqs) {
    const p = c.popup;
    if (!p || typeof p !== 'object') continue;
    const from = start + Math.round((p.at ?? 0.25) * fps);
    const frames = Math.min(Math.round((p.seconds ?? 2) * fps), total - endFrames - from);
    out.push({
      id: `${c.id}.popup`, kind: 'popup', ...(p.text && frames > 6 ? {from, len: frames} : never),
      words: {text: p.text ?? '', bar: p.title ?? '', button: p.button ?? ''}, fields: {y: p.y},
    });
  }
  if (doc.title) out.push({id: 'title', kind: 'title', ...(titleFrames > 0 ? {from: 0, len: titleFrames} : never), words: {text: doc.title.text ?? '', sub: doc.title.sub ?? ''}});
  for (const {c, start} of seqs) {
    if (!c.title || typeof c.title !== 'object') continue;
    const frames = c.title.text ? clipTitleFrames(c, start) : 0;
    out.push({id: `${c.id}.title`, kind: 'title', ...(frames > 0 ? {from: start, len: frames} : never), words: {text: c.title.text ?? '', sub: c.title.sub ?? ''}});
  }
  if (doc.endCard) out.push({id: 'end', kind: 'end', ...(endFrames > 0 ? {from: total - endFrames, len: endFrames} : never), words: {text: doc.endCard.text ?? ''}});
  return out;
}

// Why a migrated text needed its timing written out, in words, for the migration table.
export function describeV1(t: V1Text, doc: EditDocV1): string {
  const fps = doc.fps;
  if (t.kind === 'end' || t.id === 'title') return t.len ? 'as before' : 'never shown';
  const clipId = t.id.slice(0, t.id.lastIndexOf('.'));
  let start = 0;
  let len = 0;
  for (const c of doc.clips) {
    const n = clipFrames(c, fps);
    if (String(c.id) === clipId) { // (a hand-written doc may number its clips)
      len = n;
      break;
    }
    start += n;
  }
  const total = doc.clips.reduce((n, c) => n + clipFrames(c, fps), 0);
  const endStart = total - (doc.endCard ? Math.min(total, Math.round(doc.endCard.seconds * fps)) : 0);
  const sec = (f: number) => `${+(f / fps).toFixed(2)} s`;
  if (t.kind === 'popup' || t.kind === 'title') {
    if (!t.len) {
      if (!t.words.text) return t.kind === 'popup' ? 'never shown: no message' : 'never shown: no words';
      return t.kind === 'popup' ? 'never shown: 6 frames or fewer, after any cut by the end card (v1 drew a popup only from 7 frames)' : 'never shown: no length, or the end card covers it';
    }
    return t.from + t.len < endStart || t.from + t.len > endStart ? `${sec(t.len)} from ${sec(t.from - start)} into the clip` : `cut short by the end card after ${sec(t.len)}`;
  }
  if (!t.len) {
    if (start >= endStart) return 'never shown: the end card covers the clip';
    if (t.kind === 'bubble') return "never shown: the clip ends before the bubble's 0.15 s delay, or a title covers it";
    return 'never shown: titles cover the whole clip';
  }
  const parts: string[] = [];
  const late = t.from - start;
  const delay = t.kind === 'bubble' ? Math.round(0.15 * fps) : 0;
  if (late > delay) parts.push(`waits ${sec(late - delay)} for the titles${delay ? ' and 0.15 s more (the bubble delay)' : ''}, then shows for ${t.len} frames`);
  else if (late > 0) parts.push(`pops ${late} frames into the clip (the 0.15 s bubble delay)`);
  if (t.from + t.len < start + len) parts.push(`cut by the end card after ${sec(t.len)}`);
  return parts.join('; ') || 'whole clip';
}
