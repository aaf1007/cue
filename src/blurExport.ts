// The question before an MP4 or a frame leaves the editor when something meant to be hidden would show: a saved blur
// box that hides nothing (the Inspector refuses to make one now, but an older edit.json can still hold it), or a shot
// that shows, with no box on, footage another shot of the cut blurs.
import {blurAreaProblem, blursAnyFrame, boxOn, coversFrame, firstFrame, framesAround, hidesFrame, markedFrames, showSeconds, shownSeconds} from '../shared/blur.ts';
import {clipAtFrame} from '../shared/texts.ts';
import {transitionFrames} from '../shared/transitions.ts';
import {clipFrames, clipSpeed, type Box, type Clip, type EditDoc} from '../shared/types.ts';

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
  // shot's end. Or the shot's speed skips all it covers.
  const [shownFrom, shownTo] = shownSeconds(clip, edit.fps);
  if (end <= Math.max(clip.in, shownFrom) + HAIR || (start >= shownTo - HAIR && end > clip.out)) return null;
  if (blursAnyFrame({...clip, speed: 1}, edit.fps, box)) return null;
  return areaProblemOf(edit, box) ?? 'covers no frame: no video frame falls between its times.';
}

// A src written by hand can spell the same file another way on a Mac.
const fileOf = ({src}: Clip): string => String(src).normalize('NFC').toLowerCase();

// The time of the recording that the shot's frame `offset` shows.
const sourceSeconds = (clip: Clip, fps: number, offset: number): number => (firstFrame(clip, fps) + offset * clipSpeed(clip)) / fps;

const workingBoxes = (edit: EditDoc, clip: Clip): Box[] =>
  savedBoxes(clip).filter((box): box is Box => !!box && typeof box === 'object' && !blurAreaProblem(edit, box as Box));

// Where a box of one shot falls in the picture of another: boxes are drawn on the zoomed frame, so out through the
// first shot's zoom and in through the second's (a scale around a point, as Vlog.tsx draws it).
function reframed(box: Box, from: Clip, to: Clip): Box {
  const axis = (start: number, size: number, side: 'x' | 'y'): [start: number, size: number] => {
    const [a, b] = [from, to].map(({zoom}) => (zoom && zoom.scale > 1 ? {scale: Number(zoom.scale), around: Number(zoom[side])} : {scale: 1, around: 0}));
    const inRecording = a.around + (start - a.around) / a.scale;
    return [b.around + (inRecording - b.around) * b.scale, (size / a.scale) * b.scale];
  };
  const [x, w] = axis(box.x, box.w, 'x');
  const [y, h] = axis(box.y, box.h, 'y');
  return {...box, x, y, w, h};
}

// Whether boxes together cover at least half of what shows of another. Two shots rarely blur the same thing to the
// pixel, one may be loose and one tight, but a small box or one in a corner hides something else.
function coverHalf(boxes: Box[], other: Box): boolean {
  const cuts = (start: 'x' | 'y', size: 'w' | 'h'): number[] => {
    const [low, high] = [Math.max(0, other[start]), Math.min(1, other[start] + other[size])];
    const edges = boxes.flatMap((box) => [box[start], box[start] + box[size]]).filter((edge) => edge > low && edge < high);
    return [low, ...edges.sort((a, b) => a - b), high];
  };
  const [xs, ys] = [cuts('x', 'w'), cuts('y', 'h')];
  let covered = 0;
  for (let i = 1; i < xs.length; i++) {
    for (let j = 1; j < ys.length; j++) {
      const [x, y] = [(xs[i - 1] + xs[i]) / 2, (ys[j - 1] + ys[j]) / 2];
      const hidden = boxes.some((box) => box.x <= x && x <= box.x + box.w && box.y <= y && y <= box.y + box.h);
      if (hidden) covered += (xs[i] - xs[i - 1]) * (ys[j] - ys[j - 1]);
    }
  }
  return covered >= 0.5 * (xs[xs.length - 1] - xs[0]) * (ys[ys.length - 1] - ys[0]);
}

type Seen = {from: number; to: number}; // frames of the recording, `to` not included

// When each frame of a recording starts, in seconds, by src. What is on screen is the last that has started.
export type FrameTimes = ReadonlyMap<string, readonly number[]>;
function pictureAt(starts: readonly number[], seconds: number): number {
  let [low, high] = [0, starts.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= seconds + HAIR) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

// The recordings whose frame times maskExportQuestion needs to be sure: one shot blurs them and another shows them too.
export function sharedFootage(edit: EditDoc): string[] {
  const shows = (other: Clip): boolean => edit.clips.some((clip) => clip !== other && fileOf(clip) === fileOf(other));
  return [...new Set(edit.clips.filter((clip) => workingBoxes(edit, clip).length && shows(clip)).map(({src}) => src))];
}

// The footage this shot shows bare although another shot of the same recording blurs it there, by the shot that does.
// at: only this frame of the shot. A zoom that crops the blurred part out leaves nothing to ask.
function bareFootage(edit: EditDoc, clip: Clip, at?: number, times?: FrameTimes): Map<number, Seen[]> {
  const found = new Map<number, Seen[]>();
  const count = clipFrames(clip, edit.fps);
  if (!(count <= MOST_FRAMES)) return found;
  const others = edit.clips.flatMap((other, shot) => {
    if (other === clip || fileOf(other) !== fileOf(clip)) return [];
    // No source dimensions here to map a box between crops. Only full coverage
    // is sufficient when one shot contains the picture and the other crops it.
    const differentFit = (clip.fit ?? 'fill') !== (other.fit ?? 'fill');
    const saved = workingBoxes(edit, other);
    const boxes = differentFit ? saved : saved.map((box) => reframed(box, other, clip)).filter((box) => !blurAreaProblem(edit, box));
    if (!boxes.length) return [];
    const [first, end] = shownSeconds(other, edit.fps).map((seconds) => Math.round(seconds * edit.fps));
    // Its own times say what a box hides. An open side only goes as far as the shot that carries it.
    const starts = times?.get(other.src);
    const lastShown = sourceSeconds(other, edit.fps, clipFrames(other, edit.fps) - 1);
    const hides = (box: Box, frame: number, offset: number): boolean => {
      const byFrame = hidesFrame(box, edit.fps, frame);
      if (!starts) return byFrame && (box.from != null || frame >= first) && (box.to != null || frame < end);
      // The same picture can also be on screen just before or after the marked frames.
      const [from, to] = markedFrames(box, edit.fps);
      const picture = pictureAt(starts, sourceSeconds(clip, edit.fps, offset));
      return picture >= pictureAt(starts, box.from == null ? first / edit.fps : from / edit.fps)
        && (picture <= pictureAt(starts, box.to == null ? lastShown : to / edit.fps) || (box.to != null && frame <= to));
    };
    return [{shot, boxes, hides, differentFit}];
  });
  if (!others.length) return found;
  const own = workingBoxes(edit, clip);
  let lastOn: string | null = null;
  let uncovered = new Set<Box>(); // the others' boxes that the ones on now don't cover
  for (let offset = at ?? 0; offset < (at === undefined ? count : at + 1); offset++) {
    const [before, after] = framesAround(clip, edit.fps, offset);
    const on = own.filter((box) => boxOn(clip, edit.fps, box, offset));
    const nowOn = on.map((box) => own.indexOf(box)).join();
    if (nowOn !== lastOn) uncovered = new Set(others.flatMap(({boxes, differentFit}) =>
      differentFit ? (on.some(coversFrame) ? [] : boxes) : boxes.filter((box) => !coverHalf(on, box))));
    lastOn = nowOn;
    // An instant between two frames shows one of them, and the first may be the last one a box hides.
    const by = others.find(({boxes, hides}) => boxes.some((box) => uncovered.has(box) && hides(box, before, offset)));
    if (!by) continue;
    const runs = found.get(by.shot) ?? [];
    found.set(by.shot, runs);
    const run = runs.at(-1);
    if (run && before <= run.to + clipSpeed(clip)) run.to = after + 1; // a speed skips frames in between
    else runs.push({from: before, to: after + 1});
  }
  return found;
}

function bareIssue(edit: EditDoc, shot: number, runs: Seen[]): string {
  const second = (frame: number): string => String(Number((frame / edit.fps).toFixed(2)));
  const named = runs.slice(0, MOST_SHOWN).map(({from, to}) => `${second(from)}–${second(to)} s`);
  if (runs.length > MOST_SHOWN) named.push(`${runs.length - MOST_SHOWN} more`);
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  return `shows ${list} of its recording without the blur that shot ${shot + 1} has there.`;
}

// What a frame of the video shows: each shot, and the frame of it. While a transition leads into the one that is there,
// the one before shows too, on its last.
function shotsOn(edit: EditDoc, frame: number): Map<Clip, number> {
  const at = clipAtFrame(edit, frame);
  if (!at) return new Map();
  const under = at.offset < transitionFrames(edit, at.index) ? edit.clips[at.index - 1] : undefined;
  return new Map([[at.clip, at.offset], ...(under ? [[under, clipFrames(under, edit.fps) - 1] as const] : [])]);
}

// frame: ask about the PNG of this frame of the video, so only about what shows on it.
// times: those of sharedFootage(edit), as far as they are known. A recording without them is judged by whole frames of
// the video: it can ask about one frame too many after a slowed shot, or miss a picture that stays on longer than one.
export function maskExportQuestion(edit: EditDoc, frame?: number, times?: FrameTimes): string | null {
  const only = frame === undefined ? null : shotsOn(edit, frame);
  const issues = edit.clips.flatMap((clip, shot) => {
    if (only && !only.has(clip)) return [];
    const name = `Shot ${shot + 1} (${String(clip.src).split('/').at(-1)})`;
    const broken = savedBoxes(clip).flatMap((box, index) => {
      const problem = maskProblem(edit, clip, box);
      return problem ? [`${name}, box ${index + 1} ${problem}`] : [];
    });
    const bare = [...bareFootage(edit, clip, only?.get(clip), times)].map(([by, runs]) => `${name} ${bareIssue(edit, by, runs)}`);
    return [...broken, ...bare];
  });
  if (!issues.length) return null;
  const more = issues.length - MOST_SHOWN;
  return [
    `Something you blur may show in this ${frame === undefined ? 'video' : 'image'}:`,
    [...issues.slice(0, MOST_SHOWN), ...(more > 0 ? [`…and ${more} more.`] : [])].join('\n'),
    'To fix this, cancel, select the shot and check its Blur boxes before sharing.',
    'Export anyway, without this protection?',
  ].join('\n\n');
}
