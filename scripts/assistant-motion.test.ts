import assert from 'node:assert/strict';
import test from 'node:test';
import {InvalidSuggestion, planEdit, type EditPlan} from '../server/assistantPlan.ts';
import {motionInstruction} from '../server/motionInstruction.ts';
import type {EditPolicy} from '../shared/assistant.ts';
import type {MotionDesign} from '../shared/motionDesign.ts';
import {bindMotion, resolveMotion} from '../shared/originalMotion.ts';
import {motionPlan, normalizeEdit, orderEdit} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const caption: TextItem = {
  id: 'line', clip: 'shot', kind: 'caption', text: 'find *a new* way',
  follow: {type: 'highlight', at: [0, 0.4, 0.8, 1.2]}, y: 0.6, enter: 'rise',
};
const design: MotionDesign = {
  version: 1, timing: {relativeTo: 'words', offset: 0, tail: 0.5},
  layers: [{
    color: '#BFE214', width: 6,
    path: [['M', 0, 0], ['Q', 0.4, -0.6, 1, 0], ['L', 0.9, -0.2]],
    keys: [{at: 0, draw: 0, ease: 'out'}, {at: 0.7, draw: 1}, {at: 1, draw: 1, opacity: 0}],
  }],
};
const layer = design.layers[0];
const draw = {op: 'draw', id: caption.id, first: 1, count: 2, design};
const move = {op: 'text', id: caption.id, set: {y: 0.4}};
const split = {op: 'split', id: 'shot', frame: 18, newId: 'later'};
const selection = {kind: 'text', id: caption.id} as const;
const cut = (item: TextItem = caption): EditDoc => ({
  ...emptyEdit(), clips: [{id: 'shot', src: 'raw/fixture.mp4', in: 0, out: 3}], texts: [structuredClone(item)],
});
const propose = (before: EditDoc, operations: unknown[], policy: EditPolicy = 'Hybrid'): EditPlan | null =>
  planEdit({before, operations, selection, policy, media: []});
const drawn = (): EditDoc => cut({...caption, originalMotion: bindMotion(caption, design, {...draw, fps: 30})});

test('the provider example is a complete drawing on an untimed caption', () => {
  const example = motionInstruction.split('\n').find(line => line.startsWith('{"op":"draw"'));
  assert.ok(example);
  const action = {...JSON.parse(example), id: caption.id};
  const result = propose(cut({...caption, follow: undefined}), [action])!;
  assert.equal(result.automatic, false);
  assert.equal(motionPlan(result.after).drawings.size, 1);
});

for (const policy of ['Review', 'Hybrid'] as const) {
  for (const operations of [[draw], [move, draw], [draw, move]]) {
    test(`${operations.map(action => action.op).join(' then ')} on the selection requires approval in ${policy}`, () => {
      const before = cut();
      const result = propose(before, operations, policy)!;
      assert.equal(result.automatic, false);
      assert.deepEqual(result.target, selection);
      assert.match(result.changes.join(' '), /draw.*a new/i);
      const item = result.after.texts[0];
      assert.deepEqual(resolveMotion(item, 30)!.words.map(w => w.word), ['a', 'new']);
      assert.deepEqual(item.originalMotion!.design, design);
      assert.notEqual(item.originalMotion!.design.layers, design.layers);
      assert.deepEqual(before, cut());
    });
  }
}

test('advice ignores even malformed drawings and identical drawings make no proposal', () => {
  assert.equal(propose(cut(), [draw], 'Ask'), null);
  assert.equal(propose(cut(), [{...draw, design: null}], 'Ask'), null);
  assert.equal(propose(drawn(), [draw]), null);
});

test('bind a reusable design to the last two words of a new caption without speech data', () => {
  const add = {op: 'addText', id: 'new', set: {kind: 'caption', text: 'look over here', clip: 'shot'}};
  const timed = {...design, timing: {relativeTo: 'clip', offset: 1, duration: 1}};
  const result = propose(cut(), [move, add, {...draw, id: add.id, design: timed}])!;
  assert.equal(result.automatic, false);
  assert.deepEqual(result.target, {kind: 'text', id: 'new'});
  const item = result.after.texts[1];
  assert.deepEqual(resolveMotion(item, 30)!.words.map(w => w.word), ['over', 'here']);
  assert.doesNotMatch(JSON.stringify(item.originalMotion), /over|here|fixture/);
});

test('refine a split drawing without resetting speech, split clocks, or the other half', () => {
  const splitEdit = propose(cut(), [draw, split])!.after;
  const before = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(splitEdit)))).edit;
  const [left, right] = before.texts;
  const thinner = {...design, layers: [{...layer, width: 3, keys: [{at: 0, draw: 1}, {at: 1, draw: 0}]}]};
  const result = propose(before, [{...draw, id: right.id, design: thinner}])!;
  assert.equal(result.automatic, false);
  assert.deepEqual(result.after.texts[0], left);
  assert.deepEqual(result.after.texts[1], {...right, originalMotion: {...right.originalMotion, design: thinner}});
  assert.equal(resolveMotion(result.after.texts[1], 30)!.from, -6);
  assert.deepEqual(before, splitEdit);
});

test('when the cut precedes the stroke, review the copy where it actually appears', () => {
  const result = propose(cut(), [draw, {...split, frame: 3}])!;
  assert.deepEqual(result.target, {kind: 'text', id: 'later.line'});
  assert.equal(motionPlan(result.after).drawings.size, 1);
  assert.throws(() => propose(result.after, [{...draw, design: {...design, layers: [{...layer, width: 2}]}}]), /outside/i);
});

test('draw after splitting uses the new copy’s speech clock', () => {
  const result = propose(cut(), [split, {...draw, id: 'later.line'}])!;
  assert.equal(result.after.texts[0].originalMotion, undefined);
  assert.equal(resolveMotion(result.after.texts[1], 30)!.from, -6);
});

function rejects(before: EditDoc, operations: unknown[], reason: RegExp): void {
  const untouched = structuredClone(before);
  assert.throws(() => propose(before, operations), (error: unknown) => {
    assert.ok(error instanceof InvalidSuggestion);
    assert.match(error.message, reason);
    return true;
  });
  assert.deepEqual(before, untouched);
}

for (const [name, fields, reason] of [
  ['unknown caption', {id: 'gone'}, /caption|text/i],
  ['negative index', {first: -1}, /first/],
  ['fractional count', {count: 1.25}, /count/],
  ['malformed index', {first: {toString: 1}}, /first/],
  ['missing count', {count: undefined}, /count/],
  ['too many words', {count: 13}, /count/],
  ['past last word', {first: 3}, /words|link/i],
  ['forged anchor', {anchor: {fingerprint: 0}}, /unsupported/i],
  ['forged continuation', {split: {clip: 10, caption: 10}}, /unsupported/i],
  ['script', {design: {...design, script: 'throw 1'}}, /unsupported/i],
  ['asset path', {design: {...design, assets: ['file:///tmp/test.png']}}, /unsupported/i],
  ['URL', {design: {...design, layers: [{...layer, color: 'url(https://example.invalid)'}]}}, /color/],
  ['unknown operation', {design: {...design, layers: [{...layer, path: [['M', 0, 0], ['image', 0, 1]]}]}}, /path/],
  ['oversized design', {design: {...design, layers: Array(7).fill(layer)}}, /layers/],
  ['excess word duration', {design: {...design, timing: {...design.timing, tail: 8}}}, /seconds/],
] as const) {
  test(`reject ${name} without changing the existing drawing`, () => rejects(drawn(), [move, {...draw, ...fields}], reason));
}

for (const op of ['text', 'addText']) {
  for (const [key, value, reason] of [
    ['originalMotion', drawn().texts[0].originalMotion, /unsupported/i],
    ['design', design, /unsupported/i],
    ['follow', caption.follow, /unsupported/i],
    ['draw', draw, /unsupported/i],
    ['text', draw, /invalid text/i],
    ['enter', {script: 'throw 1'}, /animation/i],
    ['src', 'https://example.invalid/asset', /picture/i],
  ] as const) {
    test(`${op} rejects a drawing or unsafe payload in set.${key}`, () => {
      const action = op === 'text' ? move : {op, id: 'new', set: {kind: 'caption', text: 'new words'}};
      rejects(cut(), [{...action, set: {...action.set, [key]: value}}], reason);
    });
  }
}

test('only captions with known speech times accept word timing', () => {
  rejects(cut({...caption, kind: 'title'}), [draw], /caption/i);
  rejects(cut({...caption, follow: undefined}), [draw], /word times/i);
});

for (const [name, action, reason] of [
  ['remove the caption', {op: 'deleteText', id: caption.id}, /caption|removed/i],
  ['remove its clip', {op: 'deleteClip', id: 'shot'}, /caption|removed/i],
  ['hide the caption', {...move, set: {hidden: true}}, /hidden|visible/i],
  ['replace a word', {...move, set: {text: 'find a better way'}}, /link|words/i],
  ['trim off the entire stroke', {op: 'clip', id: 'shot', set: {out: 0.2}}, /outside/i],
] as const) {
  test(`reject the whole proposal if later edits ${name}`, () => rejects(cut(), [move, draw, action], reason));
}

test('the same warning on a previous cut cannot excuse a broken new binding', () => {
  const before = drawn();
  before.texts[0].text = 'find a better way';
  rejects(before, [draw, {...move, set: {text: 'find a faster way'}}], /link|words/i);
});

test('a split copy cannot hide a broken anchor or replace the only visible stroke in the same plan', () => {
  rejects(cut(), [draw, split, {...move, id: 'later.line', set: {text: 'gone', hidden: true}}], /hidden|words/i);
  const replacement = {...draw, id: 'later.line', design: {...design, layers: [{...layer, width: 9}]}};
  rejects(cut(), [draw, {...split, frame: 3}, replacement], /one drawing/i);
});

test('a final speed change cannot stretch a valid word selection beyond eight seconds', () => {
  const before = cut({...caption, follow: {type: 'build', at: [0, 0.1, 2.2, 2.8]}});
  rejects(before, [draw, {op: 'clip', id: 'shot', set: {speed: 0.25}}], /seconds/i);
});

test('the completed plan must fit the shared frame budget across all captions', () => {
  const before = cut();
  before.texts = Array.from({length: 19}, (_, index) => ({...caption, id: String(index)}));
  rejects(before, before.texts.map(({id}) => ({...draw, id})), /overlap/i);
});
