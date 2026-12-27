// Sounds along the cut: the ones Studio has, when each one plays, what edit.json may say about them, and the edits that
// place them. Shared by the composition, the editor and the server.
import {clipAtFrame, secondsFor, spanMap, type ClipSpan, type Span} from './timing.ts';
import {timelineFrames, SOUND_NAMES, VOLUME_MAX, type Clip, type EditDoc, type Sound, type SoundName} from './types.ts';

// In the library's order. Each is as long as it says here.
export const SOUNDS: Record<SoundName, {name: string; seconds: number}> = {
  whoosh: {name: 'Whoosh', seconds: 0.7},
  swipe: {name: 'Swipe', seconds: 0.35},
  'deep-whoosh': {name: 'Deep whoosh', seconds: 1.3},
  riser: {name: 'Riser', seconds: 2},
  boom: {name: 'Boom', seconds: 1.8},
  thud: {name: 'Thud', seconds: 0.4},
  pop: {name: 'Pop', seconds: 0.2},
  click: {name: 'Click', seconds: 0.12},
  tick: {name: 'Tick', seconds: 0.05},
  glitch: {name: 'Glitch', seconds: 0.5},
  ding: {name: 'Ding', seconds: 1.6},
  chime: {name: 'Chime', seconds: 1.3},
  sparkle: {name: 'Sparkle', seconds: 1.5},
};

export type SoundFile = {src: string; name?: string; duration?: number}; // one of Studio's, or an imported file (which has all three)

const known = (src: unknown): SoundName | undefined => {
  const name = String(src).trim().toLowerCase().replace(/[\s_]+/g, '-');
  return SOUND_NAMES.find((one) => one === name);
};
export const isStudioSound = (src: string): src is SoundName => (SOUND_NAMES as readonly string[]).includes(src);
export const soundName = ({src, name}: SoundFile): string => name ?? (isStudioSound(src) ? SOUNDS[src].name : src);
export const soundSeconds = ({src, duration}: SoundFile): number => (isStudioSound(src) ? SOUNDS[src].seconds : duration ?? 0);

// The latest place in a sound to start from that still leaves some of it.
export const lastSoundIn = (seconds: number): number => Math.max(0, seconds - 0.05);

// ---------- when each one plays ----------
// Frames of its file before the part it plays, and from there to the file's end.
export const skippedFrames = (sound: Sound, fps: number): number => Math.round((sound.in ?? 0) * fps);
export const framesLeft = (sound: Sound, fps: number): number =>
  Math.max(1, Math.ceil(soundSeconds(sound) * fps - 0.01) - skippedFrames(sound, fps)); // 0.01: float error adds no frame

// Where a sound sits, in frames of the finished video, heard or not. Null when it is stuck to a clip that doesn't exist.
export function soundSpan(edit: EditDoc, sound: Sound, spans: Map<string, ClipSpan> = spanMap(edit)): Span | null {
  const clip = sound.clip ? spans.get(sound.clip) : undefined;
  if (sound.clip && !clip) return null;
  const left = framesLeft(sound, edit.fps);
  return {
    from: (clip?.from ?? 0) + Math.round((sound.start ?? 0) * edit.fps),
    len: sound.dur == null ? left : Math.min(left, Math.max(1, Math.round(sound.dur * edit.fps))),
  };
}

// Some of a sound's file as a clip, so clipGain() gives it the same volume and fades as camera audio.
export const soundPart = ({id, src, volume, fadeIn, fadeOut}: Sound, skipped: number, frames: number, fps: number): Clip =>
  ({id, src, in: skipped / fps, out: (skipped + frames) / fps, volume, fadeIn, fadeOut});

// What the cut plays of a sound, from which of its frames. It never runs past the cut, and one that starts before 0:00 is
// under way there.
export type PlayedSound = {sound: Sound; from: number; part: Clip};
export function playedSounds(edit: EditDoc): PlayedSound[] {
  const {fps, sounds} = edit;
  if (!sounds?.length) return [];
  const total = timelineFrames(edit);
  const spans = spanMap(edit);
  return sounds.flatMap((sound) => {
    const span = sound.muted || sound.volume === 0 ? null : soundSpan(edit, sound, spans);
    if (!span) return [];
    const from = Math.max(0, span.from);
    const frames = Math.min(total, span.from + span.len) - from;
    if (frames < 1) return [];
    return [{sound, from, part: soundPart(sound, skippedFrames(sound, fps) + from - span.from, frames, fps)}];
  });
}

// ---------- reading them ----------
// A file Studio imported and named itself: never another folder, a parent path or a URL.
const SOUND_SRC = /^sounds\/[\da-f-]{36}\.flac$/;
const KEYS = ['id', 'src', 'name', 'duration', 'clip', 'start', 'dur', 'in', 'volume', 'fadeIn', 'fadeOut', 'muted', 'note'] as const;

const finite = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const inRange = (value: unknown, max: number): number | undefined => {
  const n = finite(value);
  return n === undefined ? undefined : Math.min(max, Math.max(0, n));
};
const words = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

// The same object when it is fine as it is, a corrected copy, or null when it names no sound Studio can play. `id` is
// left to cleanSounds.
export function readSound(value: unknown): Sound | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const sound = value as Sound;
  const file = typeof sound.src === 'string' && SOUND_SRC.test(sound.src) && !!inRange(sound.duration, Infinity);
  const src = known(sound.src) ?? (file ? sound.src : undefined);
  if (!src) return null;
  const duration = inRange(sound.duration, Infinity);
  const dur = finite(sound.dur);
  const clip = sound.clip as unknown;
  const fixed: Sound = {
    ...sound,
    src,
    name: words(sound.name) ?? (file ? src.slice('sounds/'.length) : undefined),
    duration,
    clip: typeof clip === 'number' || typeof clip === 'boolean' ? String(clip) : words(clip),
    start: finite(sound.start),
    dur: dur !== undefined && dur > 0 ? dur : undefined,
    in: inRange(sound.in, lastSoundIn(soundSeconds({src, duration}))),
    volume: inRange(sound.volume, VOLUME_MAX),
    fadeIn: inRange(sound.fadeIn, Infinity),
    fadeOut: inRange(sound.fadeOut, Infinity),
    muted: typeof sound.muted === 'boolean' ? sound.muted : undefined,
    note: words(sound.note),
  };
  return KEYS.every((key) => fixed[key] === sound[key]) ? sound : orderSound(fixed);
}

// Written with the keys in one order and without the unset ones, like texts.
export function orderSound(sound: Sound): Sound {
  const {id, src, name, duration, clip, start, dur, in: skipped, volume, fadeIn, fadeOut, muted, note, ...rest} = sound;
  const ordered = {id, src, name, duration, clip, start, dur, in: skipped, volume, fadeIn, fadeOut, muted, note, ...rest};
  return Object.fromEntries(Object.entries(ordered).filter(([, value]) => value !== undefined)) as Sound;
}

// For normalizeEdit(): hand-written sounds are corrected or left out, each with a warning. The same document comes back when
// nothing needed it.
export function cleanSounds(doc: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  if (doc.sounds === undefined) return doc;
  const {sounds, ...rest} = doc;
  if (!Array.isArray(sounds)) {
    warnings.push('"sounds" was not a list; left out');
    return rest;
  }
  const taken = new Set(sounds.map((one) => (one as Sound | null)?.id).filter((id) => typeof id === 'string'));
  const seen = new Set<string>();
  const free = (stem: string, from: number): string => {
    let n = from;
    while (taken.has(`${stem}-${n}`)) n++;
    taken.add(`${stem}-${n}`);
    return `${stem}-${n}`;
  };
  const clean = sounds.flatMap((raw, i) => {
    const sound = readSound(raw);
    if (!sound) {
      warnings.push(`sounds[${i}] is not one of ${SOUND_NAMES.join(', ')}, or a file imported into this project; left out`);
      return [];
    }
    const id = typeof sound.id !== 'string' || !sound.id ? free('sound', i + 1) : seen.has(sound.id) ? free(sound.id, 2) : sound.id;
    seen.add(id);
    if (id !== sound.id) warnings.push(sound.id ? `two sounds had the id ${sound.id}; the later one is now ${id}` : `sounds[${i}] had no id; it is now ${id}`);
    if (sound !== raw) warnings.push(`sound ${id} had values Studio can't use; they were corrected`);
    return [id === sound.id ? sound : orderSound({...sound, id})];
  });
  if (!clean.length) return rest;
  return clean.length === sounds.length && clean.every((one, i) => one === sounds[i]) ? doc : {...doc, sounds: clean};
}

// ---------- edits ----------
// A cut without sounds has no list.
const withSounds = ({sounds: _, ...edit}: EditDoc, sounds: Sound[]): EditDoc => (sounds.length ? {...edit, sounds} : edit);

export const findSound = (edit: EditDoc, id: string): Sound | undefined => edit.sounds?.find((sound) => sound.id === id);
export const clipSounds = (edit: EditDoc, clip: string): Sound[] => (edit.sounds ?? []).filter((sound) => sound.clip === clip);

// Change some fields of one; a field set to undefined is removed.
export const patchSound = (edit: EditDoc, id: string, patch: Partial<Sound>): EditDoc =>
  withSounds(edit, (edit.sounds ?? []).map((sound) => (sound.id === id ? orderSound({...sound, ...patch}) : sound)));
export const removeSound = (edit: EditDoc, id: string): EditDoc => withSounds(edit, (edit.sounds ?? []).filter((sound) => sound.id !== id));

// Its place in the cut for a start on `frame` (below 0: before the video): stuck to the clip there, or counted from 0:00.
function placeAt(edit: EditDoc, frame: number, stick: boolean): Pick<Sound, 'clip' | 'start'> {
  const at = stick ? clipAtFrame(edit, Math.max(0, Math.min(frame, timelineFrames(edit) - 1))) : null;
  const offset = frame - (at?.from ?? 0);
  return {clip: at?.clip.id, start: offset ? secondsFor(offset, edit.fps) : undefined};
}

export const addSound = (edit: EditDoc, id: string, {src, name, duration}: SoundFile, frame: number): EditDoc =>
  withSounds(edit, [...(edit.sounds ?? []), orderSound({id, src, name, duration, ...placeAt(edit, Math.round(frame), true)})]);

// Put it on the frames [from, from + len), `skip` frames into its file: the lane's drags. One stuck to a clip sticks to the
// clip under its new start. Playing to its own end is left unsaid.
export function retimeSound(edit: EditDoc, id: string, from: number, len: number, skip?: number): EditDoc {
  const sound = findSound(edit, id);
  if (!sound) return edit;
  const {fps} = edit;
  const cut = skip === undefined ? sound.in : skip > 0 ? Math.min(lastSoundIn(soundSeconds(sound)), secondsFor(Math.round(skip), fps)) : undefined;
  const frames = Math.max(1, Math.round(len));
  return patchSound(edit, id, {
    ...placeAt(edit, Math.round(from), !!sound.clip),
    in: cut,
    dur: frames < framesLeft({...sound, in: cut}, fps) ? secondsFor(frames, fps) : undefined,
  });
}

// Stick it to `clip` (or to none) without moving it in time.
export function anchorSound(edit: EditDoc, id: string, clip: string | undefined): EditDoc {
  const sound = findSound(edit, id);
  const spans = spanMap(edit);
  if (!sound || (clip && !spans.has(clip))) return edit;
  const offset = (soundSpan(edit, sound, spans)?.from ?? 0) - (clip ? spans.get(clip)!.from : 0);
  return patchSound(edit, id, {clip, start: offset ? secondsFor(offset, edit.fps) : undefined});
}

// A copy that starts where this one stops, or with it when nothing of the cut is left there.
export function duplicateSound(edit: EditDoc, id: string, newId: string): EditDoc {
  const sound = findSound(edit, id);
  const span = sound && soundSpan(edit, sound);
  if (!sound || !span) return edit;
  const after = span.from + span.len;
  const place = after < timelineFrames(edit) ? placeAt(edit, after, !!sound.clip) : {};
  return withSounds(edit, edit.sounds!.flatMap((one) => (one === sound ? [one, orderSound({...one, ...place, id: newId})] : [one])));
}

// The clip edits that carry sounds along: texts.ts puts the clips and texts into each. A sound stays with the half it starts
// on and keeps its frames.
const onClip = (edit: EditDoc, clip: string, change: (sound: Sound) => Sound[]): EditDoc =>
  clipSounds(edit, clip).length ? withSounds(edit, edit.sounds!.flatMap((sound) => (sound.clip === clip ? change(sound) : [sound]))) : edit;
export const splitSounds = (edit: EditDoc, clip: string, offset: number, newClip: string): EditDoc =>
  onClip(edit, clip, (sound) => {
    const start = Math.round((sound.start ?? 0) * edit.fps) - offset;
    return [start < 0 ? sound : orderSound({...sound, clip: newClip, start: start ? secondsFor(start, edit.fps) : undefined})];
  });
export const copySounds = (edit: EditDoc, clip: string, newClip: string, newId: (sound: Sound) => string): EditDoc =>
  onClip(edit, clip, (sound) => [sound, orderSound({...sound, id: newId(sound), clip: newClip})]);
export const dropSounds = (edit: EditDoc, clip: string): EditDoc => onClip(edit, clip, () => []);
