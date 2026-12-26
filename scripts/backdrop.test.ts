import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {backdropWords, readBackdrop, setBackdrop} from '../shared/backdrop.ts';
import {personSources, textsBehind} from '../shared/behind.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {normalizeEdit, splitClip} from '../shared/texts.ts';
import {emptyEdit, type Clip, type EditDoc, type TextItem} from '../shared/types.ts';
import {withoutPerson} from '../src/mattes.ts';
import {compareVersions} from '../src/versionCompare.ts';

const clip = (id: string, extra: Partial<Clip> = {}): Clip => ({id, src: `raw/${id}.mp4`, in: 0, out: 2, ...extra});
const words = (id: string, extra: Partial<TextItem> = {}): TextItem => ({id, kind: 'caption', text: 'hi', ...extra});
const cut = (clips: Clip[], texts: TextItem[] = []): EditDoc => ({...emptyEdit(), clips, texts});

test('one that is fine is left alone and others are read as far as they can be', () => {
  const fine = {type: 'blur', amount: 0.4} as const;
  assert.equal(readBackdrop(fine), fine);
  const painted = {type: 'color', color: '#112233'} as const;
  assert.equal(readBackdrop(painted), painted);
  assert.deepEqual(readBackdrop('Blur'), {type: 'blur'});
  assert.deepEqual(readBackdrop({type: 'Colour', color: 'red', amount: 0.2}), {type: 'color'});
  assert.deepEqual(readBackdrop({type: 'dark', amount: '-1', color: '#112233'}), {type: 'dark', amount: 0});
  for (const none of [undefined, null, 'forest', [], {}, {color: '#112233'}]) assert.equal(readBackdrop(none), undefined);
  const read = normalizeEdit(cut([{...clip('a'), backdrop: 'gray'} as unknown as Clip], [{...words('t'), behind: 1} as unknown as TextItem]));
  assert.deepEqual(read.edit.clips[0].backdrop, {type: 'grey'});
  assert.equal(read.edit.texts[0].behind, true);
  assert.equal(read.warnings.length, 2);
});

test('the person is looked for only where something goes behind them', () => {
  const clips = [clip('a'), clip('b'), clip('c'), clip('d', {src: 'raw/b.mp4'})];
  assert.deepEqual(personSources(cut(clips)), []);
  assert.deepEqual(personSources(setBackdrop(cut(clips), {type: 'dark'}, 'c')), ['raw/c.mp4']);
  assert.deepEqual(personSources(cut(clips, [words('t', {clip: 'b', behind: true})])), ['raw/b.mp4']);
  assert.deepEqual(personSources(cut(clips, [words('t', {start: 1, dur: 2, behind: true})])), ['raw/a.mp4', 'raw/b.mp4'], 'for as long as it shows');
  assert.deepEqual(personSources(cut(clips, [words('t', {clip: 'b', behind: true, hidden: true})])), []);
});

test('words go behind once every shot they are over has its person', () => {
  const edit = cut([clip('a'), clip('b')], [words('one', {clip: 'a', behind: true}), words('two', {start: 1, dur: 2, behind: true}), words('front', {clip: 'a'})]);
  assert.deepEqual([...textsBehind(edit, () => false)], []);
  assert.deepEqual([...textsBehind(edit, (src) => src === 'raw/a.mp4')], ['one']);
  assert.deepEqual([...textsBehind(edit, () => true)], ['one', 'two']);
});

test('turning it off for one recording leaves the others', () => {
  const edit = cut([clip('a', {backdrop: {type: 'blur'}}), clip('b', {backdrop: {type: 'blur'}})], [words('one', {clip: 'a', behind: true}), words('two', {clip: 'b', behind: true})]);
  const off = withoutPerson(edit, 'raw/a.mp4');
  assert.deepEqual(off.clips.map(({backdrop}) => !!backdrop), [false, true]);
  assert.deepEqual(off.texts.map(({behind}) => !!behind), [false, true]);
  assert.deepEqual(personSources(off), ['raw/b.mp4']);
  assert.equal(withoutPerson(edit, 'raw/other.mp4'), edit);
});

test('both halves of a split shot keep it, and so do words that cover them', () => {
  const edit = cut([clip('a', {backdrop: {type: 'dark'}})], [words('t', {clip: 'a', behind: true})]);
  const halves = splitClip(edit, 'a', 20, 'half', () => 't2');
  assert.deepEqual(halves.clips.map(({backdrop}) => backdrop?.type), ['dark', 'dark']);
  assert.deepEqual(halves.texts.map(({behind}) => behind), [true, true]);
});

test('the assistant sets both, and a comparison names them', () => {
  const before = cut([clip('a')], [words('t', {clip: 'a'})]);
  const plan = (operations: unknown[]) => planEdit({before, operations, selection: null, policy: 'Suggest' as never, media: [{src: 'raw/a.mp4', duration: 2}] as never});
  const made = plan([{op: 'clip', id: 'a', set: {backdrop: {type: 'color', color: '#112233'}}}, {op: 'text', id: 't', set: {behind: true}}])!;
  assert.deepEqual(made.after.clips[0].backdrop, {type: 'color', color: '#112233'});
  assert.equal(made.after.texts[0].behind, true);
  assert.deepEqual(made.changes, ['Change clip 1 · #112233 background', 'Change caption “hi” · behind the person']);
  for (const wrong of [{type: 'forest'}, 'blur', {type: 'blur', amount: 3}, {type: 'color', color: 'red'}, {type: 'blur', src: 'x'}]) assert.throws(() => plan([{op: 'clip', id: 'a', set: {backdrop: wrong}}]), JSON.stringify(wrong));
  assert.deepEqual(reviewMoments(before, made.after).map(({label}) => label), ['Shot 1 · #112233 background', 'caption · behind the person · hi']);
  assert.deepEqual(compareVersions(before, made.after).flatMap(({changes}) => changes.map(({detail}) => detail)), ['background from own to #112233', 'layer from in front to behind the person']);
  const off = planEdit({before: made.after, operations: [{op: 'clip', id: 'a', set: {backdrop: null}}, {op: 'text', id: 't', set: {behind: null}}], selection: null, policy: 'Suggest' as never, media: [{src: 'raw/a.mp4', duration: 2}] as never})!;
  assert.ok(!('backdrop' in off.after.clips[0]));
  assert.ok(!off.after.texts[0].behind);
  assert.equal(backdropWords(null), 'own background');
});
