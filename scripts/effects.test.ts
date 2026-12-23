import assert from 'node:assert/strict';
import test from 'node:test';
import {effectLook, moveAt} from '../remotion/effectLook.ts';
import {planEdit} from '../server/assistantPlan.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {LOOK_NAMES, MOVE_NAMES, OVER_NAMES, RECIPES, effectWords, readEffects, setAmount, setEffects, toggleEffect} from '../shared/effects.ts';
import {duplicateClip, normalizeEdit, splitClip} from '../shared/texts.ts';
import {LOOK_TYPES, MOVE_TYPES, OVER_TYPES, emptyEdit, type Clip, type ClipEffects, type EditDoc} from '../shared/types.ts';
import {compareVersions} from '../src/versionCompare.ts';

const clip = (id: string, extra: Partial<Clip> = {}): Clip => ({id, src: `raw/${id}.mp4`, in: 0, out: 2, ...extra});
const cut = (...clips: Clip[]): EditDoc => ({...emptyEdit(), texts: [], clips});
const some: ClipEffects = {look: {type: 'warm', amount: 0.6}, move: {type: 'push-in'}, over: [{type: 'grain'}, {type: 'bars', amount: 0.5}]};

test('every effect has a name of its own', () => {
  for (const [types, names] of [[LOOK_TYPES, LOOK_NAMES], [MOVE_TYPES, MOVE_NAMES], [OVER_TYPES, OVER_NAMES]] as [readonly string[], Record<string, string>][]) {
    assert.deepEqual(Object.keys(names).sort(), [...types].sort());
  }
  assert.equal(new Set([LOOK_NAMES, MOVE_NAMES, OVER_NAMES].flatMap((names) => Object.values(names))).size, LOOK_TYPES.length + MOVE_TYPES.length + OVER_TYPES.length);
  assert.equal(effectWords(some), 'Warm, Push in, Grain, Cinema bars');
  assert.equal(effectWords(undefined), '');
  for (const {effects} of RECIPES) assert.equal(readEffects(effects), effects, 'a recipe is fine as it is');
});

// The camera's own frame, put back into the picture: each of its corners has to be on the picture.
test('no edge of the picture shows under any move, however strong and whatever its length', () => {
  const [w, h] = [1080, 1920];
  for (const type of MOVE_TYPES) {
    for (const amount of [0.01, 0.3, 1]) {
      for (const seed of ['a', 'b', 'c7f']) {
        for (const frames of [1, 7, 60, 400]) {
          for (let f = 0; f < frames; f++) {
            const {scale, x, y, turn} = moveAt({type, amount}, f, frames, 30, seed);
            const back = (-turn * Math.PI) / 180;
            for (const [sideX, sideY] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
              const [px, py] = [(sideX * w) / 2 - x * w, (sideY * h) / 2 - y * h];
              const [at, down] = [(px * Math.cos(back) - py * Math.sin(back)) / scale, (px * Math.sin(back) + py * Math.cos(back)) / scale];
              assert.ok(Math.abs(at) <= w / 2 + 0.01 && Math.abs(down) <= h / 2 + 0.01, `${type} at ${amount} shows an edge on frame ${f} of ${frames}: ${at}, ${down}`);
            }
          }
        }
      }
    }
  }
});

test('the same frame always looks the same, and an effect with no strength does nothing', () => {
  for (const type of LOOK_TYPES) {
    const {picture, tint} = effectLook({look: {type, amount: 0}}, 5, 60, 30, 'a');
    assert.ok(tint.every(({opacity}) => opacity === 0));
    assert.ok(!picture.filter || /^(brightness|contrast|saturate)\(1\.0000\)|\(0\.0000(deg)?\)/.test(String(picture.filter)), String(picture.filter));
  }
  for (const type of MOVE_TYPES) {
    assert.deepEqual(effectLook({move: {type}}, 17, 60, 30, 'a'), effectLook({move: {type}}, 17, 60, 30, 'a'));
    assert.deepEqual(moveAt({type, amount: 0}, 17, 60, 30, 'a').scale, 1);
  }
});

test('one that is fine is left alone and others are read as far as they can be', () => {
  assert.equal(readEffects(some), some);
  assert.deepEqual(readEffects({look: 'Golden', move: 'Push In', over: 'light leak'}), {look: {type: 'golden'}, move: {type: 'push-in'}, over: [{type: 'light-leak'}]});
  assert.deepEqual(readEffects({look: {type: 'warm', amount: '0.4'}, over: [{type: 'grain'}, {type: 'grain'}, {type: 'glitter'}]}), {look: {type: 'warm', amount: 0.4}, over: [{type: 'grain'}]});
  assert.deepEqual(readEffects({move: {type: 'shake', amount: 9}}), {move: {type: 'shake'}});
  for (const none of [undefined, null, 'warm', [], {}, {look: {type: 'pink'}}, {over: []}]) assert.equal(readEffects(none), undefined);
  const read = (effects: unknown) => normalizeEdit(cut({...clip('a'), effects} as Clip));
  assert.deepEqual(read(some).warnings, []);
  assert.deepEqual(read({look: 'warm'}).edit.clips[0].effects, {look: {type: 'warm'}});
  assert.ok(!('effects' in read({look: 'pink'}).edit.clips[0]));
  assert.equal(read({look: 'pink'}).warnings.length, 1);
});

test('one look and one move at a time, any number on top', () => {
  const warm = toggleEffect(undefined, 'look', 'warm');
  assert.deepEqual(warm, {look: {type: 'warm'}});
  assert.deepEqual(toggleEffect(warm, 'look', 'cool'), {look: {type: 'cool'}});
  assert.equal(toggleEffect(warm, 'look', 'warm'), undefined);
  const both = toggleEffect(toggleEffect(warm, 'over', 'bars'), 'over', 'grain');
  assert.deepEqual(both, {look: {type: 'warm'}, over: [{type: 'grain'}, {type: 'bars'}]}, 'the bars stay over the grain');
  assert.deepEqual(toggleEffect(both, 'over', 'grain'), {look: {type: 'warm'}, over: [{type: 'bars'}]});
  assert.deepEqual(setAmount(both!, 'over', 'bars', 0.5), {look: {type: 'warm'}, over: [{type: 'grain'}, {type: 'bars', amount: 0.5}]});
  assert.deepEqual(setAmount(setAmount(warm!, 'look', 'warm', 0.3)!, 'look', 'warm', 1), warm);
});

test('one shot or every shot takes them, and split and copied shots keep them', () => {
  const edit = cut(clip('a'), clip('b'), clip('c'));
  const one = setEffects(edit, some, 'b');
  assert.deepEqual(one.clips.map(({effects}) => !!effects), [false, true, false]);
  assert.equal(setEffects(one, some, 'b'), one);
  const all = setEffects(edit, some);
  assert.ok(all.clips.every(({effects}) => effects === some));
  assert.equal(setEffects(all, some), all);
  assert.ok(setEffects(all, undefined).clips.every((clip) => !('effects' in clip)));
  assert.deepEqual(splitClip(one, 'b', 20, 'half', () => 't').clips.map(({effects}) => !!effects), [false, true, true, false]);
  assert.deepEqual(duplicateClip(one, 'b', 'copy', () => 't').clips.map(({effects}) => !!effects), [false, true, true, false]);
});

test('the assistant sets them on a shot, whole each time, and only ones there are', () => {
  const before = cut(clip('a', {effects: some}), clip('b'));
  const media = ['a', 'b'].map((id) => ({src: `raw/${id}.mp4`, duration: 2})) as never;
  const plan = (id: string, effects: unknown) => planEdit({before, operations: [{op: 'clip', id, set: {effects}}], selection: {kind: 'clip', id}, policy: 'Hybrid', media});
  const added = plan('b', {look: {type: 'golden', amount: 0.5}, over: [{type: 'light-leak'}]})!;
  assert.deepEqual(added.after.clips[1].effects, {look: {type: 'golden', amount: 0.5}, over: [{type: 'light-leak'}]});
  assert.deepEqual(added.changes, ['Change clip 2 · golden hour, light leak']);
  assert.equal(added.automatic, true);
  const off = plan('a', null)!;
  assert.ok(!('effects' in off.after.clips[0]));
  assert.deepEqual(off.changes, ['Change clip 1 · no effects']);
  assert.equal(plan('b', {}), null);
  for (const wrong of [{look: {type: 'pink'}}, {look: 'warm'}, {over: {type: 'grain'}}, {over: [null]}, {move: {type: 'shake', amount: 2}}, {glow: 1}, 'warm']) assert.throws(() => plan('b', wrong), JSON.stringify(wrong));
});

test('a comparison names them', () => {
  const [plain, changed] = [cut(clip('a')), cut(clip('a', {effects: some}))];
  assert.deepEqual(reviewMoments(plain, changed), [{frame: 0, label: 'Shot 1 · warm, push in, grain, cinema bars'}]);
  assert.deepEqual(reviewMoments(changed, plain), [{frame: 0, label: 'Shot 1 · no effects'}]);
  const details = (from: EditDoc, to: EditDoc) => compareVersions(from, to).flatMap(({changes}) => changes.map(({detail}) => detail));
  assert.deepEqual(details(plain, changed), ['effects from none to warm, push in, grain, cinema bars']);
  assert.deepEqual(details(changed, setEffects(changed, setAmount(some, 'look', 'warm', 1))), ['effects changed']);
});
