import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {validate} from '../server/validate.ts';
import {hasPartialMask} from '../shared/blur.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {sourcePrivacyProblem, sourcePrivacyRepair, sourceRulesForEdit, sourceRulesForMedia, validSourceRule} from '../shared/sourcePrivacy.ts';
import {duplicateClip, normalizeEdit, orderEdit, splitClip} from '../shared/texts.ts';
import type {Clip, EditDoc} from '../shared/types.ts';
import {maskExportQuestion} from '../src/blurExport.ts';
import {compareVersions} from '../src/versionCompare.ts';

const shot: Clip = {id: 'one', src: 'raw/first.mp4', in: 0, out: 2};
const other: Clip = {...shot, id: 'two', src: 'raw/second.mp4'};
const cut = (...clips: Clip[]): EditDoc => ({version: 2, width: 720, height: 960, fps: 30, clips, texts: []});
const partial = {x: .2, y: .3, w: .4, h: .1, from: .4, to: 1};
const whole = {...partial, x: 0, y: 0, w: 1, h: 1};
const change = (fit: unknown, id = shot.id) => ({op: 'clip', id, set: {fit}});
const propose = (before: EditDoc, ...operations: unknown[]) => planEdit({
  before, operations, selection: {kind: 'clip', id: shot.id}, policy: 'Hybrid', media: [],
});

test('Fill remains the original crop, with no history entry or protection change', () => {
  const legacy = cut({...shot, blur: [partial]});
  const explicit = cut({...shot, fit: 'fill', blur: [partial]});
  validate(explicit);
  assert.equal(propose(legacy, change('fill')), null);
  assert.deepEqual(compareVersions(legacy, explicit), []);
  assert.deepEqual(reviewMoments(legacy, explicit), []);
  assert.deepEqual(sourceRulesForEdit(legacy), sourceRulesForEdit(explicit));
  assert.equal('fit' in sourceRulesForEdit(legacy)[0], false);
});

test('Fit is per shot, reviewed, and survives save, reload, split and duplication with zoom intact', () => {
  const first = {...shot, zoom: {scale: 1.5, x: .3, y: .5}};
  const before = cut(first, other);
  const plan = propose(before, change('fit'))!;
  assert.equal(plan.automatic, false);
  assert.deepEqual(plan.after, cut({...first, fit: 'fit'}, other));
  assert.deepEqual(reviewMoments(before, plan.after), [{frame: 0, label: 'Shot 1 · Fit to canvas'}]);
  assert.match(compareVersions(plan.after, before)[0].changes[0].detail, /Fit to Fill/);
  validate(plan.after);
  const {edit, warnings} = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(plan.after))));
  assert.deepEqual(warnings, []);
  const split = splitClip(edit, first.id, 30, 'split', () => 'text');
  const copy = duplicateClip(split, first.id, 'copy', () => 'text');
  assert.deepEqual(copy.clips.map(c => c.fit), ['fit', 'fit', 'fit', undefined]);
  assert.deepEqual(copy.clips[1].zoom, first.zoom);
  assert.throws(() => planEdit({before, operations: [change('fit')], selection: null, policy: 'Hybrid',
    media: [], match: {keepCuts: true, parts: ['shots']}}), /unchecked/);
});

test('malformed framing cannot silently switch the crop of a protected recording', () => {
  for (const fit of ['cover', false, null, 1, {}]) {
    const invalid = cut({...shot, fit, blur: [partial]} as Clip);
    assert.throws(() => validate(invalid), /framing/);
    assert.throws(() => normalizeEdit(invalid), /framing/);
    assert.throws(() => sourceRulesForEdit(invalid));
    assert.throws(() => propose(cut(shot), change(fit)), /framing/);
  }
});

for (const [from, to] of [['fill', 'fit'], ['fit', 'fill']] as const) {
  test(from + ' to ' + to + ' cannot uncover a partial mask, even across steps and splits', () => {
    const protectedShot = {...shot, fit: from, blur: [partial]};
    const before = cut(protectedShot);
    assert.ok(hasPartialMask(protectedShot));
    const clear = {op: 'clip', id: shot.id, set: {blur: []}};
    assert.throws(() => propose(before, change(to)), /partial privacy mask/);
    assert.throws(() => propose(before, clear, {op: 'split', id: shot.id, frame: 30, newId: 'tail'}, change(to, 'tail')), /partial privacy mask/);
    const full = {...shot, fit: from, blur: [whole]};
    assert.equal(hasPartialMask(full), false);
    const plan = propose(cut(full), change(to))!;
    assert.deepEqual(plan.after, cut({...full, fit: to}));
    assert.equal(sourcePrivacyProblem(plan.after, sourceRulesForEdit(cut(full))), null);
  });

  test(from + ' and ' + to + ' cannot share canvas coordinates for the same protected frames', () => {
    const first = {...shot, fit: from, blur: [partial]};
    const second = {...first, id: 'repeat', fit: to};
    const rules = sourceRulesForMedia(sourceRulesForEdit(cut(first)), [shot.src]);
    assert.equal(rules[0].fit ?? 'fill', from);
    assert.equal(validSourceRule({...rules[0], fit: 'bad'} as unknown as typeof rules[number]), false);
    assert.equal(sourcePrivacyProblem(cut(first), rules), null);
    assert.match(sourcePrivacyProblem(cut(second), rules)!, /Shot 1/);
    assert.equal(maskExportQuestion(cut(first, {...second, fit: from})), null);
    assert.ok(maskExportQuestion(cut(first, second)));
    const repaired = sourcePrivacyRepair(cut(second), rules)!;
    assert.ok(repaired.fullFrame);
    assert.equal(sourcePrivacyProblem(repaired.edit, rules), null);
    assert.deepEqual(second.blur, [partial]);
  });
}
