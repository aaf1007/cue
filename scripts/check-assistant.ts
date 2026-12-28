// Run with node --test scripts/check-assistant.ts. Uses synthetic edits and no provider calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewMoments} from '../shared/comparison.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {focusFrame, targetFrame, type AgentTarget, type EditPolicy} from '../shared/assistant.ts';
import {emptyEdit, type Box, type EditDoc, type MediaInfo} from '../shared/types.ts';
import {InvalidSuggestion, planEdit, type EditPlan} from '../server/assistantPlan.ts';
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
  ['direct reordering on the whole cut', [reorder], null, 'Edit', true],
  ['direct revision of selected clip', [clip({in:1.2})], shot, 'Edit', true],
  ['split selected shot', [{op:'split', id:'walk', frame:30, newId:'right'}], shot, 'Edit', true],
  ['caption on selected shot', [{op:'addText', id:'new', set:{clip:'walk', kind:'caption', text:'Morning'}}], shot, 'Edit', true],
  ['sound on selected shot', [{op:'addSound', id:'hit', set:{clip:'walk', src:'whoosh'}}], shot, 'Edit', true],
  ['caption on another shot', [{op:'addText', id:'new', set:{clip:'bus', kind:'caption', text:'Night'}}], shot, 'Edit', false],
  ['direct revision on an unrelated clip', [clip({muted:true})], selected, 'Edit', false],
  ['direct request spilling past the selection', [clip({muted:true}), text({scale:1.25})], shot, 'Edit', false],
  ['removal of an existing shot', [{op:'deleteClip',id:'bus'}], null, 'Edit', false],
  ['changing privacy coverage', [clip({blur:[{x:0,y:0,w:0.3,h:0.3}]})], shot, 'Edit', false],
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

test('a first cut clears the untouched sample biography and preserves the creator’s own titles', () => {
  const shot = {op:'addClip', id:'new', src:media[0].src, in:0, out:2};
  const cut = (before: EditDoc, ...operations: object[]) => planEdit({
    before, operations:[shot, ...operations], selection:null, policy:'Edit', media,
  })!;
  const draft = emptyEdit();
  assert.deepEqual(cut(draft).after.texts, []);
  const title = {text:'Vancouver', sub:'December'};
  assert.deepEqual(cut(draft, {op:'text',id:'title',set:title}).after.texts, [{...draft.texts[0],...title}]);
  const edited = {...draft,texts:[{...draft.texts[0], ...title}]};
  assert.deepEqual(cut(edited).after.texts,edited.texts);
  assert.equal(cut(edited,{op:'deleteText',id:'title'}).automatic,false);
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

test('a suggestion reads in clip numbers and names, without ids, paths or field names', () => {
  const {changes} = planEdit({before, selection: null, policy: 'Review', media, operations: [
    {op: 'addClip', id: 'last', src: 'raw/3.mp4', in: 0.3, out: 2},
    {op: 'addText', id: 'when', set: {kind: 'label', text: 'on the *bus*', time: '8:00 am', clip: 'last', dur: 1.25}},
    {op: 'clip', id: 'bus', set: {in: 0.5, muted: true}},
    {op: 'split', id: 'walk', frame: 30, newId: 'right'},
    {op: 'deleteClip', id: 'bus'},
    {op: 'deleteText', id: 'hook'},
  ]})!;
  assert.deepEqual(changes, [
    'Add 3 · 0.3–2 s',
    'Add label “on the bus” · time 8:00 am, on clip 3, lasts 1.25 s',
    'Change clip 2 · from 0.5 s, mute',
    'Split clip 1 in two',
    'Remove clip 3 · 2',
    'Remove title “day in my life”',
  ]);
});

test('a transition is asked for by name, and never on the first shot', () => {
  const ask = (...operations: object[]) => planEdit({before, operations, selection: null, policy: 'Review', media});
  const plan = ask(clip({transition: {type: 'whip-left', dur: 0.5}}), {op: 'clip', id: 'bus', set: {transition: {type: 'dip-black'}, muted: true}})!;
  assert.deepEqual(plan.after.clips.map(({transition}) => transition), [undefined, {type: 'dip-black'}]);
  assert.deepEqual(plan.changes, ['Change clip 2 · dip to black transition, mute']);
  assert.equal(ask(clip({transition: {type: 'spin'}})), null);
  const cleared = planEdit({before: plan.after, operations: [{op: 'clip', id: 'bus', set: {transition: null}}], selection: null, policy: 'Review', media})!;
  assert.ok(!('transition' in cleared.after.clips[1]));
  assert.deepEqual(cleared.changes, ['Change clip 2 · plain cut']);
  for (const transition of ['whip-left', {type: 'sparkle'}, {type: 'spin', dur: 9}, {type: 'spin', speed: 2}]) {
    assert.throws(() => ask({op: 'clip', id: 'bus', set: {transition}}), InvalidSuggestion);
  }
});

test('sounds are asked for by name and kept to the file they play', () => {
  const kettle = {src: 'sounds/0a1b2c3d-0000-4000-8000-0123456789ab.flac', name: 'kettle.wav', duration: 3};
  const heard: EditDoc = {...before, sounds: [{id: 'hit', src: 'whoosh', clip: 'bus', start: -0.3, in: 0.1, dur: 0.4}, {id: 'boil', ...kettle}]};
  const mine: AgentTarget = {kind: 'sound', id: 'hit'};
  const ask = (from: EditDoc, ...operations: object[]) => planEdit({before: from, operations, selection: mine, policy: 'Hybrid', media});
  const set = (fields: object) => ({op: 'sound', id: 'hit', set: fields});

  const added = ask(before, {op: 'addSound', id: 'new', set: {src: 'riser', clip: 'bus', start: -2, volume: 0.6}})!;
  assert.deepEqual(added.after.sounds, [{id: 'new', src: 'riser', clip: 'bus', start: -2, volume: 0.6}]);
  assert.deepEqual(added.changes, ['Add sound Riser · on clip 2, starts at −2 s, volume 60%']);
  assert.deepEqual([added.automatic, added.target], [false, {kind: 'sound', id: 'new'}]);

  const quieter = ask(heard, set({volume: 0.5}))!;
  assert.deepEqual([quieter.automatic, quieter.changes], [true, ['Change sound Whoosh · volume 50%']]);
  const swapped = ask(heard, set({src: 'boom'}))!;
  assert.deepEqual(swapped.after.sounds![0], {id: 'hit', src: 'boom', clip: 'bus', start: -0.3}, 'another sound plays whole');
  assert.deepEqual(swapped.changes, ['Change sound Whoosh · now Boom']);
  assert.deepEqual(ask(heard, set({src: kettle.src, dur: 1}))!.after.sounds![0], {id: 'hit', ...kettle, clip: 'bus', start: -0.3, dur: 1});
  assert.deepEqual(ask(heard, {op: 'sound', id: 'boil', set: {src: 'pop'}})!.after.sounds![1], {id: 'boil', src: 'pop'});
  const freed = ask(heard, set({clip: null, start: 1}))!;
  assert.deepEqual([freed.after.sounds![0].clip, freed.automatic, freed.changes], [undefined, false, ['Change sound Whoosh · off its clip, starts at 1 s']]);
  const gone = ask(heard, {op: 'deleteSound', id: 'hit'}, {op: 'deleteSound', id: 'boil'})!;
  assert.ok(!('sounds' in gone.after));
  assert.deepEqual([gone.changes, gone.automatic], [['Remove sound Whoosh', 'Remove sound kettle.wav'], false]);
  assert.equal(ask(heard, set({src: 'whoosh'})), null, 'the sound it has already');
  assert.deepEqual(ask(heard, {op: 'deleteClip', id: 'bus'})!.after.sounds, [heard.sounds![1]]);

  for (const bad of [{src: 'explosion'}, {src: 'https://example.com/a.wav'}, {src: 'sounds/other.wav'}, {volume: 3}, {in: 5}, {dur: 0}, {clip: 'nowhere'}, {start: 60}, {muted: 'yes'}, {name: 'x'}]) {
    assert.throws(() => ask(heard, set(bad)), InvalidSuggestion, JSON.stringify(bad));
  }
  assert.throws(() => ask(heard, {op: 'addSound', id: 'hit', set: {src: 'pop'}}), /Repeated id/);
  assert.throws(() => ask(heard, {op: 'addText', id: 'boil', set: {kind: 'caption', text: 'x'}}), /Repeated id/);
  assert.throws(() => ask(heard, {op: 'addSound', id: 'new', set: {clip: 'bus'}}), InvalidSuggestion);
  assert.throws(() => ask(heard, {op: 'sound', id: 'nope', set: {volume: 1}}), InvalidSuggestion);
});

test('text animations are asked for by name, taken off with null, and left alone on a popup', () => {
  const popup = {id: 'ask', kind: 'popup' as const, text: 'Late again?'};
  const cutWithPopup = {...before, texts: [...before.texts, popup]};
  const ask = (from: EditDoc, ...operations: object[]) => planEdit({before: from, operations, selection: selected, policy: 'Hybrid', media});
  const plan = ask(cutWithPopup, text({enter: 'slide', exit: 'none', shake: true}))!;
  assert.deepEqual(plan.after.texts[1], {...before.texts[1], enter: 'slide', exit: 'none', shake: true});
  assert.deepEqual(plan.changes, ['Change caption “running late” · slide in, out at once, shake']);
  assert.equal(plan.automatic, true, 'a small change to the selected text');
  const back = ask(plan.after, text({enter: null, exit: null, shake: false}))!;
  assert.deepEqual(back.after, cutWithPopup);
  assert.deepEqual(back.changes, ['Change caption “running late” · default way in, default way out, no shake']);
  assert.equal(ask(before, text({shake: false})), null);
  assert.equal(ask(cutWithPopup, {op: 'text', id: 'ask', set: {enter: 'pop', shake: true}}), null);
  assert.deepEqual(ask(before, {op: 'addText', id: 'new', set: {kind: 'popup', text: 'Again?', enter: 'pop'}})!.after.texts.at(-1), {id: 'new', kind: 'popup', text: 'Again?'});
  for (const set of [{enter: 'sparkle'}, {exit: 'Slide'}, {shake: 'yes'}, {enter: 1}]) assert.throws(() => ask(before, text(set)), InvalidSuggestion);
});

test('words put at a margin without an align start or end there, instead of hanging off the frame', () => {
  const placed = (set: object): unknown => {
    const plan = planEdit({before, operations: [{op: 'addText', id: 'new', set: {kind: 'label', text: '6:45 pm', ...set}}], selection: null, policy: 'Review', media});
    return plan!.after.texts.find(t => t.id === 'new')!.align;
  };
  assert.deepEqual([placed({x: 0.06}), placed({x: 0.94}), placed({x: 0.5}), placed({y: 0.2})], ['left', 'right', undefined, undefined]);
  assert.equal(placed({x: 0.06, align: 'center'}), 'center', 'asked for');
  assert.equal(placed({x: 0.06, kind: 'title'}), undefined, 'a title starts at its left anyway');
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

// 48 frames, 1/24 s of source apart: 0.5, 0.5417, …
const quick: EditDoc = {...before, clips: [{...before.clips[0], in: 0.5, out: 2.5, speed: 1.25}, before.clips[1]]};
const box: Box = {x: 0.1, y: 0.3, w: 0.2, h: 0.2};
const early: Box = {...box, to: 1};
const late: Box = {...box, from: 2.8};
const blur = (...boxes: Box[]): object => clip({blur: boxes});
const halve = {op: 'split', id: 'walk', frame: 24, newId: 'right'}; // at 1.5 s of source
const planMask = (operations: unknown[], edit: EditDoc = quick): EditPlan | null =>
  planEdit({before: edit, operations, selection: shot, policy: 'Hybrid', media});
const hidesNothing = (error: unknown): boolean => error instanceof InvalidSuggestion && /hides nothing/.test(error.message);

const unseen: [string, unknown[]][] = [
  ['past the right edge', [blur({...box, x: 1})]],
  ['past the bottom edge', [blur({...box, y: 1})]],
  ['on a source frame the speed skips', [clip({speed: 3}), blur({...box, from: 0.54, to: 0.56})]],
  ['after the shot', [blur(late)]],
  ['before the shot', [blur({...box, to: 0.2})]],
  ['beside a good box', [blur(box, late)]],
  ['trimmed away by a later step', [blur(early), clip({in: 1.2})]],
  ['trimmed away and sent again', [blur(early), clip({in: 1.2, blur: [early]})]],
  ['left on the wrong half of a split', [blur(early), halve, {op: 'deleteClip', id: 'walk'}]],
];
for (const [name, operations] of unseen) {
  test('reject a new blur box ' + name, () => {
    const untouched = structuredClone(quick);
    assert.throws(() => planMask(operations), hidesNothing);
    assert.deepEqual(quick, untouched);
  });
}

test('a new blur box is judged on the finished cut and its picture size', () => {
  const extended = planMask([blur(late), clip({out: 3.5})])!;
  assert.equal(extended.automatic, false);
  assert.deepEqual(extended.after.clips[0].blur, [late]);
  assert.deepEqual(planMask([blur(early), halve])!.after.clips.map(c => c.blur), [[early], [early], undefined]);
  // On from the frame the shot is then split at: judged on the half it went to.
  const second: Box = {...box, from: 1.5, to: 1.7};
  assert.deepEqual(planMask([blur(second), halve])!.after.clips.map(c => c.blur), [[second], [second], undefined]);
  assert.deepEqual(planMask([blur(late), blur(box)])!.after.clips[0].blur, [box]);
  const sliver: Box = {...box, w: 0.001}; // 1.08 px of 1080, 0.72 px of 720
  assert.ok(planMask([blur(sliver)]));
  assert.throws(() => planMask([blur(sliver)], {...quick, width: 720, height: 1280}), hidesNothing);
});

test('a saved mask that hides nothing blocks no edit until it is changed', () => {
  const saved: EditDoc = {...quick, clips: [{...quick.clips[0], blur: [late, early]}, quick.clips[1]]};
  assert.equal(planMask([clip({muted: true})], saved)?.automatic, true);
  for (const operation of [text({scale: 1.25}), reorder, halve, clip({in: 1.2}), blur(late), blur(late, early, box), blur(box), blur()]) {
    assert.equal(planMask([operation], saved)?.automatic, false, JSON.stringify(operation));
  }
  assert.deepEqual(planMask([blur(late, box)], saved)!.after.clips[0].blur, [late, box]);
  assert.throws(() => planMask([blur({...late, x: 0.2}, early)], saved), hidesNothing);
});

test('masks of a shot that was swapped to another recording block no edit and keep their times on the first one', () => {
  const was = {'raw/first.mov': {from: 0.2, to: 0.5}};
  const swapped: Box[] = [{...box, from: -0.8, to: -0.5, was}, {...box, to: -0.2, was}, {...early, was}];
  const saved: EditDoc = {...quick, clips: [{...quick.clips[0], blur: swapped}, quick.clips[1]]};
  assert.deepEqual(planMask([clip({speed: 1})], saved)!.after.clips[0].blur, swapped);
  const sentBack = swapped.map(({was: _was, ...rest}) => rest);
  assert.deepEqual(planMask([blur(...sentBack, box)], saved)!.after.clips[0].blur, [...swapped, box]);
  const moved = {...sentBack[2], x: 0.12}; // Chat sends the changed box without them
  assert.deepEqual(planMask([blur(sentBack[0], sentBack[1], moved)], saved)!.after.clips[0].blur, [swapped[0], swapped[1], {...moved, was}]);
  assert.throws(() => planMask([blur({...box, from: -2, to: -1})]), hidesNothing);
  assert.throws(() => planMask([blur({...box, was: 'soon'} as unknown as Box)]), InvalidSuggestion);
});

test('a damaged hand-written mask can be replaced and blocks no mask on another shot', () => {
  for (const damaged of [{damaged: true}, 'face', 7, null, [null, 'face', {x: 'left'}]]) {
    const saved: EditDoc = {...quick, clips: [{...quick.clips[0], blur: damaged as unknown as Box[]}, quick.clips[1]]};
    const untouched = structuredClone(saved);
    const repaired = planMask([blur(box)], saved)!;
    assert.equal(repaired.automatic, false);
    assert.deepEqual(repaired.after.clips[0].blur, [box]);
    const normalized = normalizeEdit(structuredClone(saved)).edit;
    const firstShot = structuredClone(normalized.clips[0].blur);
    const other = planMask([{op: 'clip', id: 'bus', set: {blur: [box]}}], normalized)!;
    assert.deepEqual(other.after.clips[0].blur, firstShot);
    assert.deepEqual(other.after.clips[1].blur, [box]);
    assert.throws(() => planMask([blur(late)], saved), hidesNothing);
    assert.throws(() => planMask([clip({muted: true})], saved), InvalidSuggestion);
    assert.deepEqual(saved, untouched);
  }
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

test('a normal clip deletion cannot silently remove a protected scene', () => {
  const annotated: EditDoc = {...before, scenes:[{
    id:'tag', name:'Station', version:1, clip:'bus', from:0, frames:12,
    layers:[{type:'logo', id:'badge', size:140, locked:true}],
  }]};
  const remove = () => planEdit({before:annotated, operations:[{op:'deleteClip',id:'bus'}], selection:null, policy:'Review', media});
  assert.throws(remove, (e:Error) => e instanceof InvalidSuggestion && /Unlock.*Station/.test(e.message));
  delete annotated.scenes![0].layers[0].locked;
  assert.equal(remove()?.after.scenes?.length ?? 0,0);
});
