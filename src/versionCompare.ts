// What restoring a saved version would do to the current cut, in plain words. Every change is
// written from now to after the restore.
import {focusFrame, type AgentTarget} from '../shared/assistant.ts';
import {canon} from '../shared/comparison.ts';
import {textName, textSpan} from '../shared/texts.ts';
import {POPUP_WORDS, clipFadeIn, clipFadeOut, clipSpeed, clipVolume, totalFrames, type Clip, type EditDoc, type TextItem} from '../shared/types.ts';

type Verb = 'add' | 'remove' | 'move' | 'change';
type Noun = 'shot' | 'text' | 'project detail';
export type VersionJump = {inCurrent: boolean; frame: number; seconds: number};
export type VersionChange = {verb: Verb; noun: Noun; label: string; detail: string; jump?: VersionJump};
export type VersionGroup = {verb: Verb; title: string; changes: VersionChange[]};

// show: the value in words. inLabel: the row's label already names the current value.
type Field<T> = {name: string; keys: string[]; show?: (item: T, edit: EditDoc) => string; inLabel?: boolean};
type FieldChange = {name: string; verb: Verb; detail: string};
type Lane<T> = {
  kind: AgentTarget['kind'];
  noun: Noun;
  items: (edit: EditDoc) => T[];
  fields: Field<T>[];
  label: (item: T, index: number) => string;
  moved: (from: number, to: number) => string;
};
type ProjectDetails = Omit<EditDoc, 'clips' | 'texts'>;

const VERBS: [verb: Verb, name: string][] = [['add', 'Add'], ['remove', 'Remove'], ['move', 'Reorder'], ['change', 'Change']];
const NOUNS: Noun[] = ['shot', 'text', 'project detail'];

// Unset means the same as these, so a switch turned on and off again is no change.
const DEFAULTS: Record<string, unknown> = {
  style: 'clean', speed: 1, muted: false, volume: 1, fadeIn: 0, fadeOut: 0, blur: [],
  hidden: false, start: 0, scale: 1, bar: POPUP_WORDS.bar, button: POPUP_WORDS.button,
};

const count = (n: number, noun: string): string => n + ' ' + noun + (n === 1 ? '' : 's');
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
const plainKey = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
const range = (from: number, to: number): string => from.toFixed(2) + '–' + to.toFixed(2) + ' s';
const percent = (value: number): string => Math.round(value * 100) + '%';
const fileName = (clip: Clip): string => clip.src.split('/').at(-1) || clip.src;
const kindName = (text: TextItem): string => text.kind === 'end' ? 'end card' : text.kind;
const quoted = (text: TextItem): string => {
  const words = textName(text);
  return '“' + (words.length > 80 ? words.slice(0, 79) + '…' : words) + '”';
};
const timing = (text: TextItem, edit: EditDoc): string => {
  const span = textSpan(edit, text);
  return span ? range(span.from / edit.fps, (span.from + span.len) / edit.fps) : 'no shot';
};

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
    {name: 'sound', keys: ['muted'], show: clip => clip.muted ? 'muted' : 'on'},
    {name: 'volume', keys: ['volume'], show: clip => percent(clipVolume(clip))},
    {name: 'fade in', keys: ['fadeIn'], show: clip => clipFadeIn(clip) + ' s'},
    {name: 'fade out', keys: ['fadeOut'], show: clip => clipFadeOut(clip) + ' s'},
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
    {name: 'type', keys: ['kind'], show: kindName},
    {name: 'timing', keys: ['clip', 'start', 'dur'], show: timing},
    {name: 'visibility', keys: ['hidden'], show: text => text.hidden ? 'hidden' : 'shown'},
    {name: 'position', keys: ['x', 'y', 'w', 'align'], show: ({x, y, w, align}) => (x ?? y ?? w ?? align) == null ? 'default' : 'custom'},
    {name: 'size', keys: ['scale'], show: text => percent(text.scale ?? 1)},
    {name: 'font', keys: ['font'], show: text => text.font ?? 'default'},
    {name: 'color', keys: ['color'], show: text => text.color ?? 'default'},
    {name: 'highlight', keys: ['highlight'], show: text => text.highlight ?? 'default'},
  ],
};

const PROJECT_FIELDS: Field<ProjectDetails>[] = [
  {name: 'style', keys: ['style'], show: edit => edit.style ?? 'clean'},
  {name: 'frame size', keys: ['width', 'height'], show: edit => edit.width + ' × ' + edit.height},
  {name: 'frame rate', keys: ['fps'], show: edit => edit.fps + ' fps'},
];

function valueOf(item: object, key: string): string {
  const value = (item as Record<string, unknown>)[key];
  return canon((value === '' ? null : value) ?? DEFAULTS[key] ?? null);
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

function jumpTo(edit: EditDoc, target: AgentTarget, inCurrent: boolean): VersionJump | undefined {
  const at = edit.clips.length ? focusFrame(edit, target) : undefined;
  if (at === undefined) return undefined;
  const frame = Math.max(0, Math.min(at, totalFrames(edit) - 1));
  return {inCurrent, frame, seconds: frame / edit.fps};
}

// A shot goes by its number in the current cut. One that comes back goes by its number in the
// saved version. What restoring removes can only be seen in the current cut.
function itemChanges<T extends Clip | TextItem>(current: EditDoc, saved: EditDoc, lane: Lane<T>): VersionChange[] {
  const now = lane.items(current);
  const next = lane.items(saved);
  const positions = new Map(now.map((item, index) => [item.id, index]));
  const kept = new Set(next.map(item => item.id));
  const moved = movedIds(now, next);
  const change = (verb: Verb, id: string, label: string, detail: string = ''): VersionChange => {
    const inCurrent = verb === 'remove';
    return {verb, noun: lane.noun, label, detail, jump: jumpTo(inCurrent ? current : saved, {kind: lane.kind, id}, inCurrent)};
  };
  const removed = now.flatMap((item, index): VersionChange[] => kept.has(item.id) ? [] : [change('remove', item.id, lane.label(item, index))]);
  const others = next.flatMap((item, index): VersionChange[] => {
    const position = positions.get(item.id);
    if (position === undefined) return [change('add', item.id, lane.label(item, index))];
    const label = lane.label(now[position], position);
    const details = fieldChanges(now[position], item, lane.fields, current, saved).map(({name, detail}) => (name + ' ' + detail).trim());
    return [
      ...(moved.has(item.id) ? [change('move', item.id, label, lane.moved(position, index))] : []),
      ...(details.length ? [change('change', item.id, label, details.join(' · '))] : []),
    ];
  });
  return [...removed, ...others];
}

function projectChanges(current: EditDoc, saved: EditDoc): VersionChange[] {
  const details = ({clips: _clips, texts: _texts, ...rest}: EditDoc): ProjectDetails => rest;
  return fieldChanges(details(current), details(saved), PROJECT_FIELDS, current, saved)
    .map(({name, verb, detail}): VersionChange => ({verb, noun: 'project detail', label: capital(name), detail: verb === 'change' ? detail : ''}));
}

export function compareVersions(current: EditDoc, saved: EditDoc): VersionGroup[] {
  const all = [...itemChanges(current, saved, SHOTS), ...itemChanges(current, saved, TEXTS), ...projectChanges(current, saved)];
  return VERBS.flatMap(([verb, name]): VersionGroup[] => {
    const changes = all.filter(change => change.verb === verb);
    if (!changes.length) return [];
    const counts = NOUNS.map(noun => ({noun, n: changes.filter(change => change.noun === noun).length})).filter(({n}) => n > 0);
    return [{verb, title: name + ' ' + counts.map(({noun, n}) => count(n, noun)).join(', '), changes}];
  });
}
