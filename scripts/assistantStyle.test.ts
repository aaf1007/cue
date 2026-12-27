import assert from 'node:assert/strict';
import test from 'node:test';
import {InvalidSuggestion, planEdit} from '../server/assistantPlan.ts';
import {referenceSummary, styleReference} from '../server/assistantStyle.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion} from '../shared/originalMotion.ts';
import {normalizeEdit, orderEdit} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const source: TextItem = {kind: 'caption', id: 'a', clip: 'intro', text: 'Opening line',
  font: 'Caveat', highlight: '#aabbcc', x: .2, align: 'left', enter: 'rise', shake: true};
const line: TextItem = {kind: 'caption', id: 'b', clip: 'body', text: 'Keep this', note: 'Important',
  start: .25, dur: 2, color: '#abcdef', scale: 1.3, y: .5, exit: 'fade', follow: {type: 'highlight', at: [0,.45]}};
line.originalMotion = bindMotion(line, yellowLoop, {first: 0, count: 2, fps: 30});
const before: EditDoc = {...emptyEdit(), clips: [
  {id: 'intro', src: 'raw/a.mov', in: 0, out: 2, muted: true},
  {id: 'body', src: 'raw/b.mov', in: 2, out: 5, transition: {type: 'flash', dur: .2},
    effects: {look: {type: 'cool', amount: .4}, over: [{type: 'dust'}]}, speed: 1.1, note: 'Cut on action'},
  {id: 'end', src: 'raw/c.mov', in: 4, out: 7, effects: {move: {type: 'shake'}, look: {type: 'film'}},
    zoom: {x:.5, y:.4, scale:1.8}, backdrop: {type:'blur'}, blur: [{x:.1,y:.2,w:.3,h:.4}], fadeOut:.1},
], texts: [source, line, {...line, id:'hidden', hidden:true, originalMotion: undefined}, {id:'heading', kind:'title', text:'Title'}]};
const copy = {op: 'copyStyle', kind:'text', from:'a', to:['b']};
const shots = {op: 'copyStyle', kind:'clip', from:'body', to:['end']};
const propose = (edit: EditDoc, ...operations: unknown[]) => planEdit({before:edit, operations, media:[],
  selection:{kind:'text', id:'b'}, policy:'Hybrid'});

test('one reviewed operation matches the reference including unset fields, leaving content and timing alone', () => {
  const saved = structuredClone(before);
  const result = propose(before, copy)!;
  assert.equal(result.automatic, false);
  assert.deepEqual(result.target, {kind:'text', id:'b'});
  const {color, scale, y, exit, ...keep} = line;
  const expected = {...keep, font:'Caveat', highlight:'#aabbcc', x:.2, align:'left', enter:'rise', shake:true};
  assert.deepEqual(result.after.texts[1], expected);
  assert.deepEqual(result.after.texts.slice(2), before.texts.slice(2));
  assert.equal(result.after.texts[0], source);
  assert.deepEqual(before, saved);
  assert.equal(propose(result.after, copy), null);
  assert.equal(reviewMoments(before, result.after).length, 1);
  assert.deepEqual(normalizeEdit(JSON.parse(JSON.stringify(orderEdit(result.after)))).warnings, []);
});

for (const [part, patch, clear] of [
  ['typography', {font:'Caveat', highlight:'#aabbcc'}, ['color','scale']],
  ['layout', {x:.2, align:'left'}, ['y']],
  ['animation', {enter:'rise', shake:true}, ['exit']],
] as const) {
  test('match only ' + part + ' across visible peers', () => {
    const expected = {...line, ...patch};
    for (const key of clear) delete expected[key];
    const result = propose(before, {...copy, to:'all', parts:[part]})!;
    assert.deepEqual(result.after.texts, [source, expected, ...before.texts.slice(2)]);
    assert.equal(result.automatic, false);
  });
}

test('match grade or full clip styling without copying trim, identity, framing, sound, backdrop or masks', () => {
  const [first, from, to] = before.clips;
  const grade = propose(before, {...shots, parts:['look']})!;
  assert.deepEqual(grade.after.clips[2], {...to, effects: {...to.effects, look: from.effects!.look}});
  const result = propose(before, {...shots, to:'all'})!;
  assert.deepEqual(result.after.clips, [{...first, effects:from.effects}, from, {...to, effects:from.effects, transition:from.transition}]);
  assert.notEqual(result.after.clips[2].effects, from.effects);
  assert.notEqual(result.after.clips[2].effects!.over, from.effects!.over);
  assert.equal(result.automatic, false);
  const plain = propose(before, {...shots, from:'intro', to:['body']})!.after.clips[1];
  assert.equal(plain.effects, undefined);
  assert.equal(plain.transition, undefined);
});

test('one copy can match over 250 captions after changing the source in the same plan', () => {
  const targets = Array.from({length: 300}, (_, i) => ({...source, id:'c'+i, text:'Caption '+i, color:'#123456'}));
  const result = propose({...before, texts:[source,...targets]}, {op:'text', id:'a', set:{font:'Inter'}}, {...copy, to:'all'})!;
  assert.equal(result.after.texts.filter(t => t.font === 'Inter' && !t.color).length, 301);
  assert.equal(result.changes.length, 2);
  assert.match(result.changes[1], /300/);
});

for (const invalid of [
  {...copy, from:'missing'}, {...copy, to:['b','missing']}, {...copy, to:['heading']}, {...copy, to:['b','b']},
  {...copy, to:[]}, {...copy, to:'b'}, {...copy, kind:'sound'}, {...copy, parts:[]}, {...copy, parts:['text']},
  {...copy, set:{text:'overwrite'}}, {...shots, parts:['blur']}, {...shots, parts:['zoom']}, {...shots, to:['a']},
  {...copy, to:['a'],parts:['volume']}, {...shots, to:['body'], parts:['invalid']},
]) {
  test('reject the entire invalid copy ' + JSON.stringify(invalid), () => {
    assert.throws(() => propose(before, invalid), InvalidSuggestion);
  });
}

test('a regular text edit can also reset typography and layout without resetting words or speech', () => {
  const result = propose(before, {op:'text', id:'b', set:{color:null, scale:null, y:null}})!;
  const {color, scale, y, ...expected} = line;
  assert.deepEqual(result.after.texts[1], expected);
  assert.equal(result.after.texts[1].follow, line.follow);
});

test('reject a reference request when the creator has not chosen a reference', () => {
  assert.throws(() => propose(before, {op:'matchReference'}), InvalidSuggestion);
});

test('style review lands on visible text and explains theme and typography changes', () => {
  const theme = reviewMoments(before, {...before, style:'pixel'});
  assert.ok(theme.some(moment => moment.frame > 0 && moment.label.includes('pixel')));
  const [copyMoment] = reviewMoments(before, propose(before, copy)!.after);
  assert.match(copyMoment.label, /Caveat/);
  assert.match(copyMoment.label, /default color/);
  assert.match(copyMoment.label, /layout/);
});

const fromReference = (edit: EditDoc, sample: EditDoc, parts?: string[]) => planEdit({
  before:edit, reference:styleReference(sample), operations:[{op:'matchReference',parts}],
  policy:'Hybrid', selection:{kind:'clip', id:'intro'}, media:[],
});

test('applying pacing keeps attached sounds, comments, fixed-duration titles and absolute captions in the cut', () => {
  const clips = ['one','two','three','four'].map(id => ({id, src:'raw/a.mov', in:1, out:5}));
  const ref = {...emptyEdit(), texts:[], clips:[{...clips[0], out:1.5}]};
  const target: EditDoc = {...emptyEdit(), clips, texts:[{id:'t', kind:'title', text:'Stay', clip:'three', start:.5}],
    comments:[{id:'c', text:'Here', clip:'one', start:2}],
    sounds:[{id:'s', src:'whoosh', clip:'two', start:1.5, dur:.3}]};
  const result = fromReference(target, ref, ['pacing'])!;
  assert.equal(result.automatic, false);
  assert.deepEqual(result.after.clips.map(clip => Math.round((clip.out-clip.in)*30)), [61,54,75,15]);
  assert.deepEqual(result.after.sounds, target.sounds);
  const free: EditDoc = {...target, texts:[{id:'late',kind:'caption',text:'Finish this',start:12,dur:2}]};
  const paced = fromReference(free, ref, ['pacing'])!.after;
  assert.equal(paced.clips.reduce((sum, clip) => sum + Math.round((clip.out-clip.in)*30), 0), 14*30);
});

test('the end of a drawing is relative to its caption on a later shot', () => {
  const clips = ['intro','body'].map(id => ({id, src:'raw/a.mov', in:1, out:5}));
  const ref = {...emptyEdit(), texts:[], clips:[{...clips[0], out:1.5}]};
  const caption: TextItem = {id:'late', kind:'caption', text:'Here', clip:'body', start:.5};
  caption.originalMotion = bindMotion(caption, {...yellowLoop, timing:{relativeTo:'caption', offset:.5, duration:1}},
    {first:0, count:1, fps:30});
  const result = fromReference({...emptyEdit(), clips, texts:[caption]}, ref, ['pacing'])!;
  assert.deepEqual(result.after.clips.map(clip => Math.round((clip.out-clip.in)*30)), [15,60]);
  assert.deepEqual(result.after.texts, [caption]);
});

test('a riser before a later cut and a title spanning the next shot keep their full duration', () => {
  const clips = ['one','two','three','four'].map(id => ({id, src:'raw/a.mov', in:0, out:id === 'three' ? 1 : 4}));
  const ref = {...emptyEdit(), texts:[], clips:[{...clips[0], out:.5}]};
  const edit: EditDoc = {...emptyEdit(), clips, texts:[{id:'heading', kind:'title', clip:'three', text:'Look here'}],
    sounds:[{id:'lead', src:'riser', clip:'three', start:-2}]};
  const result = fromReference(edit, ref, ['pacing'])!;
  assert.deepEqual(result.after.clips.map(clip => clip.out), [.5,1.5,1,1]);
  assert.deepEqual(result.after.texts, edit.texts);
  assert.deepEqual(result.after.sounds, edit.sounds);
});

test('mapping a short reference across more shots keeps the opening and plays each transition only once', () => {
  const clips = Array.from({length:5}, (_,i) => ({id:'t'+i, src:'raw/video.mp4', in:0, out:4}));
  const sample: EditDoc = {...emptyEdit(), texts:[], clips:[
    {...clips[0], effects:{look:{type:'cool'}}},
    {...clips[1], effects:{look:{type:'warm'}}, transition:{type:'dissolve', dur:.3}},
  ]};
  const result = fromReference({...emptyEdit(), clips, texts:[]}, sample)!;
  assert.deepEqual(result.after.clips.map(c => c.effects?.look?.type), ['cool','cool','warm','warm','warm']);
  assert.deepEqual(result.after.clips.filter(c => c.transition).map(c => c.id), ['t2']);
  assert.equal(fromReference(result.after,sample),null);
});

test('a long reference stays bounded in the prompt while all shot and caption settings remain available locally', () => {
  const clips = Array.from({length:100}, (_, i) => ({id:'s'+i, src:'raw/take.mov', in:i, out:i+1}));
  const texts = clips.map((clip,i):TextItem => ({kind:'caption',id:'line'+i, clip:clip.id, text:'Own line'}));
  const sample: EditDoc = {...emptyEdit(), clips:clips.map((shot,i) => ({...shot, effects:{look:{type:'warm',amount:i/100}}})),
    texts:texts.map((item,i) => ({...item, y:i/100, text:'Private words'})).reverse()};
  const summary = referenceSummary(styleReference(sample));
  assert.ok(summary.kind === 'cut');
  assert.equal(summary.shots.length,40);
  assert.equal(summary.texts.length,24);
  assert.equal(summary.texts[0].y,0);
  assert.equal(summary.texts.at(-1)?.y,.99);
  assert.doesNotMatch(JSON.stringify(summary),/Private|take\.mov/);
  const matched = fromReference({...emptyEdit(),clips,texts},sample)!.after;
  assert.deepEqual(matched.clips, sample.clips);
  assert.deepEqual(matched.texts,texts.map((item,i) => ({...item, y:i/100})));
});

test('appearance-only matching cannot retime shots, and invalid pacing requests are atomic', () => {
  const target = {...before,texts:[source]};
  const reference = {...emptyEdit(),clips:[{...before.clips[0],out:.4}],texts:[]};
  const styled = fromReference(target, reference)!;
  assert.deepEqual(styled.after.clips.map(c => c.out), target.clips.map(c => c.out));
  for (const parts of [[], ['blur'], ['pacing','pacing'], ['text','files']]) {
    assert.throws(() => fromReference(target,reference,parts),InvalidSuggestion);
  }
  assert.deepEqual(target.clips,before.clips);
});
