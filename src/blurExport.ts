// The question before an MP4 or a frame leaves the editor when something meant to be hidden would show: a saved blur
// box that hides nothing (the Inspector refuses to make one now, but an older edit.json can still hold it), or a shot
// that shows, with no box on, footage another shot of the cut blurs.
import {blurAreaProblem, blursAnyFrame, drawnFrame, hidesSource, showSeconds} from '../shared/blur.ts';
import {clipAtFrame} from '../shared/texts.ts';
import {clipFrames, type Box, type Clip, type EditDoc} from '../shared/types.ts';

const MOST_SHOWN = 3; // the rest are counted
const HAIR = 1e-6; // seconds: float noise
const MOST_FRAMES = 1_000_000; // a longer shot is a mistyped number, not footage to go through

// A saved time as boxOn compares it: unset is open, a number written as a string is that number.
const savedTime = (time: unknown, open: number): number => (time == null ? open : typeof time === 'object' ? NaN : Number(time));

// Anything saved as `blur` that isn't a list counts as one broken box.
const savedBoxes = (clip: Clip): unknown[] => (Array.isArray(clip.blur) ? clip.blur : clip.blur == null ? [] : [null]);

function areaProblemOf(edit: EditDoc, box: Box): string | null {
  const problem = blurAreaProblem(edit, box);
  return problem && `has an unusable area: ${problem}`;
}

// What is wrong with a saved box, or null when it blurs a frame or was left outside its shot on purpose.
function maskProblem(edit: EditDoc, clip: Clip, saved: unknown): string | null {
  if (!saved || typeof saved !== 'object') return 'is not a valid box.';
  const box = saved as Box;
  const start = savedTime(box.from, -Infinity);
  const end = savedTime(box.to, Infinity);
  if (Number.isNaN(start) || Number.isNaN(end)) return 'covers no frame: its times must be numbers.';
  if (start >= end) return `covers no frame: its end (${showSeconds(end)} s) is not after its start (${showSeconds(start)} s).`;
  if (blursAnyFrame(clip, edit.fps, box)) return areaProblemOf(edit, box);
  // Trimmed or split away: it ends before the shot, or starts after the last frame drawn and runs on past the
  // shot's end. The picture starts and ends on whole frames, up to half a frame from the shot's own times.
  const firstDrawn = drawnFrame(clip, edit.fps, 0) / edit.fps;
  const drawnEnd = (drawnFrame(clip, edit.fps, clipFrames(clip, edit.fps) - 1) + 1) / edit.fps;
  if (end <= Math.max(clip.in, firstDrawn) + HAIR || (start >= drawnEnd - HAIR && end > clip.out)) return null;
  return areaProblemOf(edit, box) ?? 'covers no frame: no video frame falls between its times.';
}

// A shot's working boxes and the source frames it shows, first to last.
type Covered = {shot: number; boxes: Box[]; first: number; last: number};

function covered(edit: EditDoc, clip: Clip, shot: number): Covered {
  const boxes = savedBoxes(clip).filter((box): box is Box => !!box && typeof box === 'object' && !blurAreaProblem(edit, box as Box));
  return {shot, boxes, first: drawnFrame(clip, edit.fps, 0), last: drawnFrame(clip, edit.fps, clipFrames(clip, edit.fps) - 1)};
}

// Where a box of one shot falls in the picture of another: boxes are drawn on the zoomed frame, so out through the
// first shot's zoom and in through the second's (a scale around a point, as Vlog.tsx draws it).
function reframed(box: Box, from: Clip, to: Clip): Box {
  const axis = (start: number, size: number, side: 'x' | 'y'): [start: number, size: number] => {
    const [a, b] = [from, to].map(({zoom}) => (zoom && zoom.scale > 1 ? {scale: zoom.scale, around: zoom[side]} : {scale: 1, around: 0}));
    const inRecording = a.around + (start - a.around) / a.scale;
    return [b.around + (inRecording - b.around) * b.scale, (size / a.scale) * b.scale];
  };
  const [x, w] = axis(box.x, box.w, 'x');
  const [y, h] = axis(box.y, box.h, 'y');
  return {...box, x, y, w, h};
}

// The footage this shot shows bare although another shot of the same recording blurs it there. at: only this frame of
// the shot. A box of the shot's own, anywhere on the picture, counts as seen to; so does a zoom that crops it out.
function bareFootage(edit: EditDoc, clip: Clip, shot: number, at?: number): string | null {
  const count = clipFrames(clip, edit.fps);
  if (!(count <= MOST_FRAMES)) return null;
  const others = edit.clips.flatMap((other, index) => {
    if (other === clip || other.src !== clip.src) return [];
    const theirs = covered(edit, other, index);
    const inView = theirs.boxes.map((box) => reframed(box, other, clip)).filter((box) => !blurAreaProblem(edit, box));
    return inView.length ? [{...theirs, boxes: inView}] : [];
  });
  if (!others.length) return null;
  const {boxes} = covered(edit, clip, shot);
  const bare: number[] = [];
  let blurredIn: number | undefined; // the first shot found that blurs some of it
  for (let offset = at ?? 0; offset < (at === undefined ? count : at + 1); offset++) {
    const frame = drawnFrame(clip, edit.fps, offset);
    const hides = (box: Box): boolean => hidesSource(box, edit.fps, frame);
    if (boxes.some(hides)) continue;
    const by = others.find((other) => frame >= other.first && frame <= other.last && other.boxes.some(hides));
    if (!by) continue;
    bare.push(frame);
    blurredIn ??= by.shot;
  }
  if (blurredIn === undefined) return null;
  const second = (frame: number): string => String(Number((frame / edit.fps).toFixed(2)));
  return `shows ${second(bare[0])}–${second(bare[bare.length - 1] + 1)} s of its recording with no blur box, and shot ${blurredIn + 1} blurs it there.`;
}

// frame: ask about the PNG of this frame of the video, so only about its shot.
export function maskExportQuestion(edit: EditDoc, frame?: number): string | null {
  const only = frame === undefined ? null : clipAtFrame(edit, frame);
  const issues = edit.clips.flatMap((clip, shot) => {
    if (only && clip !== only.clip) return [];
    const name = `Shot ${shot + 1} (${String(clip.src).split('/').at(-1)})`;
    const broken = savedBoxes(clip).flatMap((box, index) => {
      const problem = maskProblem(edit, clip, box);
      return problem ? [`${name}, box ${index + 1} ${problem}`] : [];
    });
    const bare = bareFootage(edit, clip, shot, only?.offset);
    return bare ? [...broken, `${name} ${bare}`] : broken;
  });
  if (!issues.length) return null;
  const more = issues.length - MOST_SHOWN;
  return [
    `Something you blur may show in this ${frame === undefined ? 'MP4' : 'image'}:`,
    [...issues.slice(0, MOST_SHOWN), ...(more > 0 ? [`…and ${more} more.`] : [])].join('\n'),
    'To fix this, cancel and check Properties → Blur boxes before sharing.',
    'Export anyway, without this protection?',
  ].join('\n\n');
}
