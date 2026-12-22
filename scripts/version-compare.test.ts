import assert from 'node:assert/strict';
import test from 'node:test';
import {emptyEdit, type Clip, type EditDoc, type TextItem} from '../shared/types.ts';
import {compareVersions, type VersionGroup} from '../src/versionCompare.ts';

const clip = (id: string, extra: Partial<Clip> = {}): Clip => ({id, src: 'raw/' + id + '.mp4', in: 0, out: 2, ...extra});
const caption = (id: string, text: string, extra: Partial<TextItem> = {}): TextItem => ({id, kind: 'caption', text, ...extra});
const cut = (clips: Clip[], texts: TextItem[] = [], extra: Record<string, unknown> = {}): EditDoc =>
  Object.assign(emptyEdit(), {clips, texts}, extra);
const titles = (groups: VersionGroup[]): string[] => groups.map(group => group.title);
const rows = (groups: VersionGroup[]): [string, string][] => groups.flatMap(group => group.changes.map(({label, detail}): [string, string] => [label, detail]));

const short = cut([clip('a')]);
const long = cut([clip('a'), clip('b')], [caption('line', 'Coffee first', {clip: 'b'})]);

test('what only the saved version has is added and previews there', () => {
  const groups = compareVersions(short, long);
  assert.deepEqual(titles(groups), ['Add 1 shot, 1 text']);
  assert.deepEqual(rows(groups), [['Shot 2 · b.mp4', ''], ['Caption · “Coffee first”', '']]);
  assert.deepEqual(groups[0].changes.map(change => change.jump), [
    {inCurrent: false, frame: 60, seconds: 2},
    {inCurrent: false, frame: 68, seconds: 68 / 30},
  ]);
});

test('what only the current cut has is removed and previews there', () => {
  const groups = compareVersions(long, short);
  assert.deepEqual(titles(groups), ['Remove 1 shot, 1 text']);
  assert.deepEqual(rows(groups), [['Shot 2 · b.mp4', ''], ['Caption · “Coffee first”', '']]);
  assert.ok(groups[0].changes.every(change => change.jump?.inCurrent));
});

test('a reorder lists only the shot that moves', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(id => clip(id));
  const groups = compareVersions(cut([a, b, c]), cut([c, a, b]));
  assert.deepEqual(titles(groups), ['Reorder 1 shot']);
  assert.deepEqual(rows(groups), [['Shot 3 · c.mp4', 'becomes shot 1']]);
  assert.deepEqual(groups[0].changes[0].jump, {inCurrent: false, frame: 0, seconds: 0});
  assert.deepEqual(titles(compareVersions(cut([a, b, c]), cut([b, c]))), ['Remove 1 shot']);
  assert.deepEqual(titles(compareVersions(cut([b, c]), cut([a, b, c]))), ['Add 1 shot']);
});

test('changed text reads from the current words to the saved ones', () => {
  const now = cut([clip('a')], [caption('line', 'Morning routine v2', {scale: 1.5})]);
  const saved = cut([clip('a')], [caption('line', 'Morning routine', {start: 1})]);
  const groups = compareVersions(now, saved);
  assert.deepEqual(titles(groups), ['Change 1 text']);
  assert.deepEqual(rows(groups), [[
    'Caption · “Morning routine v2”',
    'becomes “Morning routine” · timing from 0.00–2.00 s to 1.00–3.00 s · size from 150% to 100%',
  ]]);
});

test('shot adjustments are named, with exact differences that print the same', () => {
  const now = clip('a', {speed: 2, blur: [{x: 0, y: 0, w: 0.1, h: 0.1}], note: 'Too dark'});
  const saved = clip('a', {in: 0.5, out: 3, muted: true, zoom: {scale: 1.2, x: 0.5, y: 0.5}, blur: [{x: 0.5, y: 0, w: 0.1, h: 0.1}]});
  assert.deepEqual(rows(compareVersions(cut([now]), cut([saved]))), [[
    'Shot 1 · a.mp4',
    'trim from 0.00–2.00 s to 0.50–3.00 s · speed from 2× to 1× · sound from on to muted · framing from 1× zoom to 1.2× zoom · blur changed · note removed',
  ]]);
});

test('project settings, notes and unknown metadata keep their direction', () => {
  const now = cut([clip('a')], [], {style: 'bold', notes: 'Check the ending', soundtrack: {src: 'music/one.mp3'}});
  const saved = cut([clip('a')], [], {notes: ''});
  assert.deepEqual(titles(compareVersions(now, saved)), ['Remove 2 project details', 'Change 1 project detail']);
  assert.deepEqual(rows(compareVersions(now, saved)), [['Notes', ''], ['Soundtrack', ''], ['Style', 'from bold to clean']]);
  assert.deepEqual(titles(compareVersions(saved, now)), ['Add 2 project details', 'Change 1 project detail']);
  const other = cut([clip('a')], [], {style: 'bold', notes: 'Check the ending', soundtrack: {src: 'music/two.mp3'}});
  assert.deepEqual(rows(compareVersions(now, other)), [['Soundtrack', 'changed']]);
});

test('unset values and key order are not changes', () => {
  assert.deepEqual(compareVersions(long, structuredClone(long)), []);
  const spelledOut = cut([{out: 2, in: 0, src: 'raw/a.mp4', id: 'a', speed: 1, muted: false, volume: 1, zoom: null, blur: [], note: ''}], [], {style: 'clean'});
  assert.deepEqual(compareVersions(short, spelledOut), []);
});

test('a version without shots offers nothing to jump to', () => {
  const groups = compareVersions(cut([], [caption('line', 'One')]), cut([], [caption('line', 'Two')]));
  assert.deepEqual(rows(groups), [['Caption · “One”', 'becomes “Two”']]);
  assert.equal(groups[0].changes[0].jump, undefined);
});
