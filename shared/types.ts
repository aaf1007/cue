// Data contract shared by the Studio UI, the server, the Remotion composition and Claude.
// Documented for agents in /CLAUDE.md. Bump `version` on breaking changes.

import type {Freehand} from './freehand.ts';
import type {MotionScene} from './scene.ts';
import type {CaptionMotion} from './motionDesign.ts';
import type {DesktopStyle} from './desktopStyle.ts';
import type {ExportFormat} from './exports.ts';

// Text look for the whole video. Fonts and positions live in remotion/styles.ts.
export const STYLE_NAMES = ['bold', 'clean', 'serif', 'typewriter', 'pixel', 'handwritten'] as const;
export type StyleName = (typeof STYLE_NAMES)[number];

// x/y/w/h: fractions 0..1 of the frame. from/to: source seconds the box is on (unset = the whole clip);
// several timed boxes follow something that moves, like a badge. blur.ts says which frames that is.
type BoxTimes = {from?: number; to?: number}; // seconds of the recording: on from its start and to its end when left out
export type Box = {x: number; y: number; w: number; h: number} & BoxTimes & {
  was?: Record<string, BoxTimes>; // its times on the recordings the shot played before, by src: a swap back brings them back
};

// How a shot comes in over the one before it. Their names and lengths are in transitions.ts, and how each one looks is
// in remotion/transitions.tsx. A direction is the way the pictures move: with push-left the new shot comes from the right.
export const TRANSITION_TYPES = [
  'dissolve', 'dip-black', 'dip-white', 'flash', 'light-leak', 'blur',
  'push-left', 'push-right', 'push-up', 'push-down', 'whip-left', 'whip-right', 'whip-up', 'whip-down',
  'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down', 'circle', 'split',
  'zoom-in', 'zoom-out', 'spin',
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];
export type Transition = {type: TransitionType; dur?: number}; // dur: seconds, 0.4 when left out

// What is done to a shot's picture: its colours, the way the camera seems to move, and what lies on top. Their names are in
// effects.ts and how each one looks is in remotion/effectLook.ts.
export const LOOK_TYPES = ['warm', 'golden', 'cool', 'night', 'vivid', 'faded', 'film', 'retro', 'mono', 'noir'] as const;
export const MOVE_TYPES = ['push-in', 'pull-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'handheld', 'shake', 'pulse', 'zoom-hit', 'jump-in'] as const;
export const OVER_TYPES = ['grain', 'dust', 'light-leak', 'vignette', 'scanlines', 'camcorder', 'bars', 'round'] as const;
export type LookType = (typeof LOOK_TYPES)[number];
export type MoveType = (typeof MOVE_TYPES)[number];
export type OverType = (typeof OVER_TYPES)[number];
export type Effect<Type> = {type: Type; amount?: number}; // amount: how strong, 0 to 1 (1 when left out)
export type ClipEffects = {look?: Effect<LookType>; move?: Effect<MoveType>; over?: Effect<OverType>[]};

// What is behind the person in a shot, in place of the room as it was filmed: the room blurred, without colour or dark, or a
// plain colour.
export const BACKDROP_TYPES = ['blur', 'grey', 'dark', 'color'] as const;
export type BackdropType = (typeof BACKDROP_TYPES)[number];
export type Backdrop = {type: BackdropType; amount?: number; color?: string}; // amount: how strong, 0 to 1 (1 when left out)

export const CLIP_FITS = ['fill', 'fit'] as const;
export type ClipFit = (typeof CLIP_FITS)[number];
export const isClipFit = (value: unknown): value is ClipFit => value === 'fill' || value === 'fit';

export type Clip = {
  visuals?: import('./visuals.ts').Visual[]; // Sorted clip-relative intervals. See README → How visuals travel with a shot.
  id: string; // stable id, e.g. "c7"
  src: string; // path relative to the project folder, e.g. "raw/IMG_0412.MOV"
  in: number; // seconds into the source
  out: number; // seconds into the source (> in)
  speed?: number; // playback rate, 1 = normal, 2 = twice as fast (output length = (out - in) / speed)
  fit?: ClipFit; // Fill crops to the canvas by default. Fit contains the full recording before zoom.
  zoom?: {scale: number; x: number; y: number} | null; // reframe: scale >= 1 around focus point x,y (0..1)
  blur?: Box[]; // boxes to blur, in output-frame fractions (hide screens, logos, badges)
  backdrop?: Backdrop; // behind the person, who Studio finds in the recording
  effects?: ClipEffects; // over the whole picture, with its blur boxes
  transition?: Transition; // from the clip before into this one, over this clip's first moments (the first clip has none)
  muted?: boolean; // drop this clip's camera audio
  volume?: number; // camera audio gain, linear 0..2 (1 = as recorded, the default; 2 = +6 dB)
  fadeIn?: number; // camera audio fade-in from silence over the clip's first seconds (output seconds)
  fadeOut?: number; // camera audio fade-out to silence over the clip's last seconds (output seconds)
  note?: string; // why this clip was picked / what to fix (not rendered)
};

// Everything drawn on top of the video: its words, and cards and pictures. The kind picks the look (from the video's
// style; cards and pictures have their own) and the animation.
export const TEXT_KINDS = ['title', 'label', 'caption', 'bubble', 'popup', 'end', 'card', 'picture', 'drawing'] as const;
export type TextKind = (typeof TEXT_KINDS)[number];
// The designs of a card. What each one shows is in cards.ts.
export const CARD_NAMES = ['note', 'checklist', 'steps', 'receipt', 'quote', 'stat', 'rating', 'name', 'place', 'search', 'comment', 'alert', 'arrow', 'circle'] as const;
export type CardName = (typeof CARD_NAMES)[number];
// What is around a picture: nothing, round corners, a white border, an instant photo's (its words are written on it), or
// a white outline that follows its shape.
export const PICTURE_EDGES = ['plain', 'round', 'print', 'instant', 'sticker'] as const;
export type PictureEdge = (typeof PICTURE_EDGES)[number];
// A popup's title bar and button when it has none of its own.
export const POPUP_WORDS = {bar: 'A friendly reminder', button: 'Thanks!'} as const;

// Only the families remotion/styles.ts already loads, plus the system stack bubbles use.
export const FONT_NAMES = ['Inter', 'Montserrat', 'Instrument Serif', 'Courier Prime', 'Special Elite', 'Pixelify Sans', 'Silkscreen', 'Caveat', 'System'] as const;
export type FontName = (typeof FONT_NAMES)[number];
export type TextAlign = 'left' | 'center' | 'right';

// How a text comes on or goes ('type' and 'words': its characters or words one after another).
export const TEXT_MOTIONS = ['none', 'fade', 'slide', 'scale', 'pop', 'fall', 'blur', 'zoom', 'rise', 'spin', 'type', 'words'] as const;
export type TextMotion = (typeof TEXT_MOTIONS)[number];

export type TextItem = {
  id: string; // stable; migrated ids look like "a05.label", "c06.caption", "f05.bubble", "d13.popup", "b01.title", "title", "end"
  kind: TextKind;
  text: string; // *stars* highlight a word; \n breaks the line. A popup's message
  time?: string; // label only: the bold first line ("9:57 am")
  sub?: string; // title: the typed line under it. A card: its second line, or its heading (cards.ts)
  bar?: string; // popup only: its title bar (default "A friendly reminder")
  button?: string; // popup only: the button the cursor clicks (default "Thanks!")
  ink?: Freehand; // drawing only: strokes in pen order and how long they take to appear
  card?: CardName; // card only: which design (default "note")
  src?: string; // picture only: the project's own copy, "pictures/<name>-<8 hex digits>.jpg" or ".png"
  ratio?: number; // picture only: its width over its height
  edge?: PictureEdge; // picture only: what is around it (default "plain")
  whole?: {src: string; ratio?: number}; // picture only: the one it was cut out of
  credit?: string; // picture only: who made it and how it may be used; never rendered
  // When, in seconds of the finished video
  clip?: string; // stick to this clip: it moves with it (not for the end card)
  start?: number; // seconds after the clip starts; without clip, after 0:00
  dur?: number; // seconds on screen; unset: a label, caption or bubble on a clip lasts until the clip ends, anything else 2 s
  hidden?: boolean; // kept but not drawn
  behind?: boolean; // behind the person in its shot
  // Where and how; leave unset to use the video's style
  x?: number; // 0..1 of the width: left edge, centre or right edge, per align
  y?: number; // 0..1 of the height: top edge
  w?: number; // 0..1 of the width: wrap width (a popup: its window's width on screen)
  align?: TextAlign;
  scale?: number; // size multiplier, 1 = the look's size (0.2..5)
  font?: FontName;
  color?: string; // #RRGGBB
  highlight?: string; // #RRGGBB for *starred* words, and for a card's second colour
  fill?: string; // card only: #RRGGBB, what it is written on
  turn?: number; // overlays only: degrees clockwise (-180..180)
  // How it moves (not a popup, which opens and closes by itself). Leave enter or exit unset for the kind's own way
  enter?: TextMotion; // how it comes on, in its first moments ('none': at once)
  exit?: TextMotion; // how it goes, in its last ones
  shake?: boolean; // it trembles for as long as it shows
  originalMotion?: CaptionMotion; // caption drawing and its local word link
  follow?: TextFollow; // caption only: it keeps up with what is said
  auto?: boolean; // made by Auto captions, which replaces it the next time
  note?: string; // never rendered
};

// `at` keeps the original word times. The clock changes when the shot is trimmed, split or sped up.
export type TextFollow = {
  type: 'highlight' | 'build'; // the word being said takes the highlight colour, or each word shows once it is said
  at: number[];
  clock?: {elapsed: number; rate: number}; // original caption seconds at local zero and per output second
};

// One music track under the cut, from frame 0 to its own end or the cut's. It never loops.
export type Soundtrack = {
  src: string; // the project's own copy, "music/<generated id>.mp3"
  name: string; // the imported file's name, for the editor
  duration: number; // seconds of audio in the file, measured on import
  start?: number; // seconds into the music to start from
  muted?: boolean; // keep it in the edit but out of the preview and the MP4
  includeInExport?: boolean; // true: mix it into the MP4 too. Otherwise it only plays in previews
  volume?: number; // gain, linear 0..2 (1 = as recorded, the default)
  fadeIn?: number; // output seconds from the start of the cut
  fadeOut?: number; // output seconds up to where the music stops
};

// The sounds Studio has. Their names and lengths are in sounds.ts, and server/soundMaker.ts makes them.
export const SOUND_NAMES = ['whoosh', 'swipe', 'deep-whoosh', 'riser', 'boom', 'thud', 'pop', 'click', 'tick', 'glitch', 'ding', 'chime', 'sparkle'] as const;
export type SoundName = (typeof SOUND_NAMES)[number];

// A sound at one moment of the cut, in the preview and in the MP4. It plays once, up to the cut's end at the latest.
export type Sound = {
  id: string; // stable
  src: string; // one of SOUND_NAMES, or the project's own copy of a file, "sounds/<generated id>.flac"
  name?: string; // a file: what it was called, for the editor
  duration?: number; // a file: seconds of audio in it, measured on import
  // When, in seconds of the finished video
  clip?: string; // stick to this clip: it moves with it
  start?: number; // seconds after the clip starts (below 0: before it); without clip, after 0:00
  dur?: number; // seconds it plays; unset: to its own end
  in?: number; // seconds into the sound to start from
  muted?: boolean; // kept but not heard
  volume?: number; // gain, linear 0..2 (1 = as it is, the default)
  fadeIn?: number; // seconds from its start
  fadeOut?: number; // seconds up to where it stops
  note?: string; // never rendered
};

// A note on a moment of the cut, or on a place in its picture then.
export type Comment = {
  id: string;
  text: string;
  clip?: string; // stuck to this clip: it moves with it, and `start` counts from the clip's start
  start?: number; // seconds after the clip starts, or after 0:00 without a clip. Default 0
  x?: number; // the place it is about, as fractions of the frame. Both or neither
  y?: number;
  done?: boolean; // resolved
};

export type EditDoc = {
  version: 2;
  fps: number; // 30
  width: number; // 1080
  height: number; // 1920
  style?: StyleName; // default "clean"
  preset?: DesktopStyle; // The version applied to this cut, independent of later edits in Styles.
  clips: Clip[]; // play in array order
  scenes?: MotionScene[]; // independent graphics or overlays anchored to a shot
  texts: TextItem[]; // later entries draw on top
  notes?: string; // brief, open corrections, decisions (not rendered)
  soundtrack?: Soundtrack; // music to time the cut to, in the MP4 only when included (shared/soundtrack.ts)
  sounds?: Sound[]; // sound effects, in any order (shared/sounds.ts)
  comments?: Comment[]; // what is still to do, in any order. Never in the video (shared/comments.ts)
};

// Version 1, before texts[]: words were fields on clips and the doc. Only normalizeEdit() reads it.
export type Label = {time: string; text: string};
// A big title in the look's title font; `sub` types on under it.
export type TitleV1 = {text: string; sub?: string; seconds: number};
// The retro "A friendly reminder" dialog a cursor clicks away; it may run past its clip's end.
export type PopupV1 = {
  text: string;
  title?: string; // title bar, default "A friendly reminder"
  button?: string; // default "Thanks!"
  at?: number; // seconds after the clip starts, default 0.25
  seconds?: number; // how long it stays up, cursor click included, default 2
  y?: number; // top edge as a fraction of the frame, default 0.56
};
export type ClipV1 = Clip & {label?: Label | null; caption?: string; bubble?: string; popup?: PopupV1 | null; title?: TitleV1 | null};
export type EditDocV1 = {
  version: 1;
  fps: number;
  width: number;
  height: number;
  style?: StyleName;
  title?: TitleV1 | null;
  endCard?: {text: string; seconds: number} | null;
  clips: ClipV1[];
  notes?: string;
};

export type MediaInfo = {
  protected?: boolean; // private across all videos in this project, including their older cuts
  missing?: boolean;
  src: string; // "raw/IMG_0412.MOV"
  duration: number;
  width: number;
  height: number;
  rotation: number;
  hdr: boolean;
  proxy: string | null; // "proxies/IMG_0412.mp4" when generated
  thumb: string | null; // "thumbs/IMG_0412.jpg"
  matte?: string; // "mattes/….mp4" when the person in it has been found
  revision?: string; // changes when the file the preview plays (the proxy, else src) is replaced at its path
};

export type VersionSummary = {stamp: number; clips: number; texts: number; scenes?: number; seconds: number; summary: string; frame: number};
export type VersionList = {versions: VersionSummary[]; skipped: number};

// starting: the tab's own stage until the server gives the job an id. finishing: too late to cancel, the movie
// is moving into out/. cancelling: accepted, the work is still stopping.
export type RenderStatus = {id: string; progress: number; format?: ExportFormat} & (
  | {stage: 'starting' | 'bundling' | 'rendering' | 'finishing' | 'cancelling'}
  | {stage: 'done'; out: string}
  | {stage: 'error'; error: string}
  | {stage: 'cancelled'}
);
export const isRendering = (status: RenderStatus | null): boolean =>
  !!status && status.stage !== 'done' && status.stage !== 'error' && status.stage !== 'cancelled';
export const canCancelRender = (status: RenderStatus): boolean =>
  status.stage === 'bundling' || status.stage === 'rendering';

// One folder under videos/, as the project picker shows it.
export type ProjectSummary = {
  name: string;
  hasEdit: boolean; // false: footage only, no cut yet
  style: StyleName | null;
  coverTitle: TextItem | null; // the video's title text, drawn over the cover
  clips: number;
  seconds: number;
  raw: number; // raw clips in raw/
  cover: string | null; // "thumbs/IMG_1416.jpg": the first clip's thumbnail, never a masked recording's
  coverRevision?: string; // tells the cover's file from an earlier one at the same path
  coverFrame?: {src: string; at: number}; // fallback for a library without thumbnails
  render: {file: string; at: number} | null; // newest mp4 in out/ ("out/x.mp4", ms)
  updated: number; // ms: newest of edit.json and the render
};

export const clipSpeed = (c: Clip) => (c.speed && c.speed > 0 ? c.speed : 1);
export const clipFrames = (c: Clip, fps: number) => Math.max(1, Math.round(((c.out - c.in) / clipSpeed(c)) * fps));

// Camera audio level. One gain curve drives the preview, the render and the timeline's waveform: the
// clip's volume times a linear fade-in from silence and a linear fade-out to silence. Two fades that
// overlap on a short clip multiply. Mute is separate: a muted clip has no camera audio at all.
export const VOLUME_MAX = 2;
const fadeSeconds = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
export const clipVolume = (c: Clip) => (typeof c.volume === 'number' && Number.isFinite(c.volume) ? Math.min(VOLUME_MAX, Math.max(0, c.volume)) : 1);
export const clipFadeIn = (c: Clip) => fadeSeconds(c.fadeIn);
export const clipFadeOut = (c: Clip) => fadeSeconds(c.fadeOut);
// Whether the clip's audio differs from the recording anywhere (a volume or a fade).
export const clipHasGain = (c: Clip) => clipVolume(c) !== 1 || clipFadeIn(c) > 0 || clipFadeOut(c) > 0;

// The gain `t` output seconds after the clip starts (0 outside the clip).
export function clipGainAt(c: Clip, fps: number, t: number): number {
  const len = clipFrames(c, fps) / fps;
  if (!(t >= 0 && t <= len)) return 0;
  const fi = clipFadeIn(c);
  const fo = clipFadeOut(c);
  return clipVolume(c) * (fi > 0 ? Math.min(1, t / fi) : 1) * (fo > 0 ? Math.min(1, (len - t) / fo) : 1);
}

// The gain on the clip's output frame `f` (0 = its first frame): the curve at the middle of the frame.
export const clipGain = (c: Clip, fps: number, f: number) => (f >= 0 && f < clipFrames(c, fps) ? clipGainAt(c, fps, (f + 0.5) / fps) : 0);

type Timeline = Pick<EditDoc, 'clips' | 'fps' | 'scenes'>;

export const clipsTotal = (edit: Pick<Timeline, 'clips' | 'fps'>): number =>
  edit.clips.reduce((n, clip) => n + clipFrames(clip, edit.fps), 0);

// The duration of the saved cut. Only standalone graphics can extend the recording.
export function timelineFrames(edit: Timeline): number {
  let end = clipsTotal(edit);
  for (const scene of edit.scenes ?? []) if (!scene.clip) end = Math.max(end, scene.from + scene.frames);
  return end;
}

export const hasContent = (edit: Timeline | null | undefined): boolean =>
  !!edit && (edit.clips.length > 0 || !!edit.scenes?.some(scene => !scene.clip));

// Remotion requires at least one frame, including while a draft is empty.
export const totalFrames = (edit: Timeline): number => Math.max(1, timelineFrames(edit));

export const emptyEdit = (): EditDoc => ({
  version: 2,
  fps: 30,
  width: 1080,
  height: 1920,
  clips: [],
  texts: [
    {id: 'title', kind: 'title', dur: 2, text: 'day in\nmy life', sub: 'as a swe intern'},
    {id: 'end', kind: 'end', dur: 1.5, text: 'follow for more!'},
  ],
  notes: '',
});
