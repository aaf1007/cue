// The question before an MP4 export when a saved blur box hides nothing. The Inspector refuses to make such a
// box now, but an older edit.json can still hold one.
import {blurAreaProblem, blursAnyFrame, showSeconds, sourceAt} from '../shared/blur.ts';
import {clipFrames, type Box, type Clip, type EditDoc} from '../shared/types.ts';

const MOST_SHOWN = 3; // the rest are counted

// A saved time as boxOn compares it: unset is open, a number written as a string is that number.
const savedTime = (time: unknown, open: number): number => (time == null ? open : typeof time === 'object' ? NaN : Number(time));

// Anything saved as `blur` that isn't a list counts as one broken box.
const savedBoxes = (clip: Clip): unknown[] => (Array.isArray(clip.blur) ? clip.blur : clip.blur == null ? [] : [null]);

// What is wrong with a saved box, or null when it blurs a frame or was left outside its shot on purpose.
function maskProblem(edit: EditDoc, clip: Clip, saved: unknown): string | null {
  if (!saved || typeof saved !== 'object') return 'is not a valid box.';
  const box = saved as Box;
  const start = savedTime(box.from, -Infinity);
  const end = savedTime(box.to, Infinity);
  if (Number.isNaN(start) || Number.isNaN(end)) return 'covers no frame: its times must be numbers.';
  if (start >= end) return `covers no frame: its end (${showSeconds(end)} s) is not after its start (${showSeconds(start)} s).`;
  // Trimmed or split away: it ends before the shot, or starts after the last frame drawn and runs on past the
  // shot's end. A split between two frames leaves such a box starting just inside the first half's `out`.
  const lastFrame = sourceAt(clip, edit.fps, clipFrames(clip, edit.fps) - 1);
  if (end <= clip.in || (start > lastFrame && end > clip.out)) return null;
  const areaProblem = blurAreaProblem(edit, box);
  if (areaProblem) return `has an unusable area: ${areaProblem}`;
  return blursAnyFrame(clip, edit.fps, box) ? null : 'covers no frame: no video frame falls between its times.';
}

export function maskExportQuestion(edit: EditDoc): string | null {
  const issues = edit.clips.flatMap((clip, shot) => savedBoxes(clip).flatMap((box, index) => {
    const problem = maskProblem(edit, clip, box);
    return problem ? [`Shot ${shot + 1} (${String(clip.src).split('/').at(-1)}), box ${index + 1} ${problem}`] : [];
  }));
  if (!issues.length) return null;
  const more = issues.length - MOST_SHOWN;
  return [
    'Privacy masks that will not work in this MP4:',
    [...issues.slice(0, MOST_SHOWN), ...(more > 0 ? [`…and ${more} more.`] : [])].join('\n'),
    'To fix this, cancel and check Properties → Blur boxes before sharing.',
    'Export anyway, without this protection?',
  ].join('\n\n');
}
