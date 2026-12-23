// The [studio] line sent with every chat message: what the creator is looking at, in the words
// edit.json uses, so Claude can resolve "this caption" or "here".
import {MOTION_KEYS} from '../shared/motion.ts';
import {LOOK_KEYS, checkEdit, clipAtFrame, clipTexts, hasOwnLength, textName, textSpan, textsAt} from '../shared/texts.ts';
import {totalFrames, type EditDoc, type TextItem} from '../shared/types.ts';
import type {Sel} from './components/EditView.tsx';

const sec = (frames: number, fps: number) => `${(frames / fps).toFixed(2)}s`;

export function describeText(edit: EditDoc, t: TextItem): string {
  const fps = edit.fps;
  const span = textSpan(edit, t);
  let when: string;
  if (t.kind === 'end') when = `end card, last ${t.dur ?? 1.5}s`;
  else if (t.clip) when = span ? `on ${t.clip} +${t.start ?? 0}s ${t.dur != null ? `for ${t.dur}s` : hasOwnLength(t.kind) ? 'for 2s' : 'to clip end'}` : `stuck to missing clip ${t.clip}`;
  else if (t.kind === 'title') when = `title, ${t.start ? `from ${t.start}s ` : ''}for ${t.dur ?? 2}s`;
  else when = `free, from ${t.start ?? 0}s for ${t.dur ?? 2}s`;
  const at = span && span.len > 0 ? `, ${sec(span.from, fps)}–${sec(span.from + span.len, fps)}` : span ? ', never shows' : '';
  const look = [...LOOK_KEYS, ...MOTION_KEYS].filter((k) => t[k] != null).map((k) => `${k}=${t[k]}`).join(' ') || 'default';
  return `${t.kind} "${textName(t)}", ${when}${at}${t.hidden ? ', hidden' : ''}, look ${look}`;
}

export function contextLine(edit: EditDoc, project: string, frame: number, sel: Sel): string {
  const fps = edit.fps;
  const at = clipAtFrame(edit, frame);
  const onScreen = textsAt(edit, frame).map((t) => t.id);
  let selected = 'none';
  if (sel?.kind === 'clip') {
    const c = edit.clips.find((x) => x.id === sel.id);
    if (c) selected = `clip ${c.id} (${c.src} ${c.in.toFixed(2)}–${c.out.toFixed(2)}s${c.speed && c.speed !== 1 ? ` at ${c.speed}x` : ''}, texts: ${clipTexts(edit, c.id).map((t) => t.id).join(', ') || 'none'})`;
  } else if (sel?.kind === 'text') {
    const t = edit.texts.find((x) => x.id === sel.id);
    if (t) selected = `text ${t.id} (${describeText(edit, t)})`;
  }
  const warnings = checkEdit(edit).map((w) => w.msg);
  return [
    `view=edit project=${project} file=videos/${project}/edit.json`,
    `clips=${edit.clips.length} length=${sec(totalFrames(edit), fps)}`,
    `playhead=${sec(frame, fps)}${at ? ` inside ${at.clip.id} (+${sec(at.offset, fps)})` : ''}`,
    `on screen: ${onScreen.join(', ') || 'nothing'}`,
    `selected=${selected}`,
    `warnings: ${warnings.join('; ') || 'none'}`,
  ].join(' | ');
}
