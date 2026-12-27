// Comments on the cut: when each is, what edit.json may say about them, and the edits that keep them where they belong.
// They are never in the video.
import {clipAtFrame, secondsFor, spanMap, type ClipSpan} from './timing.ts';
import {timelineFrames, type Comment, type EditDoc} from './types.ts';

const isPlace = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
const isTime = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

// The frame of the finished video each is on. One past its clip's end, after a trim, is on the clip's last frame. Null when
// its clip doesn't exist.
export function commentFrame(edit: EditDoc, {clip, start = 0}: Comment, spans: Map<string, ClipSpan> = spanMap(edit)): number | null {
  const at = Math.round(start * edit.fps);
  if (!clip) return Math.max(0, Math.min(at, timelineFrames(edit) - 1));
  const span = spans.get(clip);
  return span ? span.from + Math.min(at, span.len - 1) : null;
}

export type Placed = {comment: Comment; frame: number | null};
// In the order of the video. The ones whose clip doesn't exist come last.
export function commentsInOrder(edit: EditDoc): Placed[] {
  const spans = spanMap(edit);
  return (edit.comments ?? []).map((comment) => ({comment, frame: commentFrame(edit, comment, spans)})).sort((a, b) => (a.frame ?? Infinity) - (b.frame ?? Infinity) || 0);
}
export const openComments = (edit: EditDoc): Comment[] => (edit.comments ?? []).filter(({done}) => !done);
export const commentName = ({text}: Comment): string => text.replace(/\s+/g, ' ').trim() || '(empty)';

// ---------- edit.json ----------
export function orderComment(comment: Comment): Comment {
  const {id, clip, start, x, y, done, text, ...rest} = comment;
  return Object.fromEntries(Object.entries({id, clip, start, x, y, done, text, ...rest}).filter(([, value]) => value !== undefined)) as Comment;
}

// One written by hand: the same when it is fine as it is, corrected, or undefined.
export function readComment(value: unknown): Comment | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Comment;
  if (typeof raw.text !== 'string') return undefined;
  const placed = isPlace(raw.x) && isPlace(raw.y);
  const fine = (raw.clip === undefined || typeof raw.clip === 'string') && (raw.start === undefined || isTime(raw.start)) && (raw.done === undefined || raw.done === true) && (placed || (raw.x === undefined && raw.y === undefined));
  if (fine) return raw;
  return orderComment({
    ...raw, clip: raw.clip == null ? undefined : String(raw.clip), start: isTime(Number(raw.start)) && raw.start != null ? Number(raw.start) : undefined,
    ...(placed ? {} : {x: undefined, y: undefined}), done: raw.done ? true : undefined,
  });
}

// For normalizeEdit(). The same document comes back when nothing needed it.
export function cleanComments(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  if (doc.comments === undefined) return doc;
  const {comments, ...rest} = doc;
  if (!Array.isArray(comments)) {
    warnings.push('"comments" was not a list; left out');
    return rest;
  }
  const seen = new Set<string>();
  const clean = comments.flatMap((raw, i): Comment[] => {
    const comment = readComment(raw);
    if (!comment) {
      warnings.push(`comments[${i}] has no text; left out`);
      return [];
    }
    let id = typeof comment.id === 'string' && comment.id ? comment.id : `comment-${i + 1}`;
    while (seen.has(id)) id += '-2';
    seen.add(id);
    if (comment !== raw) warnings.push(`comment ${id} had values Studio can't use; they were corrected`);
    else if (id !== comment.id) warnings.push(`comments[${i}] needed an id of its own; it is now ${id}`);
    return [id === comment.id ? comment : orderComment({...comment, id})];
  });
  if (!clean.length) return rest;
  return clean.length === comments.length && clean.every((one, i) => one === comments[i]) ? doc : {...doc, comments: clean};
}

// ---------- edits ----------
// A cut without comments has no list.
const withComments = ({comments: _, ...edit}: EditDoc, comments: Comment[]): EditDoc => (comments.length ? {...edit, comments} : edit);

export const findComment = (edit: EditDoc, id: string): Comment | undefined => edit.comments?.find((comment) => comment.id === id);
// On this frame, stuck to the clip there.
export function addComment(edit: EditDoc, id: string, words: Pick<Comment, 'text' | 'x' | 'y'>, frame: number): EditDoc {
  const time = Math.max(0, Math.min(Math.round(frame), timelineFrames(edit) - 1));
  const at = clipAtFrame(edit, time);
  const offset = at?.offset ?? time;
  return withComments(edit, [...(edit.comments ?? []), orderComment({id, ...words, clip: at?.clip.id, start: offset ? secondsFor(offset, edit.fps) : undefined})]);
}
// Change some fields of one; a field set to undefined is removed.
export const patchComment = (edit: EditDoc, id: string, patch: Partial<Comment>): EditDoc =>
  withComments(edit, (edit.comments ?? []).map((comment) => (comment.id === id ? orderComment({...comment, ...patch}) : comment)));
export const removeComment = (edit: EditDoc, id: string): EditDoc => withComments(edit, (edit.comments ?? []).filter((comment) => comment.id !== id));

// The clip edits that carry comments along (texts.ts). A copied clip starts without any.
const onClip = (edit: EditDoc, clip: string, change: (comment: Comment) => Comment[]): EditDoc =>
  edit.comments?.some((comment) => comment.clip === clip) ? withComments(edit, edit.comments.flatMap((comment) => (comment.clip === clip ? change(comment) : [comment]))) : edit;
export const splitComments = (edit: EditDoc, clip: string, offset: number, newClip: string): EditDoc =>
  onClip(edit, clip, (comment) => {
    const start = Math.round((comment.start ?? 0) * edit.fps) - offset;
    return [start < 0 ? comment : orderComment({...comment, clip: newClip, start: start ? secondsFor(start, edit.fps) : undefined})];
  });
export const dropComments = (edit: EditDoc, clip: string): EditDoc => onClip(edit, clip, () => []);
