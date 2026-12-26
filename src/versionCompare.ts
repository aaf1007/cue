// What restoring a saved version would do to the current cut, in plain words. Every change is
// written from now to after the restore.
import {focusFrame, type AgentTarget} from '../shared/assistant.ts';
import {canon} from '../shared/comparison.ts';
import {backdropWords} from '../shared/backdrop.ts';
import {EDGE_NAMES, cardOf, pictureName} from '../shared/cards.ts';
import {commentFrame, commentName} from '../shared/comments.ts';
import {effectWords} from '../shared/effects.ts';
import {MOTION_NAMES} from '../shared/motion.ts';
import {soundName, soundSpan} from '../shared/sounds.ts';
import {textName, textSpan, type Span} from '../shared/texts.ts';
import {transitionName, transitionSeconds} from '../shared/transitions.ts';
import {POPUP_WORDS, VOLUME_MAX, clipSpeed, totalFrames, type Clip, type Comment, type EditDoc, type Sound, type TextItem, type TextMotion} from '../shared/types.ts';

type Verb = 'add' | 'remove' | 'move' | 'change';
type Noun = 'shot' | 'text' | 'sound' | 'comment' | 'project detail';
export type VersionJump = {inCurrent: boolean; frame: number; seconds: number};
export type VersionChange = {verb: Verb; noun: Noun; label: string; detail: string; jump?: VersionJump};
export type VersionGroup = {verb: Verb; title: string; changes: VersionChange[]};

// show: the value in words. inLabel: the row's label already names the current value.
type Field<T> = {name: string; keys: string[]; show?: (item: T, edit: EditDoc) => string; inLabel?: boolean};
type FieldChange = {name: string; verb: Verb; detail: string};
type Lane<T> = {
  kind: AgentTarget['kind'] | 'comment';
  noun: Noun;
  items: (edit: EditDoc) => T[];
  fields: Field<T>[];
  label: (item: T, index: number) => string;
  moved?: (from: number, to: number) => string; // unset: the order of its items says nothing
};
type ProjectDetails = Omit<EditDoc, 'clips' | 'texts' | 'sounds' | 'comments'>;
type Levels = {volume?: number | null; muted?: boolean | null; fadeIn?: number | null; fadeOut?: number | null};
// The music a newer editor can put under a cut. src is a generated path, so only the name is shown.
type Track = Levels & {
  src: string;
  name: string;
  duration: number;
  start?: number | null;
  includeInExport?: boolean | null;
};

const VERBS: [verb: Verb, name: string][] = [['add', 'Add'], ['remove', 'Remove'], ['move', 'Reorder'], ['change', 'Change']];
const NOUNS: Noun[] = ['shot', 'text', 'sound', 'comment', 'project detail'];

// Unset means the same as these, so a switch turned on and off again is no change.
const DEFAULTS: Record<string, unknown> = {
  style: 'clean', speed: 1, muted: false, done: false, volume: 1, fadeIn: 0, fadeOut: 0, blur: [],
  hidden: false, behind: false, shake: false, turn: 0, edge: 'plain', start: 0, in: 0, scale: 1, bar: POPUP_WORDS.bar, button: POPUP_WORDS.button, includeInExport: false,
};

const count = (n: number, noun: string): string => n + ' ' + noun + (n === 1 ? '' : 's');
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
const plainKey = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
const range = (from: number, to: number): string => from.toFixed(2) + '–' + to.toFixed(2) + ' s';
const percent = (value: number): string => Math.round(value * 100) + '%';
const seconds = (value: number): string => Number(value.toFixed(2)) + ' s';
const inWords = ({name, detail}: FieldChange): string => (name + ' ' + detail).trim();
const motionName = (motion?: TextMotion): string => (motion ? MOTION_NAMES[motion] : 'Default').toLowerCase();
const fileName = (clip: Clip): string => clip.src.split('/').at(-1) || clip.src;
const kindName = (text: TextItem): string => text.kind === 'end' ? 'end card' : text.kind === 'card' ? cardOf(text).name.toLowerCase() : text.kind;
const inQuotes = (words: string): string => '“' + (words.length > 80 ? words.slice(0, 79) + '…' : words) + '”';
const quoted = (text: TextItem): string => inQuotes(textName(text));
const timing = (span: Span | null, {fps}: EditDoc): string => span ? range(span.from / fps, (span.from + span.len) / fps) : 'no shot';

const LEVELS: Field<Levels>[] = [
  {name: 'sound', keys: ['muted'], show: item => item.muted ? 'muted' : 'on'},
  {name: 'volume', keys: ['volume'], show: item => percent(item.volume ?? 1)},
  {name: 'fade in', keys: ['fadeIn'], show: item => seconds(item.fadeIn ?? 0)},
  {name: 'fade out', keys: ['fadeOut'], show: item => seconds(item.fadeOut ?? 0)},
];

const SHOTS: Lane<Clip> = {
  kind: 'clip',
  noun: 'shot',
  items: edit => edit.clips,
  label: (clip, index) => 'Shot ' + (index + 1) + ' · ' + fileName(clip),
  moved: (from, to) => from === to ? 'plays in a different order' : 'becomes shot ' + (to + 1),
  fields: [
    {name: 'source', keys: ['src'], show: fileName, inLabel: true},
    {name: 'trim', keys: ['in', 'out'], show: clip => range(clip.in, clip.out)},
    {name: 'speed', keys: ['speed'], show: clip => clipSpeed(clip) + '×'},
    ...LEVELS,
    {name: 'transition', keys: ['transition'], show: ({transition}) => transition ? transitionName(transition.type).toLowerCase() + ', ' + seconds(transitionSeconds(transition)) : 'none'},
    {name: 'background', keys: ['backdrop'], show: clip => backdropWords(clip.backdrop).replace(/ background$/, '')},
    {name: 'effects', keys: ['effects'], show: clip => effectWords(clip.effects).toLowerCase() || 'none'},
    {name: 'framing', keys: ['zoom'], show: clip => (clip.zoom?.scale ?? 1) + '× zoom'},
    {name: 'blur', keys: ['blur'], show: clip => clip.blur?.length ? count(clip.blur.length, 'area') : 'none'},
  ],
};

const TEXTS: Lane<TextItem> = {
  kind: 'text',
  noun: 'text',
  items: edit => edit.texts,
  label: text => capital(kindName(text)) + ' · ' + quoted(text),
  moved: () => 'stacks in a different order',
  fields: [
    {name: 'words', keys: ['text', 'time', 'sub', 'bar', 'button'], show: quoted, inLabel: true},
    {name: 'type', keys: ['kind', 'card'], show: kindName},
    {name: 'picture', keys: ['src', 'ratio', 'whole', 'credit'], show: text => pictureName(text.src), inLabel: true},
    {name: 'border', keys: ['edge'], show: text => EDGE_NAMES[text.edge ?? 'plain'].toLowerCase()},
    {name: 'timing', keys: ['clip', 'start', 'dur'], show: (text, edit) => timing(textSpan(edit, text), edit)},
    {name: 'visibility', keys: ['hidden'], show: text => text.hidden ? 'hidden' : 'shown'},
    {name: 'layer', keys: ['behind'], show: text => text.behind ? 'behind the person' : 'in front'},
    {name: 'position', keys: ['x', 'y', 'w', 'align'], show: ({x, y, w, align}) => (x ?? y ?? w ?? align) == null ? 'default' : 'custom'},
    {name: 'turn', keys: ['turn'], show: text => (text.turn ?? 0) + '°'},
    {name: 'size', keys: ['scale'], show: text => percent(text.scale ?? 1)},
    {name: 'font', keys: ['font'], show: text => text.font ?? 'default'},
    {name: 'color', keys: ['color'], show: text => text.color ?? 'default'},
    {name: 'highlight', keys: ['highlight'], show: text => text.highlight ?? 'default'},
    {name: 'background', keys: ['fill'], show: text => text.fill ?? 'default'},
    {name: 'way in', keys: ['enter'], show: text => motionName(text.enter)},
    {name: 'way out', keys: ['exit'], show: text => motionName(text.exit)},
    {name: 'shake', keys: ['shake'], show: text => text.shake ? 'on' : 'off'},
    {name: 'spoken words', keys: ['follow', 'auto']},
  ],
};

const SOUND_EFFECTS: Lane<Sound> = {
  kind: 'sound',
  noun: 'sound',
  items: edit => edit.sounds ?? [],
  label: sound => 'Sound · ' + soundName(sound),
  fields: [
    {name: 'file', keys: ['src', 'name', 'duration'], show: soundName, inLabel: true},
    {name: 'timing', keys: ['clip', 'start', 'dur'], show: (sound, edit) => timing(soundSpan(edit, sound), edit)},
    {name: 'trim', keys: ['in'], show: sound => seconds(sound.in ?? 0)},
    ...LEVELS,
  ],
};

const said = (comment: Comment): string => inQuotes(commentName(comment));
const COMMENTS: Lane<Comment> = {
  kind: 'comment',
  noun: 'comment',
  items: edit => edit.comments ?? [],
  label: comment => 'Comment · ' + said(comment),
  fields: [
    {name: 'words', keys: ['text'], show: said, inLabel: true},
    {name: 'state', keys: ['done'], show: comment => comment.done ? 'resolved' : 'open'},
    {name: 'place', keys: ['clip', 'start', 'x', 'y']},
  ],
};

const PROJECT_FIELDS: Field<ProjectDetails>[] = [
  {name: 'style', keys: ['style'], show: edit => edit.style ?? 'clean'},
  {name: 'frame size', keys: ['width', 'height'], show: edit => edit.width + ' × ' + edit.height},
  {name: 'frame rate', keys: ['fps'], show: edit => edit.fps + ' fps'},
];

const TRACK_FIELDS: Field<Track>[] = [
  {name: 'file', keys: ['src', 'name', 'duration'], show: track => track.name, inLabel: true},
  {name: 'start', keys: ['start'], show: track => seconds(track.start ?? 0)},
  ...LEVELS,
  {name: 'MP4 export', keys: ['includeInExport'], show: track => track.includeInExport ? 'included' : 'preview only'},
];

const valuesOf = (item: object): Record<string, unknown> => item as Record<string, unknown>;

function valueOf(item: object, key: string): string {
  const value = valuesOf(item)[key];
  return canon((value === '' ? null : value) ?? DEFAULTS[key] ?? null);
}

const isAmount = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function isTrack(value: unknown): value is Track {
  if (!value || typeof value !== 'object') return false;
  const {src, name, duration, start, volume, muted, fadeIn, fadeOut, includeInExport} = valuesOf(value);
  return [src, name].every(words => typeof words === 'string' && words.trim() !== '')
    && [duration, start ?? 0, volume ?? 1, fadeIn ?? 0, fadeOut ?? 0].every(amount => isAmount(amount))
    && Number(volume ?? 1) <= VOLUME_MAX
    && [muted ?? false, includeInExport ?? false].every(flag => typeof flag === 'boolean');
}

// Keys without a field of their own (notes, or ones added to edit.json later) go by their name.
function fieldChanges<T extends object>(from: T, to: T, fields: Field<T>[], current: EditDoc, saved: EditDoc): FieldChange[] {
  const known = new Set(fields.flatMap(field => field.keys));
  const others = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(key => !known.has(key))
    .map((key): Field<T> => ({name: plainKey(key), keys: [key]}));
  return [...fields, ...others].flatMap(({name, keys, show, inLabel}): FieldChange[] => {
    if (keys.every(key => valueOf(from, key) === valueOf(to, key))) return [];
    const now = show?.(from, current);
    const next = show?.(to, saved);
    if (now !== next && inLabel) return [{name: '', verb: 'change', detail: 'becomes ' + next}];
    if (now !== next) return [{name, verb: 'change', detail: 'from ' + now + ' to ' + next}];
    const missing = (item: T): boolean => keys.every(key => valueOf(item, key) === 'null');
    if (missing(from)) return [{name, verb: 'add', detail: 'added'}];
    if (missing(to)) return [{name, verb: 'remove', detail: 'removed'}];
    return [{name, verb: 'change', detail: 'changed'}];
  });
}

// The fewest items to move to get the saved order. Items only one side has don't count as moves.
function movedIds(now: {id: string}[], next: {id: string}[]): Set<string> {
  const places = new Map(next.map((item, index) => [item.id, index]));
  const shared = now.map(item => item.id).filter(id => places.has(id));
  const runs: string[][] = []; // the longest run already in order that ends on each item
  for (const id of shared) {
    let best: string[] = [];
    for (const run of runs) {
      if (run.length > best.length && places.get(run.at(-1)!)! < places.get(id)!) best = run;
    }
    runs.push([...best, id]);
  }
  const still = new Set(runs.reduce<string[]>((longest, run) => run.length > longest.length ? run : longest, []));
  return new Set(shared.filter(id => !still.has(id)));
}

function jumpTo(edit: EditDoc, kind: Lane<unknown>['kind'], id: string, inCurrent: boolean): VersionJump | undefined {
  const comment = kind === 'comment' ? edit.comments?.find(one => one.id === id) : undefined;
  const at = !edit.clips.length ? undefined : kind === 'comment' ? comment && commentFrame(edit, comment) : focusFrame(edit, {kind, id});
  if (at == null) return undefined;
  const frame = Math.max(0, Math.min(at, totalFrames(edit) - 1));
  return {inCurrent, frame, seconds: frame / edit.fps};
}

// A shot goes by its number in the current cut. One that comes back goes by its number in the
// saved version. What restoring removes can only be seen in the current cut.
function itemChanges<T extends Clip | TextItem | Sound | Comment>(current: EditDoc, saved: EditDoc, lane: Lane<T>): VersionChange[] {
  const now = lane.items(current);
  const next = lane.items(saved);
  const positions = new Map(now.map((item, index) => [item.id, index]));
  const kept = new Set(next.map(item => item.id));
  const moved = movedIds(now, next);
  const change = (verb: Verb, id: string, label: string, detail: string = ''): VersionChange => {
    const inCurrent = verb === 'remove';
    return {verb, noun: lane.noun, label, detail, jump: jumpTo(inCurrent ? current : saved, lane.kind, id, inCurrent)};
  };
  const removed = now.flatMap((item, index): VersionChange[] => kept.has(item.id) ? [] : [change('remove', item.id, lane.label(item, index))]);
  const others = next.flatMap((item, index): VersionChange[] => {
    const position = positions.get(item.id);
    if (position === undefined) return [change('add', item.id, lane.label(item, index))];
    const label = lane.label(now[position], position);
    const details = fieldChanges(now[position], item, lane.fields, current, saved).map(inWords);
    return [
      ...(lane.moved && moved.has(item.id) ? [change('move', item.id, label, lane.moved(position, index))] : []),
      ...(details.length ? [change('change', item.id, label, details.join(' · '))] : []),
    ];
  });
  return [...removed, ...others];
}

// Empty when only the spelling of a default differs. Undefined when either side isn't a track this
// editor can read, so the change keeps its generic words.
function trackChanges(verb: Verb, current: EditDoc, saved: EditDoc): VersionChange[] | undefined {
  const now = valuesOf(current).soundtrack;
  const next = valuesOf(saved).soundtrack;
  const change = (track: Track, detail: string = ''): VersionChange => ({verb, noun: 'project detail', label: 'Soundtrack · ' + track.name, detail});
  if (verb === 'add') return isTrack(next) ? [change(next)] : undefined;
  if (verb === 'remove') return isTrack(now) ? [change(now)] : undefined;
  if (!isTrack(now) || !isTrack(next)) return undefined;
  const details = fieldChanges(now, next, TRACK_FIELDS, current, saved).map(inWords);
  return details.length ? [change(now, details.join(' · '))] : [];
}

function projectChanges(current: EditDoc, saved: EditDoc): VersionChange[] {
  const details = ({clips: _clips, texts: _texts, sounds: _sounds, comments: _comments, ...rest}: EditDoc): ProjectDetails => rest;
  return fieldChanges(details(current), details(saved), PROJECT_FIELDS, current, saved)
    .flatMap(({name, verb, detail}): VersionChange[] => (name === 'soundtrack' ? trackChanges(verb, current, saved) : undefined)
      ?? [{verb, noun: 'project detail', label: capital(name), detail: verb === 'change' ? detail : ''}]);
}

export function compareVersions(current: EditDoc, saved: EditDoc): VersionGroup[] {
  const all = [...itemChanges(current, saved, SHOTS), ...itemChanges(current, saved, TEXTS), ...itemChanges(current, saved, SOUND_EFFECTS), ...itemChanges(current, saved, COMMENTS), ...projectChanges(current, saved)];
  return VERBS.flatMap(([verb, name]): VersionGroup[] => {
    const changes = all.filter(change => change.verb === verb);
    if (!changes.length) return [];
    const counts = NOUNS.map(noun => ({noun, n: changes.filter(change => change.noun === noun).length})).filter(({n}) => n > 0);
    return [{verb, title: name + ' ' + counts.map(({noun, n}) => count(n, noun)).join(', '), changes}];
  });
}
