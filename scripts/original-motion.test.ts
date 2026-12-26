import assert from 'node:assert/strict';
import test from 'node:test';
import {drawingProgress, linePath, strokeAt} from '../remotion/textMotion.ts';
import {validate} from '../server/validate.ts';
import {MotionError, type MotionDesign} from '../shared/motionDesign.ts';
import {coralBurst, yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion, captionWords, resolveMotion} from '../shared/originalMotion.ts';
import {checkEdit, duplicateClip, duplicateText, motionPlan, normalizeEdit, orderEdit, patchText, requireMotionSupport, retimeText, splitClip, textWindow} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

const stroke: MotionDesign = {
  version: 1,
  timing: {relativeTo: 'caption', offset: 0, duration: 1},
  layers: [{
    path: [['M', 0, 1], ['L', 1, 1]],
    color: '#ffce08', width: 4,
    keys: [{at: 0, draw: 0}, {at: 1, draw: 1}],
  }],
};
const layer = stroke.layers[0];
const caption: TextItem = {
  id: 'phrase', kind: 'caption', text: 'go *one by* one now', clip: 'a',
  follow: {type: 'highlight', at: [0, 0.25, 0.5, 0.75, 1]},
};
const cut = (item: TextItem): EditDoc => ({
  ...emptyEdit(), clips: [{id: 'a', src: 'raw/synthetic.mp4', in: 0, out: 3}], texts: [item],
});
const binding = {anchor: {first: 1, count: 3, fingerprint: 12345}, design: stroke};
const withMotion = (value: unknown): EditDoc => cut({...caption, originalMotion: value} as TextItem);

test('a versioned drawing survives ordering and reopening alongside unknown edit fields', () => {
  const doc = {...withMotion(binding), future: {enabled: true}};
  validate(doc);
  const reopened = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(doc))));
  assert.deepEqual(reopened, {edit: doc, warnings: []});
});

for (const [name, value, problem] of [
  ['unknown version', {design: {...stroke, version: 2}}, /version/],
  ['raw script', {script: 'alert(1)'}, /unsupported/],
  ['asset list', {design: {...stroke, assets: ['file:///tmp/logo.png']}}, /unsupported/],
  ['corrupt anchor', {anchor: {...binding.anchor, first: -1}}, /first/],
  ['oversized selection', {anchor: {...binding.anchor, count: 100}}, /count/],
  ['path in anchor', {anchor: {...binding.anchor, fingerprint: '../secret'}}, /fingerprint/],
  ['invalid continuation', {split: {clip: 1, caption: Infinity}}, /caption/],
  ['unbounded duration', {design: {...stroke, timing: {...stroke.timing, duration: 600}}}, /duration/],
  ['unknown clock', {design: {...stroke, timing: {...stroke.timing, relativeTo: 'wall'}}}, /relativeTo/],
  ['excess layers', {design: {...stroke, layers: Array(50).fill(layer)}}, /layers/],
] as const) {
  test(`reject ${name} before saving or exporting`, () => {
    assert.throws(() => validate(withMotion({...binding, ...value})), problem);
  });
}
for (const [name, change, problem] of [
  ['script field', {onload: 'alert(1)'}, /unsupported/],
  ['URL paint', {color: 'url(https://example.invalid/paint)'}, /color/],
  ['raw SVG', {path: '<path d="M0 0"/>'}, /path/],
  ['unknown op', {path: [['M', 0, 0], ['image', 1, 1]]}, /path/],
  ['wrong arity', {path: [['M', 0, 0], ['C', 1, 1]]}, /path/],
  ['path budget', {path: [...layer.path, ...Array(100).fill(['L', 0, 1])]}, /path/],
  ['huge coordinate', {path: [['M', 0, 0], ['Q', 1, 1, 1e9, 0]]}, /coordinate/],
  ['nonfinite width', {width: NaN}, /width/],
  ['unknown easing', {keys: [{at: 0, draw: 0, ease: 'eval'}, {at: 1, draw: 1}]}, /ease/],
  ['repeated key time', {keys: [...layer.keys, layer.keys[1]]}, /keys/],
  ['keyframe budget', {keys: Array(300).fill(layer.keys[0])}, /keys/],
  ['extra keyframe property', {keys: [layer.keys[0], {...layer.keys[1], href: '~/x'}]}, /unsupported/],
] as const) {
  test(`reject ${name} in a layer`, () => {
    const design = {...stroke, layers: [{...layer, ...change}]};
    assert.throws(() => validate(withMotion({...binding, design})), problem);
  });
}
test('unsupported caption motion targets fail explicitly', () => {
  const doc = withMotion(binding);
  doc.texts[0].kind = 'bubble';
  assert.throws(() => validate(doc), /caption/);
});

const spoken: MotionDesign = {...stroke, timing: {relativeTo: 'words', offset: 0, tail: 0.5}};
const select = {first: 1, count: 3, fps: 30};
const marked = (item: TextItem = caption, design: MotionDesign = spoken): TextItem =>
  ({...item, originalMotion: bindMotion(item, design, select)});

test('a style and each bound copy are independent, and only the caption owns the link', () => {
  const design = structuredClone(spoken);
  const before = marked(caption, design);
  const copy = marked({...caption, text: 'try this instead of that'}, before.originalMotion!.design);
  assert.deepEqual(copy.originalMotion!.design, spoken);
  assert.doesNotMatch(JSON.stringify(copy.originalMotion), /one|by|try|instead|\.mp4/);
  assert.notDeepEqual(before.originalMotion!.anchor, copy.originalMotion!.anchor);
  design.layers[0].width = 6;
  copy.originalMotion!.design.layers[0].width = 2;
  assert.equal(before.originalMotion!.design.layers[0].width, 4);
  assert.throws(() => bindMotion(before, {...design, version: 2}, select), MotionError);
  assert.deepEqual(before.originalMotion!.design, spoken);
});

test('the anchor follows styling and reflow, keeping real UTF-16 offsets for browser ranges', () => {
  const item = marked();
  const moved = {...item, x: 0.8, y: 0.7, w: 0.25, text: 'go  one\n*by one*   now'};
  assert.deepEqual(captionWords('👋 *one*\nby   one').map(({word, start, end}) => [word, start, end]), [
    ['👋', 0, 2], ['one', 3, 6], ['by', 7, 9], ['one', 12, 15],
  ]);
  const result = resolveMotion(moved, 30)!;
  assert.deepEqual(result.words.map(word => word.word), ['one', 'by', 'one']);
  assert.deepEqual([result.from, result.len], [8, 30]);
  assert.deepEqual(checkEdit(cut(moved)), []);
});

for (const [name, text] of [['delete a word', 'go one one now'], ['replace at the same index', 'go one for one now'], ['delete one repeated phrase', 'go one by one']]) {
  test(`${name} and prompt for repair without losing the drawing or guessing`, () => {
    const item = marked(name.includes('repeated') ? {...caption, text: 'go one by one one by one', follow: undefined} : caption, stroke);
    const changed = patchText(cut(item), item.id, {text});
    validate(changed);
    const {edit} = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(changed))));
    assert.deepEqual(edit.texts[0].originalMotion, item.originalMotion);
    assert.match(checkEdit(edit)[0]?.msg, /select.*words/i);
    assert.throws(() => resolveMotion(edit.texts[0], 30), MotionError);
    const repaired = bindMotion(edit.texts[0], item.originalMotion!.design, {...select, count: 2});
    assert.deepEqual(checkEdit(patchText(edit, item.id, {originalMotion: repaired})), []);
    assert.deepEqual(checkEdit(cut(item)), []);
  });
}

for (const at of [undefined, [0, 1], [0, 0.5, 0.25, 1, 2], [0, 0.5, 1, 12, 13]]) {
  test(`no invented word clock for ${JSON.stringify(at)}`, () => {
    const item: TextItem = {...caption, follow: at && {type: 'build', at}};
    assert.throws(() => marked(item), /word|timing|seconds/i);
    assert.ok(marked(item, stroke).originalMotion);
  });
}

test('word timing follows speech edits and moves with its caption on the lane', () => {
  const item = marked();
  const retimed = retimeText(cut(item), item.id, 10, 55);
  const changed = patchText(retimed, item.id, {follow: {type: 'highlight', at: [0, 0.4, 0.5, 0.6, 1]}});
  const t = changed.texts[0];
  const span = resolveMotion(t, 30)!;
  assert.deepEqual([textWindow(changed, t)!.from + span.from, span.len], [22, 21]);
});

test('a clip clock accounts for late captions and keeps the same absolute window across a split', () => {
  const design: MotionDesign = {...stroke, timing: {relativeTo: 'clip', offset: 1, duration: 1}};
  const item = marked({...caption, start: 0.5}, design);
  assert.throws(() => marked({...caption, clip: undefined}, design), /clip/);
  assert.equal(resolveMotion(item, 30)!.from, 15);
  const split = splitClip(cut(item), 'a', 10, 'b', () => 'copy');
  assert.equal(split.texts.length, 1);
  assert.equal(textWindow(split, split.texts[0])!.from + resolveMotion(split.texts[0], 30)!.from, 30);
});

for (const design of [stroke, spoken, {...stroke, timing: {relativeTo: 'clip', offset: 0.75, duration: 1}} as MotionDesign]) {
  test(`a ${design.timing.relativeTo} stroke never replays or jumps across repeated splits`, () => {
    const item = marked({...caption, start: 0.2}, design);
    const before = cut(item);
    const first = splitClip(before, 'a', 18, 'b', () => 'second');
    const split = splitClip(first, 'b', 12, 'c', () => 'third');
    const {edit} = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(split))));
    assert.equal(edit.texts.length, 3);
    const start = 6 + resolveMotion(item, 30)!.from;
    for (const text of edit.texts) {
      assert.equal(textWindow(edit, text)!.from + resolveMotion(text, 30)!.from, start);
      assert.deepEqual(text.originalMotion!.design, design);
    }
    assert.equal(before.texts[0].originalMotion!.split, undefined);
  });
}

test('a broken link can be saved for repair but blocks export before drawing', () => {
  const item = marked();
  const changed = patchText(cut(item), item.id, {text: 'gone'});
  validate(changed);
  assert.throws(() => requireMotionSupport(changed), /select.*words/i);
  assert.throws(() => requireMotionSupport(cut({...item, clip: 'missing'})), /clip/);
  assert.throws(() => requireMotionSupport(cut({...item, follow: undefined})), /timing/);
  assert.doesNotThrow(() => requireMotionSupport(cut(item)));
  assert.doesNotThrow(() => requireMotionSupport(patchText(changed, item.id, {hidden: true})));
});

test('opening an unsupported version preserves the exact data and reports it without previewing it', () => {
  const doc = withMotion({...binding, design: {...stroke, version: 99}});
  const {edit} = normalizeEdit(structuredClone(doc));
  assert.deepEqual(edit, doc);
  assert.match(checkEdit(edit)[0].msg, /version/);
  assert.equal(motionPlan(edit).drawings.size, 0);
  assert.throws(() => requireMotionSupport(edit), /version/);
});

test('the per-frame drawing budget allows sequential captions but rejects a stack of them', () => {
  const item = marked(caption, stroke);
  const doc = cut(item);
  doc.clips[0].out = 40;
  doc.texts = Array.from({length: 30}, (_, i) => ({...item, id: String(i)}));
  assert.throws(() => requireMotionSupport(doc), /overlap/);
  assert.match(checkEdit(doc)[0]?.msg, /overlap/);
  assert.throws(() => validate(doc), /overlap/);
  doc.texts.forEach((t, index) => t.start = index);
  assert.equal(motionPlan(doc).drawings.size, doc.texts.length);
  assert.doesNotThrow(() => requireMotionSupport(doc));
});

test('an overlong word animation is rejected on save as well as at binding', () => {
  const item = marked();
  const doc = cut({...item, follow: {type: 'highlight', at: [0, 0.25, 1, 10, 11]}});
  assert.throws(() => validate(doc), /seconds/);
  assert.throws(() => requireMotionSupport(doc), /seconds/);
});

test('a keyed stroke samples both endpoints, easing, translation and opacity without frame history', () => {
  const move = {...layer, keys: [
    {at: 0, draw: 0, opacity: 0, x: 1, ease: 'in' as const},
    {at: 0.5, draw: 1, y: 0.5},
    {at: 1, draw: 0.5, opacity: 0},
  ]};
  assert.deepEqual(strokeAt(move, 1), {draw: 0.5, opacity: 0, x: 0, y: 0});
  assert.deepEqual(strokeAt(move, 0.25), {draw: 0.25, opacity: 0.25, x: 0.75, y: 0.125});
  assert.deepEqual(strokeAt(move, 0.5), {draw: 1, opacity: 1, x: 0, y: 0.5});
  assert.deepEqual(strokeAt(move, 0), {draw: 0, opacity: 0, x: 1, y: 0});
});

test('one set of numeric commands maps to each measured line, preserving control points', () => {
  const path: typeof layer.path = [['M', 0, 0], ['Q', 0.5, -0.25, 1, 1], ['C', 0.1, 0.5, 1, 1, 0, 0], ['L', 1.5, 1]];
  const box = {x: 50, y: 200, width: 100, height: 40};
  assert.equal(linePath(path, box), 'M 50 200 Q 100 190 150 240 C 60 220 150 240 50 200 L 200 240');
  assert.equal(linePath(layer.path, {...box, x: 0, width: 25}), 'M 0 240 L 25 240');
});

test('both authored examples travel through the same binding, validation, and sampling code', () => {
  for (const design of [yellowLoop, coralBurst]) {
    assert.ok(design);
    const doc = cut(marked(caption, design));
    validate(doc);
    requireMotionSupport(doc);
    assert.equal(JSON.stringify(orderEdit(doc)).includes('preset'), false);
    const resolved = resolveMotion(doc.texts[0], 30)!;
    const progress = (frame: number) => drawingProgress(resolved, frame);
    assert.equal(progress(resolved.from - 1), null);
    assert.equal(progress(resolved.from), 0);
    assert.equal(progress(resolved.from + resolved.len - 1), 1);
    assert.equal(progress(resolved.from + resolved.len), null);
    assert.ok(design.layers.some(l => strokeAt(l, 0.5).draw > 0.5));
  }
  assert.notDeepEqual(yellowLoop.layers[0].path, coralBurst.layers[0].path);
});

test('an edit that moves all ink outside the caption is repairable but cannot silently export', () => {
  const item = marked();
  const doc = cut({...item, dur: 0.2});
  validate(doc);
  assert.throws(() => requireMotionSupport(doc), /outside/);
  assert.match(checkEdit(doc)[0]?.msg, /outside/);
  assert.throws(() => requireMotionSupport(cut({...item, start: 4, dur: 2})), /outside/);
});

for (const offset of [3, 60]) {
  test(`a cut at ${offset} leaving the ink entirely on one side is still exportable`, () => {
    const first = splitClip(cut(marked()), 'a', offset, 'b', () => 'copy');
    const reopened = normalizeEdit(structuredClone(orderEdit(first))).edit;
    assert.equal(motionPlan(reopened).drawings.size, 1);
    assert.doesNotThrow(() => requireMotionSupport(reopened));
    assert.deepEqual(checkEdit(reopened), []);
  });
}

test('nested array metadata cannot carry extra operations through binding', () => {
  const design = structuredClone(stroke);
  Object.assign(design.layers[0].path, {script: 'alert(1)'});
  assert.throws(() => marked(caption, design), /unsupported/);
});

test('split and duplicate produce independent editable copies of a pinned design', () => {
  const doc = cut(marked());
  for (const next of [
    splitClip(doc, 'a', 15, 'b', () => 'copy'),
    duplicateClip(doc, 'a', 'b', () => 'copy'),
    duplicateText(doc, 'phrase', 'copy'),
  ]) {
    next.texts[1].originalMotion!.design.layers[0].width = 2;
    assert.equal(next.texts[0].originalMotion!.design.layers[0].width, 4);
    assert.equal(doc.texts[0].originalMotion!.design.layers[0].width, 4);
  }
});

test('word timing requires a supported follow mode even before normalization', () => {
  const item = {...caption, follow: {...caption.follow!, type: 'unknown'}} as unknown as TextItem;
  assert.throws(() => marked(item), /word times/);
});

test('splitting an unsupported saved version preserves opaque data for recovery', () => {
  const value = {...binding, design: {...stroke, version: 2}, split: {futureClock: 17}};
  const doc = withMotion(value);
  const split = splitClip(doc, 'a', 12, 'b', () => 'copy');
  for (const item of split.texts) assert.deepEqual(item.originalMotion, value);
  assert.throws(() => requireMotionSupport(split), MotionError);
});
