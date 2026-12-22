import test from 'node:test';
import assert from 'node:assert/strict';
import {applyTypography, countPeers} from '../src/typography.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const source: TextItem = {id: 'source', kind: 'caption', text: 'first', x: 0.1, align: 'left', font: 'Caveat', scale: 1.4, color: '#FFFFFF'};
const plain: TextItem = {id: 'plain', kind: 'caption', text: 'second'};
const custom = {
  id: 'custom', kind: 'caption', clip: 'c1', start: 0.5, dur: 1.5, hidden: true, text: '*third*', x: 0.3, y: 0.2, w: 0.6,
  align: 'right', scale: 2, font: 'Inter', highlight: '#00FF88', note: 'keep', future: {kept: true},
} as TextItem;
const label: TextItem = {id: 'label', kind: 'label', time: '9:00', text: 'desk', font: 'Inter'};

const editWith = (...texts: TextItem[]): EditDoc => ({...emptyEdit(), clips: [{id: 'c1', src: 'raw/a.mp4', in: 0, out: 3}], notes: 'brief', texts});
const textOf = (edit: EditDoc, id: string): TextItem => edit.texts.find((text) => text.id === id)!;

test('copies only typography and removes what the source leaves unset', () => {
  const edit = editWith(custom, label, source, plain);
  const before = structuredClone(edit);
  const next = applyTypography(edit, 'source');
  const {highlight: _highlight, ...kept} = custom;
  assert.deepEqual(textOf(next, 'custom'), {...kept, font: 'Caveat', scale: 1.4, color: '#FFFFFF'});
  assert.deepEqual(textOf(next, 'plain'), {...plain, font: 'Caveat', scale: 1.4, color: '#FFFFFF'});
  assert.equal('highlight' in textOf(next, 'custom'), false);
  assert.deepEqual(edit, before);
});

test('keeps the stacking order, the source, other kinds and the rest of the edit', () => {
  const edit = editWith(custom, label, source, plain);
  const next = applyTypography(edit, 'source');
  assert.deepEqual(next.texts.map((text) => text.id), ['custom', 'label', 'source', 'plain']);
  assert.equal(textOf(next, 'source'), source);
  assert.equal(textOf(next, 'label'), label);
  assert.deepEqual({...next, texts: []}, {...edit, texts: []});
});

test('a source with no typography clears its peers', () => {
  const next = applyTypography(editWith(plain, source), 'plain');
  assert.deepEqual(textOf(next, 'source'), {id: 'source', kind: 'caption', text: 'first', x: 0.1, align: 'left'});
});

test('works for the other kinds', () => {
  const next = applyTypography(editWith(label, {...label, id: 'other', font: undefined}, plain), 'label');
  assert.equal(textOf(next, 'other').font, 'Inter');
  assert.equal(textOf(next, 'plain'), plain);
});

test('returns the same edit when nothing would change', () => {
  const matching: TextItem = {...plain, font: 'Caveat', scale: 1.4, color: '#FFFFFF'};
  for (const edit of [editWith(), editWith(source), editWith(source, label), editWith(source, matching)]) {
    assert.equal(applyTypography(edit, 'source'), edit);
  }
  const once = applyTypography(editWith(source, custom, plain), 'source');
  assert.equal(applyTypography(once, 'source'), once);
});

test('counts the peers, the ones that change and the ones that lose their own formatting', () => {
  const matching: TextItem = {...source, id: 'matching'};
  const sameFont: TextItem = {...plain, id: 'same-font', font: 'Caveat'}; // gains fields, loses none
  assert.deepEqual(countPeers(editWith(source, plain, custom, matching, sameFont, label), source), {peers: 4, changed: 3, overwritten: 1});
  assert.deepEqual(countPeers(editWith(source, plain), plain), {peers: 1, changed: 1, overwritten: 1});
  assert.deepEqual(countPeers(editWith(source, label), source), {peers: 0, changed: 0, overwritten: 0});
});
