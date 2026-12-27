import assert from 'node:assert/strict';
import test from 'node:test';
import {emptyEdit, type Clip, type EditDoc, type Sound, type TextItem} from '../shared/types.ts';
import {reviewMoments} from '../shared/comparison.ts';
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

test('text animations read by their names', () => {
  const now = cut([clip('a')], [caption('line', 'Coffee', {enter: 'words', shake: true})]);
  const saved = cut([clip('a')], [caption('line', 'Coffee', {exit: 'none', shake: false})]);
  assert.deepEqual(rows(compareVersions(now, saved)), [['Caption · “Coffee”', 'way in from word by word to default · way out from default to none · shake from on to off']]);
  assert.deepEqual(compareVersions(saved, cut([clip('a')], [caption('line', 'Coffee', {exit: 'none'})])), [], 'a shake turned on and off again');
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

test('sound effects go by their names, and their order says nothing', () => {
  const heard = (...sounds: Sound[]): EditDoc => cut([clip('a'), clip('b')], [], {sounds});
  const whoosh: Sound = {id: 'one', src: 'whoosh', clip: 'b', start: -0.5};
  const kettle: Sound = {id: 'two', src: 'sounds/0a1b2c3d-0000-4000-8000-0123456789ab.flac', name: 'kettle.wav', duration: 3};
  const plain = cut([clip('a'), clip('b')]);
  assert.deepEqual(titles(compareVersions(plain, heard(whoosh, kettle))), ['Add 2 sounds']);
  assert.deepEqual(compareVersions(plain, heard(whoosh))[0].changes, [{verb: 'add', noun: 'sound', label: 'Sound · Whoosh', detail: '', jump: {inCurrent: false, frame: 45, seconds: 1.5}}]);
  assert.deepEqual(rows(compareVersions(heard(whoosh, kettle), heard(whoosh))), [['Sound · kettle.wav', '']]);
  assert.deepEqual(compareVersions(heard(whoosh, kettle), heard(kettle, whoosh)), []);
  assert.deepEqual(rows(compareVersions(heard(whoosh), heard({...whoosh, src: 'boom', start: 0, in: 0.2, volume: 0.5, muted: true}))), [[
    'Sound · Whoosh', 'becomes Boom · timing from 1.50–2.20 s to 2.00–3.60 s · trim from 0 s to 0.2 s · sound from on to muted · volume from 100% to 50%',
  ]]);
  assert.deepEqual(reviewMoments(plain, heard(whoosh)), [{frame: 45, label: 'sound · Whoosh'}]);
  assert.deepEqual(reviewMoments(heard(whoosh, kettle), heard({...whoosh, volume: 0.5})), [{frame: 0, label: 'Remove sound · kettle.wav'}, {frame: 45, label: 'sound · 50% volume · Whoosh'}]);
});

const track = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({src: 'music/3f2b8c1e-7d4a-4e5b-9a6f-0c1d2e3f4a5b.mp3', name: 'Morning coffee.mp3', duration: 92, ...extra});
const scored = (soundtrack: unknown): EditDoc => cut([clip('a')], [], {soundtrack});

test('soundtrack levels and export read from now to after the restore', () => {
  const now = scored(track({volume: 0.6, includeInExport: true}));
  const saved = scored(track());
  assert.deepEqual(titles(compareVersions(now, saved)), ['Change 1 project detail']);
  assert.deepEqual(rows(compareVersions(now, saved)), [
    ['Soundtrack · Morning coffee.mp3', 'volume from 60% to 100% · Music export from included to preview only'],
  ]);
  assert.deepEqual(rows(compareVersions(saved, now)), [
    ['Soundtrack · Morning coffee.mp3', 'volume from 100% to 60% · Music export from preview only to included'],
  ]);
  assert.deepEqual(rows(compareVersions(saved, scored(track({start: 12.5, muted: true, fadeIn: 1.5, fadeOut: 2})))), [[
    'Soundtrack · Morning coffee.mp3',
    'start from 0 s to 12.5 s · sound from on to muted · fade in from 0 s to 1.5 s · fade out from 0 s to 2 s',
  ]]);
});

test('an added, removed or replaced soundtrack goes by its name', () => {
  const now = scored(track({volume: 0.6}));
  const other = scored(track({src: 'music/other.mp3', name: 'Night drive.mp3', duration: 40}));
  assert.deepEqual(titles(compareVersions(short, now)), ['Add 1 project detail']);
  assert.deepEqual(rows(compareVersions(short, now)), [['Soundtrack · Morning coffee.mp3', '']]);
  assert.deepEqual(titles(compareVersions(now, short)), ['Remove 1 project detail']);
  assert.deepEqual(rows(compareVersions(now, short)), [['Soundtrack · Morning coffee.mp3', '']]);
  assert.deepEqual(rows(compareVersions(now, other)), [['Soundtrack · Morning coffee.mp3', 'becomes Night drive.mp3 · volume from 60% to 100%']]);
  const sameName = scored(track({src: 'music/other.mp3', volume: 0.6}));
  assert.deepEqual(rows(compareVersions(now, sameName)), [['Soundtrack · Morning coffee.mp3', 'file changed']]);
});

test('soundtrack defaults are not changes, spelled out or not', () => {
  const spelledOut = track({start: 0, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, includeInExport: false});
  assert.deepEqual(compareVersions(scored(track()), scored(spelledOut)), []);
  assert.deepEqual(compareVersions(scored(spelledOut), scored(track({volume: null}))), []);
  assert.deepEqual(compareVersions(short, scored(null)), []);
});

test('a soundtrack that cannot be read keeps the generic words', () => {
  const unreadable = ['loud', 42, [], {}, track({name: ' '}), track({duration: undefined}), track({volume: 'loud'}), track({volume: 9}), track({fadeIn: -1}), track({muted: 'yes'})];
  for (const soundtrack of unreadable) {
    assert.deepEqual(rows(compareVersions(scored(soundtrack), scored(track()))), [['Soundtrack', 'changed']]);
    assert.deepEqual(rows(compareVersions(scored(track()), scored(soundtrack))), [['Soundtrack', 'changed']]);
    assert.deepEqual(rows(compareVersions(scored(soundtrack), short)), [['Soundtrack', '']]);
  }
  assert.deepEqual(rows(compareVersions(scored(track()), scored(track({loop: true})))), [['Soundtrack · Morning coffee.mp3', 'loop added']]);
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

test('compare nested graphics by ID and jump to a changed pose in local clip time', () => {
  const graphic = (color: string, amount: number) => cut([clip('a'), clip('b')], [], {scenes: [{
    id: 'opening', version: 1, name: 'Opening', clip: 'b', from: 4, frames: 21, layers: [
      {type: 'group', id: 'group', layers: [
        {type: 'circle', id: 'marker', name: 'Dot', r: 4, fill: color, keys: [{at: 0.25, y: amount}]},
      ]},
    ],
  }]});
  const before = graphic('#aaaaaa', 10);
  const saved = graphic('#3366ff', 20);
  const groups = compareVersions(before, saved);
  assert.deepEqual(titles(groups), ['Change 1 layer']);
  assert.deepEqual(rows(groups), [['Opening · Dot', 'fill from #aaaaaa to #3366ff · keyframes changed']]);
  assert.deepEqual(groups[0].changes[0].jump, {inCurrent: false, frame: 69, seconds: 69 / 30});
  assert.deepEqual(reviewMoments(before, saved)[0].range, {from: 64, len: 21});
  assert.equal(reviewMoments(before, saved)[0].frame, 69);
  assert.deepEqual(compareVersions(saved, structuredClone(saved)), []);
});

test('graphics additions and removals seek the side that contains them and never print saved programs or asset paths', () => {
  const original = cut([]);
  const opened = cut([], [], {scenes: [{
    version: 1, id: 'end', name: 'Logo', from: 20, frames: 10, layers: [{type: 'logo', id: 'mark', size: 100}],
  }]});
  for (const [current, saved, removing] of [[opened, original, true], [original, opened, false]] as const) {
    const groups = compareVersions(current, saved);
    assert.deepEqual(titles(groups), [removing ? 'Remove 1 scene' : 'Add 1 scene']);
    assert.deepEqual(groups[0].changes[0].jump, {inCurrent: removing, frame: 25, seconds: 25 / 30});
  }
  const changed = structuredClone(opened);
  changed.scenes![0].background = '#abbbee';
  changed.scenes![0].source = JSON.stringify({layers: [], title: 'secret words'});
  changed.scenes![0].layers.push({id: 'asset', type: 'image', width: 100, height: 100, src: 'pictures/private-12345678.png'});
  const groups = compareVersions(changed, opened);
  assert.deepEqual(titles(groups), ['Remove 1 layer', 'Change 1 scene']);
  assert.ok(groups[0].changes[0].jump?.inCurrent);
  assert.match(groups[1].changes[0].detail, /background/);
  assert.doesNotMatch(JSON.stringify(groups), /secret words|private-12345678|Project detail/);
});

test('a layer reorder produces one row and sampled motion seeks the changed output frame', () => {
  const current = cut([], [], {scenes: [{
    version: 1, name: 'Three dots', id: 'dots', from: 5, frames: 11,
    layers: ['a', 'b', 'c'].map(id => ({id, type: 'circle', r: 30, samples: {x: [20, 50, 70]}})),
  }]});
  const saved = structuredClone(current);
  const [a, b, c] = saved.scenes![0].layers;
  c.samples!.x![2] = 99;
  saved.scenes![0].layers = [b, a, c];
  const groups = compareVersions(current, saved);
  assert.deepEqual(titles(groups), ['Reorder 1 layer', 'Change 1 layer']);
  assert.equal(groups[1].changes[0].jump?.frame, 15);
  assert.equal(groups[1].changes[0].label, 'Three dots · c');
});
