// The optional music track: what edit.json may say about it, the part of it a cut plays, and what an
// export will sound like. Shared by the composition, the editor and the server.
import {playedSounds} from './sounds.ts';
import {VOLUME_MAX, hasContent, totalFrames, type Clip, type EditDoc, type Soundtrack} from './types.ts';

export type MusicFile = Pick<Soundtrack, 'src' | 'name' | 'duration'>;

// Only a file Studio imported and named itself: never another folder, a parent path or a URL.
const MUSIC_SRC = /^music\/[\da-f-]{36}\.(?:mp3|wav|m4a)$/;

// The latest start that still leaves some music to play.
export const lastMusicStart = (duration: number): number => Math.max(0, duration - 0.1);

// Files of the same length are taken for the same music: when one is chosen again, and before an export.
export const sameLength = (a: number, b: number): boolean => Math.abs(a - b) < 0.05;

const inRange = (value: unknown, max: number): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : undefined;

// The same object when it is fine as it is, a corrected copy, or null when it names no imported music.
export function readSoundtrack(value: unknown): Soundtrack | null {
  if (!value || typeof value !== 'object') return null;
  const track = value as Soundtrack;
  if (typeof track.src !== 'string' || !MUSIC_SRC.test(track.src) || !inRange(track.duration, Infinity)) return null;
  const fixed: Soundtrack = {
    ...track,
    name: typeof track.name === 'string' && track.name ? track.name : track.src.slice('music/'.length),
    start: inRange(track.start, lastMusicStart(track.duration)),
    muted: typeof track.muted === 'boolean' ? track.muted : undefined,
    includeInExport: typeof track.includeInExport === 'boolean' ? track.includeInExport : undefined,
    volume: inRange(track.volume, VOLUME_MAX),
    fadeIn: inRange(track.fadeIn, Infinity),
    fadeOut: inRange(track.fadeOut, Infinity),
  };
  const keys = Object.keys(fixed) as (keyof Soundtrack)[];
  return keys.every(key => fixed[key] === track[key]) ? track : fixed;
}

// For normalizeEdit(): a hand-written soundtrack is corrected or left out, with a warning.
export function cleanSoundtrack(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  if (doc.soundtrack == null) return doc;
  const track = readSoundtrack(doc.soundtrack);
  if (track === doc.soundtrack) return doc;
  if (track) {
    warnings.push('the soundtrack had values out of range; they were corrected');
    return {...doc, soundtrack: track};
  }
  warnings.push('the soundtrack was not music imported into this project; left out');
  const {soundtrack: _s, ...rest} = doc;
  return rest;
}

// The music a cut plays, as a clip of the file: from frame 0 to the end of the music or of the cut,
// whichever comes first. clipGain() then gives it the same volume and fades as camera audio, in the
// preview and in the export.
export function soundtrackClip(edit: EditDoc): Clip | null {
  const {soundtrack: track, fps} = edit;
  if (!track || !hasContent(edit)) return null;
  const skipped = Math.round((track.start ?? 0) * fps);
  const left = Math.ceil(track.duration * fps - 0.01) - skipped; // 0.01: float error adds no frame
  const frames = Math.max(1, Math.min(totalFrames(edit), left));
  const {src, muted, volume, fadeIn, fadeOut} = track;
  return {id: 'soundtrack', src, in: skipped / fps, out: (skipped + frames) / fps, muted, volume, fadeIn, fadeOut};
}

// The track when a preview plays it: there is one, neither muted nor turned all the way down.
export function audibleSoundtrack(edit: EditDoc): Soundtrack | null {
  const track = edit.soundtrack;
  return track && !track.muted && track.volume !== 0 ? track : null;
}

// The track when the MP4 carries it: audible, and included by the creator. Only a true flag counts.
export function exportedSoundtrack(edit: EditDoc): Soundtrack | null {
  const track = audibleSoundtrack(edit);
  return track?.includeInExport === true ? track : null;
}

// A new file keeps the level, fades and mute. The start carries over only to music of the same length, so
// a missing file can be imported again without losing the edit. Being in the MP4 never carries over: the
// same length doesn't prove it is the same song.
export function withMusic(edit: EditDoc, file: MusicFile): EditDoc {
  const old = edit.soundtrack;
  const same = !!old && sameLength(old.duration, file.duration);
  const start = same && old.start !== undefined ? Math.min(old.start, lastMusicStart(file.duration)) : undefined;
  return {...edit, soundtrack: {...old, ...file, start, includeInExport: undefined}};
}

// The desktop mix is shown before the user chooses a container.
export function exportAudio(edit: EditDoc, output: 'MP4' | 'video' = 'MP4'): {silent: boolean; label: string} {
  const camera = edit.clips.some(clip => !clip.muted && clip.volume !== 0);
  const music = !!exportedSoundtrack(edit);
  const heard = [camera && 'camera audio', music && 'music', playedSounds(edit).length > 0 && 'sound effects'].filter(name => name !== false);
  const muted = camera ? '' : ' All camera audio is muted.';
  const left = music || !edit.soundtrack ? '' : audibleSoundtrack(edit) ? ' The music is for the preview only.' : ' The music is muted.';
  if (!heard.length) return {silent: hasContent(edit), label: muted.trim() + left + ' This ' + output + ' will be silent.'};
  const names = heard.length > 1 ? heard.slice(0, -1).join(', ') + ' and ' + heard.at(-1) : heard[0] + (camera ? '' : ' only');
  return {silent: false, label: 'Export ' + output + ' with ' + names + '.' + muted + left};
}
