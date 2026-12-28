import assert from 'node:assert/strict';
import {test} from 'node:test';
import {boxOn, shownSeconds} from '../shared/blur.ts';
import {protectedSource, sourcePrivacyProblem, sourcePrivacyRepair, sourceRulesForEdit, sourceRulesForMedia, type SourceRule} from '../shared/sourcePrivacy.ts';
import {clipFrames, type Box, type Clip, type EditDoc} from '../shared/types.ts';

const area: Box = {x: 0.2, y: 0.3, w: 0.25, h: 0.4};
const marked = {...area, from: 2, to: 3};
const shot: Clip = {id: 'same-id', src: 'raw/Café.mov', in: 1, out: 4};
const cut = (...clips: Clip[]): EditDoc => ({version: 2, fps: 30, width: 1080, height: 1920, clips, texts: []});
const mask = (...blur: Box[]): Clip => ({...shot, blur});
const protectedCut = cut(mask(marked));
const rules = sourceRulesForEdit(protectedCut);
const conflict = (edit: EditDoc, frame?: number): string | null => sourcePrivacyProblem(edit, rules, frame);

test('an appended graphic has no footage to mask, but invalid frames and unmasked shots still fail', () => {
  const edit: EditDoc = {...cut(shot), scenes:[{version:1,id:'end',name:'End',from:90,frames:30,
    layers:[{type:'logo',id:'mark',size:100}]}]};
  for (const frame of [90,119]) assert.equal(conflict(edit,frame),null);
  for (const frame of [-1,30,90.5,120,NaN]) assert.ok(conflict(edit,frame));
  assert.ok(conflict(edit));
  assert.ok(sourcePrivacyProblem(edit,[{...rules[0],width:0}],95));
});

test('only complete coverage counts, including unsaved masks in a repeated shot', () => {
  assert.equal(conflict(protectedCut), null);
  assert.equal(conflict(cut(mask({...area, x: -0.1, w: 0.8}))), null);
  assert.equal(conflict(cut(mask({...marked, to: 2.5}, {...marked, from: 2.5}))), null);
  assert.match(sourcePrivacyProblem(cut(mask(marked), {...shot, id: 'later'}), [])!, /Shot 2/);
  for (const partial of [
    {...marked, h: marked.h - 0.00001}, {...marked, y: marked.y + 0.01}, {...marked, x: 0.6},
    {...marked, from: 2.04}, {...marked, to: 2.96},
  ]) assert.ok(conflict(cut(mask(partial))), JSON.stringify(partial));
  assert.match(conflict(cut(shot))!, /2.*3.*(mask|blur|remove)/i);
});

test('projection carries no sibling words, notes, IDs, or prior sources from a swapped box', () => {
  const secret = 'not-for-the-client';
  const edit = {...cut({...mask({...marked, was: {[secret]: {from: 1}}}), note: secret, id: secret}), notes: secret};
  const text = JSON.stringify(sourceRulesForEdit(edit));
  assert.ok(!text.includes(secret));
  assert.deepEqual(JSON.parse(text), rules);
  assert.deepEqual(sourceRulesForEdit(cut(mask(marked, marked))), rules);
});

test('match exact folded names, ambiguous stems, and derivatives without catching name prefixes', () => {
  const hidden = protectedSource(rules);
  for (const src of ['raw/cafe\u0301.MOV', 'RAW/CAFÉ.mp4', 'mezz/café.mp4', 'proxies/Café.mp4', 'thumbs/CAFÉ.jpg']) {
    assert.ok(hidden(src), src);
    if (!src.startsWith('thumbs')) assert.ok(conflict(cut({...shot, src})), src);
  }
  for (const src of ['raw/cafe.mp4', 'raw/Café-1.mov', 'raw/Café.more.webm', 'raw/XCafé.mov']) {
    assert.equal(hidden(src), false, src);
    assert.equal(conflict(cut({...shot, src})), null);
  }
  assert.ok(protectedSource(sourceRulesForEdit(cut({...mask(area), src: 'raw/straße.mp4'})))('raw/STRASSE.MOV'));
});

test('active shots use their source frames after trims, slips, speed changes and frame-rate changes', () => {
  for (const fps of [24, 29.97, 30, 60]) {
    for (const speed of [0.25, 0.73, 1, 1.5, 4, 8]) {
      const clip = {...shot, in: 1.013, out: 3.34, speed};
      const edit = {...cut(clip), fps};
      assert.ok(conflict(edit));
      assert.equal(conflict({...edit, clips: [{...clip, blur: [marked]}]}), null);
      for (let frame = 0; frame < clipFrames(clip, fps); frame++) {
        assert.equal(!!conflict(edit, frame), boxOn(clip, fps, marked, frame), JSON.stringify({fps, speed, frame}));
      }
    }
  }
  for (const clip of [{...shot, out: 2}, {...shot, in: 3}, {...shot, in: 5, out: 6}]) {
    assert.equal(conflict(cut(clip)), null);
  }
});

test('untimed masks reach the last rounded source frame. A timed mask remains after trimming past it', () => {
  const clip = {...mask(area), in: 1.019, out: 3.004, speed: 0.75};
  const [from, to] = shownSeconds(clip, 30);
  const open = sourceRulesForEdit(cut(clip));
  assert.deepEqual(open[0].box, {...area, from, to});
  assert.ok(sourcePrivacyProblem(cut({...shot, in: to - 1 / 30}), open));
  assert.equal(sourcePrivacyProblem(cut({...shot, in: to}), open), null);
  const trimmed = sourceRulesForEdit(cut({...mask(marked), in: 3.5}));
  assert.ok(sourcePrivacyProblem(cut(shot), trimmed));
  const tiny = sourceRulesForEdit(cut(mask({...area, from: 2.001, to: 2.002})));
  assert.equal(tiny[0].box.from, 2);
  assert.equal(tiny[0].box.to, 61 / 30);
  assert.equal(sourcePrivacyProblem(cut({...shot, in: 59 / 30, speed: 2}), tiny), null);
});

test('the outgoing frame stays protected for the entire transition', () => {
  const first = {...shot, out: 2.5};
  const next: Clip = {...shot, src: 'raw/other.mp4', transition: {type: 'push-left', dur: 0.4}};
  const edit = cut(first, next);
  const start = clipFrames(first, 30);
  for (let i = 0; i < 12; i++) assert.ok(conflict(edit, start + i));
  assert.equal(conflict(edit, start + 12), null);
  assert.equal(conflict(cut(first, {...next, transition: undefined}), start), null);
});

test('explicit repair copies only missing masks and preserves the input and independent clips', () => {
  const other = {...shot, src: 'raw/other.mp4'};
  const first = {...shot, blur: [{...area, w: 0.1}], speed: 1.5};
  const edit = cut(first, other);
  const before = structuredClone(edit);
  const fixed = sourcePrivacyRepair(edit, rules);
  assert.ok(fixed);
  assert.equal(fixed.fullFrame, false);
  assert.deepEqual(fixed.edit.clips[0].blur, [...first.blur, marked]);
  assert.equal(fixed.edit.clips[1], other);
  assert.equal(conflict(fixed.edit), null);
  assert.equal(sourcePrivacyRepair(fixed.edit, rules), null);
  assert.deepEqual(edit, before);
});

test('different framing and uncertain source identity require a timed full-frame option', () => {
  const zoom = {scale: 1.5, x: 0.4, y: 0.4};
  for (const edit of [
    cut({...mask(marked), zoom}),
    {...protectedCut, width: 1920, height: 1080},
    cut({...mask(marked), src: 'raw/Café.mp4'}),
  ]) {
    assert.ok(conflict(edit));
    const fixed = sourcePrivacyRepair(edit, rules);
    assert.ok(fixed?.fullFrame);
    assert.deepEqual(fixed.edit.clips[0].blur?.at(-1), {x: 0, y: 0, w: 1, h: 1, from: 2, to: 3});
    assert.equal(conflict(fixed.edit), null);
    assert.equal(conflict(fixed.edit, 0), null);
  }
  const own = sourceRulesForEdit(cut({...mask(marked), zoom}));
  assert.equal(sourcePrivacyProblem(cut({...mask(marked), zoom: {...zoom}}), own), null);
  assert.ok(sourcePrivacyProblem(cut({...mask(marked), zoom: {...zoom, y: 0.400001}}), own));
});

test('fail closed for malformed projections, timing, path escapes and unusable masks', () => {
  for (const bad of [
    null, [null], [{}], Array(1), [{...rules[0], aliases: Array(1)}],
    [{...rules[0], box: {...marked, x: NaN}}], [{...rules[0], box: {...marked, from: 3}}],
    [{...rules[0], zoom: {}}], [{...rules[0], width: -1}], [{...rules[0], aliases: ['../outside.mp4']}],
  ] as unknown as SourceRule[][]) {
    assert.ok(sourcePrivacyProblem(cut(shot), bad));
    assert.equal(sourcePrivacyRepair(cut(shot), bad), null);
    assert.ok(protectedSource(bad)('raw/other.mp4'));
  }
  for (const src of ['../raw/Café.mov', '/raw/Café.mov', 'raw/../raw/Café.mov', 'raw//Café.mov', 'raw/a\\b.mov', 'raw/.a.mov', 'raw/a\0.mov']) {
    assert.ok(protectedSource(rules)(src));
    assert.ok(conflict(cut({...shot, src})));
    assert.throws(() => sourceRulesForEdit(cut({...mask(marked), src})));
  }
  for (const clip of [
    {...shot, speed: NaN}, {...shot, out: Infinity}, {...shot, zoom: {scale: 2, x: -1, y: 0}},
    mask({...marked, to: 0}), mask({...marked, w: 0}), mask({...marked, x: NaN}), mask(null as unknown as Box),
  ]) assert.ok(conflict(cut(clip)));
});

test('an empty desktop timeline has no visible recording to block', () => {
  assert.equal(conflict(cut(), 0), null);
});

test('reject foreign fields and unsupported source paths before a repair can copy them', () => {
  for (const src of ['raw/secret.jpg', 'thumbs/photo.mov', 'proxies/by-source/' + 'a'.repeat(40) + '.jpg']) {
    assert.ok(protectedSource(rules)(src));
    assert.throws(() => sourceRulesForEdit(cut({...mask(marked), src})));
  }
  const untrusted = [{...rules[0], box: {...marked, was: {'raw/secret.mp4': {from: 1}}}}];
  assert.equal(sourcePrivacyRepair(cut(shot), untrusted), null);
  assert.ok(sourcePrivacyProblem(cut({...shot, src: 'raw/other.mov'}), untrusted));
});

test('selected media receive just their protection, without filenames from sibling cuts', () => {
  const relinked = 'raw/selected.mp4';
  const all = [
    {...rules[0], aliases: [relinked, 'raw/private.mp4']},
    ...sourceRulesForEdit(cut({...mask(area), src: 'raw/other.mov'})),
  ];
  const filtered = sourceRulesForMedia(all, [relinked]);
  assert.equal(filtered.length, 1);
  assert.doesNotMatch(JSON.stringify(filtered), /Café|private|other/);
  const edit = cut({...mask(marked), src: relinked});
  assert.ok(sourcePrivacyProblem(edit, filtered));
  assert.ok(sourcePrivacyRepair(edit, filtered)?.fullFrame);
  assert.deepEqual(sourceRulesForMedia(all, new Set([shot.src])), rules);
  assert.deepEqual(sourceRulesForMedia(all, ['raw/other-1.mov']), []);
});

test('one uncovered frame near the end of a 42-minute source blocks a slowed cut', () => {
  const end = 42 * 60;
  const first = end - 1;
  const clip: Clip = {...shot, in: 0, out: end, speed: 0.25};
  const mask = {...area, from: first, to: end};
  const rule = sourceRulesForEdit(cut({...clip, blur: [mask]}));
  const edit = cut({...clip, blur: [{...mask, to: first + 14 / 30}, {...mask, from: first + 15 / 30}]});
  const gap = 4 * (first * 30 + 14);
  assert.ok(sourcePrivacyProblem(edit, rule));
  assert.ok(sourcePrivacyProblem(edit, rule, gap));
  assert.equal(sourcePrivacyProblem(edit, rule, gap - 1), null);
  assert.equal(sourcePrivacyProblem(edit, rule, gap + 1), null);
  const repair = sourcePrivacyRepair(edit, rule);
  assert.ok(repair);
  assert.equal(sourcePrivacyProblem(repair.edit, rule), null);
});
