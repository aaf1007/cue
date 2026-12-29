// A comment being written on the picture: where it was started, kept with its clip while the words are typed, and
// what the assistant is told when it is asked for instead of saved.
import {addComment, commentFrame} from '../shared/comments.ts';
import {secondsFor} from '../shared/timing.ts';
import type {Comment, EditDoc} from '../shared/types.ts';

export type Spot = {x: number; y: number}; // of the picture, 0 to 1 from its top left
export const DRAFT_LIMIT = 4000; // characters: the chat takes 16,000, with where it is said around them

const part = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
export function spotIn(box: {left: number; top: number; width: number; height: number}, at: {clientX: number; clientY: number}): Spot {
  return {x: part((at.clientX - box.left) / box.width), y: part((at.clientY - box.top) / box.height)};
}

// What a comment made now would be, words aside. It isn't in the edit until it is saved.
export const draftComment = (edit: EditDoc, id: string, spot: Spot, frame: number, text = ''): Comment =>
  addComment(edit, id, {...spot, text}, frame).comments!.at(-1)!;

// Saved where it was started, wherever its clip has gone since. Null when that clip is no longer in the cut.
export function saveDraft(edit: EditDoc, {id, x, y, ...draft}: Comment, text: string): EditDoc | null {
  const frame = commentFrame(edit, {id, ...draft});
  return frame === null ? null : addComment(edit, id, {text, x, y}, frame);
}

// The request about that point. The words come first; the place is told in numbers, so no picture has to go along.
export function draftRequest(edit: EditDoc, draft: Comment, text: string): string | null {
  const saved = saveDraft(edit, draft, text)?.comments!.at(-1);
  if (!saved) return null;
  const {clip, start = 0, x, y} = saved;
  const inClip = clip ? `, ${start} s into the selected shot` : '';
  return `${text}\n\nAt ${secondsFor(commentFrame(edit, saved)!, edit.fps)} s into the cut${inClip}, at x ${x}, y ${y} of the picture (0 to 1 from its top left).`;
}
