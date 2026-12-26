import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {withAutoCaptions} from '../shared/captions.ts';
import {pinDesktopStyle, STARTER_STYLES, styleAutoCaptions, styleNewItems} from '../shared/desktopStyle.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {addText, duplicateClip, duplicateText, normalizeEdit, orderEdit, splitClip} from '../shared/texts.ts';
import {emptyEdit, type Clip, type EditDoc, type MediaInfo, type TextItem} from '../shared/types.ts';
import {insertBatch} from '../src/batchEdit.ts';
import {insertSource, replaceSource} from '../src/mediaEdit.ts';
import {appendCaptions} from '../src/subtitles.ts';

const media: MediaInfo = {
  src: 'raw/fixture.mp4', width: 1080, height: 1920, duration: 10, rotation: 0, hdr: false, thumb: null, proxy: null,
};
const look = {font: 'Inter', y: .67, scale: .84, color: '#aaaaaa', highlight: '#ffccee', enter: 'rise'} as const;
const blank: EditDoc = {...emptyEdit(), texts: []};
const pinned = pinDesktopStyle(blank, {...STARTER_STYLES[2], ...look, grade: 'film', design: yellowLoop});
const shot: Clip = {id: 'shot', src: media.src, in: 0, out: 4};
const caption: TextItem = {id: 'caption', kind: 'caption', text: 'A phrase', clip: shot.id};
const existing: EditDoc = {...pinned, clips: [shot], texts: [{...caption, color: '#123456'}]};
const grade = {look: {type: 'film'}} as const;
const addShot = {op: 'addClip', ...shot};
const addCaption = {op: 'addText', id: caption.id, set: {kind: caption.kind, text: caption.text, clip: caption.clip}};
const split = {op: 'split', id: shot.id, frame: 60, newId: 'second'};

function review(before: EditDoc, ...operations: unknown[]): EditDoc {
  const snapshot = structuredClone(before);
  const proposal = planEdit({before, operations, selection: null, policy: 'Review', media: [media]});
  assert.ok(proposal);
  assert.equal(proposal.automatic, false);
  assert.deepEqual(before, snapshot);
  return proposal.after;
}

test('the reviewed first cut already has its pinned grade and caption settings, with no bound drawing', () => {
  const after = review(pinned, addShot, addCaption);
  assert.deepEqual(after, {...pinned, clips: [{...shot, effects: grade}], texts: [{...caption, ...look}]});
  assert.deepEqual(normalizeEdit(JSON.parse(JSON.stringify(orderEdit(after)))), {warnings: [], edit: after});
});

test('explicit caption values win at creation and later operations can replace the entire grade', () => {
  const overrides = {enter: 'none', y: 0, color: '#00aa00', font: 'Caveat'};
  const effects = {look: {type: 'cool', amount: .3}, move: {type: 'shake'}};
  const after = review(pinned, addShot, {...addCaption, set: {...addCaption.set, ...overrides}},
    {op: 'clip', id: shot.id, set: {effects}});
  assert.deepEqual(after.texts, [{...caption, ...look, ...overrides}]);
  assert.deepEqual(after.clips, [{...shot, effects}]);
});

test('clearing animation and grade before a split leaves both halves cleared', () => {
  const after = review(pinned, addShot, addCaption, {op: 'text', id: caption.id, set: {enter: null}},
    {op: 'clip', id: shot.id, set: {effects: null}}, split);
  const {enter, ...still} = look;
  assert.deepEqual(after, splitClip({...pinned, clips: [shot], texts: [{...caption, ...still}]},
    shot.id, split.frame, split.newId, () => 'second.caption'));
});

test('a split inherits defaults before changing only the second half', () => {
  const after = review(pinned, addShot, {...addCaption, set: {...addCaption.set, enter: null}}, split,
    {op: 'clip', id: 'second', set: {effects: {move: {type: 'shake'}}}},
    {op: 'text', id: 'second.caption', set: {scale: 1.2}});
  const {enter, ...still} = look;
  assert.deepEqual(after.clips.map(c => c.effects), [grade, {move: {type: 'shake'}}]);
  assert.deepEqual(after.texts, [
    {...caption, ...still}, {...caption, ...still, id: 'second.caption', clip: 'second', scale: 1.2},
  ]);
});

test('splitting an old ungraded shot and editing an existing caption never fills cleared settings', () => {
  const after = review(existing, {op: 'text', id: caption.id, set: {text: 'Updated'}}, split);
  const edited = {...existing, texts: [{...existing.texts[0], text: 'Updated'}]};
  assert.deepEqual(after, splitClip(edited, shot.id, split.frame, split.newId, () => 'second.caption'));
});

test('manual source and batch insertions grade just the new shots', () => {
  const first = insertSource({edit: existing, media, range: {start: 4, end: 6}});
  assert.deepEqual(first.edit.clips, [shot, {...shot, id: first.id, in: 4, out: 6, effects: grade}]);
  const batch = insertBatch({edit: existing, library: [media], request: {sources: [media, media], seconds: 2}});
  assert.deepEqual(batch.edit.clips.map(c => c.effects), [undefined, grade, grade]);
  assert.deepEqual(batch.edit.texts, existing.texts);
});

for (const effects of [undefined, {look: {type: 'warm' as const, amount: .2}}]) {
  test('replacement and copies preserve a manual grade of ' + (effects?.look.type ?? 'none'), () => {
    const original = effects ? {...shot, effects} : shot;
    const edit = {...existing, clips: [original]};
    const other = {...media, src: 'raw/other.mp4'};
    assert.deepEqual(replaceSource(edit, shot.id, other), {...edit, clips: [{...original, src: other.src}]});
    const copied = duplicateClip(edit, shot.id, 'copy', () => 'copy.caption');
    assert.deepEqual(copied.clips, [original, {...original, id: 'copy'}]);
    assert.deepEqual(copied.texts[1], {...edit.texts[0], id: 'copy.caption', clip: 'copy'});
    assert.deepEqual(duplicateText(edit, caption.id, 'copy').texts[1], {...edit.texts[0], id: 'copy'});
  });
}

const heard = {[media.src]: [{from: 0, to: .4, text: 'Hello'}]};
for (const [origin, create] of [
  ['playhead', (edit: EditDoc) => addText(edit, 'caption', 'new', {at: 15})],
  ['inspector', (edit: EditDoc) => addText(edit, 'caption', 'new', {clip: shot.id})],
  ['subtitle file', (edit: EditDoc) => appendCaptions(edit, [{from: 0, to: 30, text: 'Hello'}])],
  ['speech', (edit: EditDoc) => withAutoCaptions(edit, heard, 'highlight', () => 'new')],
] as const) {
  test(origin + ' defaults only the new caption and leaves browser edits alone', () => {
    const raw = create(existing);
    const created = raw.texts.find(t => t.id !== caption.id)!;
    const apply = origin === 'speech' ? styleAutoCaptions : styleNewItems;
    const styled = apply(existing, raw);
    assert.deepEqual(styled.texts.find(t => t.id === created.id), {...look, ...created});
    assert.equal(styled.texts.find(t => t.id === caption.id), existing.texts[0]);
    assert.equal(styled.clips[0], shot);
    const browser = {...blank, clips: [shot]};
    const plain = create(browser);
    assert.equal(apply(browser, plain), plain);
  });
}

test('one-word scale, non-caption text and edits without a preset retain their own appearance', () => {
  const single = styleAutoCaptions(existing, withAutoCaptions(existing, heard, 'single', () => 'new'));
  assert.equal(single.texts[0].scale, 1.5);
  const lines = styleAutoCaptions(single, withAutoCaptions(single, heard, 'lines', () => 'line'));
  assert.equal(lines.texts[0].scale, look.scale);
  const title = {kind: 'title', text: 'Heading'};
  assert.deepEqual(review(pinned, addShot, {op: 'addText', id: 'title', set: title}).texts, [{id: 'title', ...title}]);
  const plain = {...blank, style: pinned.style};
  assert.deepEqual(review(plain, addShot, addCaption), {...plain, clips: [shot], texts: [caption]});
  const inserted = insertSource({edit: plain, media});
  assert.deepEqual(inserted.edit.clips, [{...shot, id: inserted.id, out: 2.5}]);
});

test('regenerated speech captions keep manual settings, including cleared overrides', () => {
  const manual: TextItem = {...caption, id: 'manual', auto: true, scale: 1.15, enter: 'none', y: .41};
  const before = {...existing, texts: [manual, ...existing.texts]};
  const generated = withAutoCaptions(before, heard, 'build', () => 'replacement');
  const after = styleAutoCaptions(before, generated);
  assert.deepEqual(after.texts, [{...generated.texts[0], scale: 1.15, enter: 'none', y: .41}, ...existing.texts]);
});
