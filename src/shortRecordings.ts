import {clipFrames, clipSpeed, type EditDoc, type MediaInfo} from '../shared/types.ts';

// shot: 1-based place in the cut. The rest are seconds: where the recording ends and the shot's Out (source
// time), and how long the export shows the recording's last frame (output time).
export type ShortRecording = {shot: number; file: string; ends: number; out: number; held: number};

const LISTED = 5;
const seconds = (value: number): string => value.toFixed(2) + 's';

// Shots whose recording ends before the frames they draw. Frame times are the ones Vlog.tsx asks for: In
// rounded to a whole frame (trimBefore), then one step of `speed` per output frame. That rounding can put a
// trim that ends with its recording up to half a frame past it, so the last frame gets one frame of leeway.
// A hold under a tenth of a second is let through too, unless it is the whole shot.
export function shortRecordings(edit: EditDoc, media: MediaInfo[]): ShortRecording[] {
  const {clips, fps} = edit;
  const durations = new Map<string, number>(media.map((m): [string, number] => [m.src, m.duration]));
  return clips.flatMap((clip, index): ShortRecording[] => {
    const ends = durations.get(clip.src);
    if (!ends || ends < 0) return []; // not scanned, missing or archived: nothing to compare with
    const speed = clipSpeed(clip);
    const frames = clipFrames(clip, fps);
    const first = Math.round(clip.in * fps);
    const lastDrawn = (first + (frames - 1) * speed) / fps;
    if (lastDrawn < ends + 1 / fps) return [];
    const held = frames - Math.max(0, Math.ceil((ends * fps - first) / speed));
    if (held < Math.min(frames, fps / 10)) return [];
    return [{shot: index + 1, file: clip.src.split('/').at(-1) || clip.src, ends, out: clip.out, held: held / fps}];
  });
}

// What to ask before exporting, or null when every known recording is long enough.
export function shortRecordingWarning(edit: EditDoc, media: MediaInfo[]): string | null {
  const shots = shortRecordings(edit, media);
  if (!shots.length) return null;
  const lines = shots.slice(0, LISTED).map((s): string =>
    `Shot ${s.shot} · ${s.file}: recording ends at ${seconds(s.ends)}, Out is ${seconds(s.out)} (frozen for ${seconds(s.held)})`);
  if (shots.length > LISTED) lines.push(`…and ${shots.length - LISTED} more`);
  return [
    shots.length === 1
      ? 'A shot runs past the end of its recording and will freeze on the last frame.'
      : `${shots.length} shots run past the end of their recordings and will freeze on the last frame.`,
    lines.join('\n'),
    'If a file just changed, use Rescan in Media and export again. Otherwise shorten or replace the shot.',
    'Export anyway?',
  ].join('\n\n');
}
