import {canon} from '../shared/comparison.ts';
import {readFollow} from '../shared/motion.ts';
import {MAX_ANCHOR_WORDS, MotionError, validateCaptionMotion, type MotionDesign} from '../shared/motionDesign.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion, captionWords, resolveMotion} from '../shared/originalMotion.ts';
import {motionPlan, patchText, textSpan} from '../shared/texts.ts';
import {clipsTotal} from '../shared/timing.ts';
import type {EditDoc, TextItem} from '../shared/types.ts';

type DrawingDraft = {design: MotionDesign; first: number; count: number; shift?: {x: number; y: number}};
type DrawingReview = {edit: EditDoc; preview: EditDoc; from: number; len: number};
type Target = {words: string[]; speech: boolean; problem?: string; unavailable?: string; needsWords?: boolean};

export function drawingTarget(edit: EditDoc, item: TextItem): Target {
  let words: string[];
  try {
    validateCaptionMotion(item);
    words = captionWords(item.text).map(({word}) => word);
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    return {words: [], speech: false, unavailable: error.message, problem: item.originalMotion !== undefined ? error.message : undefined};
  }
  const at = readFollow(item.follow)?.at;
  const speech = !!at && at.length === words.length && at.every((t, i) => !i || t >= at[i - 1]);
  const target: Target = {words, speech};
  if (!words.length) target.unavailable = 'Enter a word in the caption to draw on it.';
  if (!textSpan(edit, item)) target.unavailable = 'Choose a clip in Timing to reconnect this caption.';
  if (!item.originalMotion) return target;
  try {
    resolveMotion(item, edit.fps);
    const issue = motionPlan(edit).issues.find(issue => issue.textId === item.id);
    target.problem = target.unavailable ?? issue?.msg;
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    target.problem = target.unavailable ?? error.message;
    target.needsWords = true;
  }
  return target;
}

// Split captions keep counting from the original take, even when choosing a new clock.
export function drawingTiming(edit: EditDoc, item: TextItem, relativeTo: MotionDesign['timing']['relativeTo'], duration = 1.4): MotionDesign['timing'] {
  if (relativeTo === 'words') return {...yellowLoop.timing};
  const split = item.originalMotion?.split;
  const frames = relativeTo === 'clip' ? Math.round((item.start ?? 0) * edit.fps) + (split?.clip ?? 0) : split?.caption ?? 0;
  return {relativeTo, offset: Number((frames / edit.fps).toFixed(3)), duration};
}

export function startDrawing(edit: EditDoc, item: TextItem, example?: MotionDesign): DrawingDraft {
  const {words, speech, needsWords} = drawingTarget(edit, item);
  const motion = item.originalMotion;
  const design = structuredClone(example ?? motion?.design ?? yellowLoop);
  const timing = design.timing;
  if ((timing.relativeTo === 'words' && !speech) || (timing.relativeTo === 'clip' && !item.clip)) {
    design.timing = drawingTiming(edit, item, 'caption', timing.relativeTo === 'clip' ? timing.duration : undefined);
  } else if (timing.relativeTo === 'caption' && example && motion?.split) {
    timing.offset += motion.split.caption / edit.fps;
  }
  // An old ordinal may point to a different occurrence of the same word.
  if (needsWords) return {design, first: -1, count: 0};
  if (motion) return {design, first: motion.anchor.first, count: motion.anchor.count};
  return {design, first: 0, count: words.length <= MAX_ANCHOR_WORDS ? words.length : 1};
}

// Each nudge is a percentage of the selected line. Always translate the original
// keys so resetting position restores even fractional offsets exactly.
function shiftedDesign({design, shift}: DrawingDraft): MotionDesign {
  if (!shift || (!shift.x && !shift.y)) return design;
  const layers = design.layers.map(layer => ({
    ...layer,
    keys: layer.keys.map(key => ({
      ...key,
      ...(shift.x && {x: (key.x ?? 0) + shift.x / 100}),
      ...(shift.y && {y: (key.y ?? 0) + shift.y / 100}),
    })),
  }));
  return {...design, layers};
}

// Bind and budget the whole proposed cut before it can reach either player or history.
export function reviewDrawing(edit: EditDoc, item: TextItem, draft: DrawingDraft): DrawingReview {
  const {first, count} = draft;
  if (!count) throw new MotionError('Choose replacement words for the drawing.');
  const originalMotion = bindMotion(item, shiftedDesign(draft), {first, count, fps: edit.fps});
  const next = canon(item.originalMotion) === canon(originalMotion) ? edit : patchText(edit, item.id, {originalMotion});
  const preview = item.hidden ? patchText(next, item.id, {hidden: undefined}) : next;
  const {drawings, issues} = motionPlan(preview);
  const problem = issues.find(issue => !issue.repairable || issue.textId === item.id);
  if (problem) throw new MotionError(problem.msg);
  const caption = preview.texts.find(t => t.id === item.id);
  if (!caption) throw new MotionError('This caption has been removed.');
  const drawing = drawings.get(caption);
  const span = textSpan(preview, caption);
  if (!span || !drawing) throw new MotionError('The drawing falls outside this part of the caption. Adjust the offset or duration.');
  const from = Math.max(0, span.from, span.from + drawing.from);
  const end = Math.min(span.from + span.len, span.from + drawing.from + drawing.len, clipsTotal(edit));
  return {edit: next, preview, from, len: end - from};
}
