// Run with node --test scripts/check-assistant.ts. Uses synthetic edits and no provider calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewMoments} from '../shared/comparison.ts';
import {focusFrame, targetFrame, type AgentTarget, type EditPolicy} from '../shared/assistant.ts';
import {emptyEdit, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {InvalidSuggestion, planEdit} from '../server/assistantPlan.ts';
import {sampleFrames} from '../server/assistantProvider.ts';

const before: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'walk', src: 'raw/1.mp4', in: 0, out: 2.5},
    {id: 'bus', src: 'raw/2.mp4', in: 1, out: 4, speed: 2},
  ],
  texts: [
    {id: 'hook', kind: 'title', text: 'day in my life', dur: 2},
    {id: 'time', kind: 'caption', text: 'running late', clip: 'bus', start: 0.1},
  ],
};
const media: MediaInfo[] = [1, 2, 3].map(n => ({
  src: 'raw/' + n + '.mp4', duration: 5, width: 1080, height: 1920, rotation: 0, proxy: null, thumb: null, hdr: false,
}));
const selected: AgentTarget = {kind: 'text', id: 'time'};
const shot: AgentTarget = {kind: 'clip', id: 'walk'};
const text = (set: object) => ({op: 'text', id: 'time', set});
const clip = (set: object) => ({op: 'clip', id: 'walk', set});
const reorder = {op: 'order', ids: ['bus', 'walk']};
type Case = [string, unknown[], AgentTarget | null, EditPolicy, boolean];
const cases: Case[] = [
  ['caption scale', [text({scale: 1.25})], selected, 'Hybrid', true],
  ['caption wording and position', [text({text: 'late again'}), text({y: 0.6})], selected, 'Hybrid', true],
  ['camera mute', [clip({muted: true})], shot, 'Hybrid', true],
  ['short trim', [clip({in: 0.25})], shot, 'Hybrid', true],
  ['all changes under Review', [text({scale: 1.25})], selected, 'Review', false],
  ['no selection', [text({scale: 1.25})], null, 'Hybrid', false],
  ['different selection', [clip({muted: true})], selected, 'Hybrid', false],
  ['two targets', [clip({muted: true}), text({scale: 1.25})], shot, 'Hybrid', false],
  ['hide caption', [text({hidden: true})], selected, 'Hybrid', false],
  ['detach caption', [text({clip: null})], selected, 'Hybrid', false],
  ['delete caption', [{op: 'deleteText', id: 'time'}], selected, 'Hybrid', false],
  ['reorder', [reorder], shot, 'Hybrid', false],
  ['split', [{op: 'split', id: 'walk', frame: 30, newId: 'right'}], shot, 'Hybrid', false],
  ['long trim in stages', [clip({in: 0.5}), clip({in: 1.1})], shot, 'Hybrid', false],
  ['project style', [{op: 'style', style: 'clean'}], shot, 'Hybrid', false],
];
for (const [name, operations, selection, policy, automatic] of cases) {
  test(name + ' → ' + (automatic ? 'apply' : 'review'), () => {
    const untouched = structuredClone(before);
    const plan = planEdit({before, operations, selection, policy, media});
    assert.ok(plan);
    assert.equal(plan.automatic, automatic);
    assert.deepEqual(before, untouched);
    assert.notDeepEqual(before, plan.after);
    assert.ok(plan.changes.length);
  });
}

test('a reorder keeps the caption with the bus and the opening title free', () => {
  const plan = planEdit({before, operations: [reorder], media, selection: shot, policy: 'Hybrid'})!;
  assert.equal(targetFrame(before, selected), 78);
  assert.equal(focusFrame(before, selected), 86);
  assert.deepEqual(reviewMoments(before, plan.after).map(m => m.frame), [0, 45]);
  assert.match(reviewMoments(before, plan.after)[0].label, /1.mp4 → 2.mp4/);
  assert.equal(targetFrame(plan.after, selected), 3);
  assert.equal(targetFrame(plan.after, shot), 45);
  assert.equal(targetFrame(plan.after, {kind: 'text', id: 'hook'}), 0);
  assert.equal(targetFrame(plan.after, {kind: 'clip', id: 'deleted'}), undefined);
});

test('Ask discards even valid operations, no-op replies never create proposals', () => {
  assert.equal(planEdit({before, operations: [reorder], selection: selected, media, policy: 'Ask'}), null);
  for (const operations of [[], undefined, [text({text: 'running late'})], [{op: 'order', ids: ['walk', 'bus']}]]) {
    assert.equal(planEdit({before, operations, selection: selected, media, policy: 'Review'}), null);
  }
});

test('a first cut can add owned sources and attach a label in one step', () => {
  const result = planEdit({before: emptyEdit(), selection: null, policy: 'Hybrid', media, operations: [
    {op: 'addClip', id: 'start', src: 'raw/3.mp4', in: 0.3, out: 3.3},
    {op: 'addText', id: 'when', set: {kind: 'label', text: 'on the bus', time: '8:00 am', clip: 'start'}},
  ]})!;
  assert.equal(result.automatic, false);
  assert.equal(result.after.clips[0].src, 'raw/3.mp4');
  assert.equal(targetFrame(result.after, {kind: 'text', id: 'when'}), 0);
});

test('a privacy mask requires review for timing, removal and reframing', async () => {
  const masked = structuredClone(before);
  masked.clips[0].blur = [{x: 0.1, y: 0.3, w: 0.2, h: 0.2}];
  for (const set of [{in: 0.1}, {speed: 1.1}, {zoom: {x: 0.3, y: 0.4, scale: 1.2}}, {blur: []}]) {
    const result = planEdit({before: masked, operations: [clip(set)], selection: shot, policy: 'Hybrid', media})!;
    assert.equal(result.automatic, false);
  }
  // Neither use of this source should be sampled. The invalid project name catches any attempted read.
  const samples = await sampleFrames('../invalid', [masked.clips[0], before.clips[0]], media, AbortSignal.abort());
  assert.deepEqual(samples, []);
});

const bad: [string, unknown][] = [
  ['unsupported command', {op: 'run', id: 'walk'}],
  ['silent privilege change', {...text({scale: 1.5}), automatic: true}],
  ['out of bounds', clip({out: 8})],
  ['zero duration', clip({in: 2.5})],
  ['unsafe volume', clip({volume: 100})],
  ['negative fade', clip({fadeIn: -1})],
  ['wrong zoom', clip({zoom: {scale: 2, x: -1, y: 0}})],
  ['unreadable caption color', text({color: 'not-a-color'})],
  ['missing anchor', text({clip: 'missing'})],
  ['impossible caption', text({start: 100})],
  ['NaN', text({x: NaN})],
  ['duplicate ids in order', {op: 'order', ids: ['walk', 'walk']}],
  ['dropped shot', {op: 'order', ids: ['walk']}],
  ['unknown clip', {op: 'deleteClip', id: 'unknown'}],
  ['unknown source', {op: 'addClip', id: 'x', src: '../other.mp4', in: 0, out: 1}],
  ['duplicate id', {op: 'addText', id: 'time', set: {kind: 'caption', text: 'hello'}}],
  ['invalid split', {op: 'split', id: 'bus', frame: 1000, newId: 'right'}],
];
for (const [name, operation] of bad) {
  test('reject ' + name + ' without a partial edit', () => {
    const untouched = structuredClone(before);
    assert.throws(() => planEdit({before, operations: [text({scale: 1.2}), operation], selection: selected, policy: 'Hybrid', media}), InvalidSuggestion);
    assert.deepEqual(before, untouched);
  });
}
