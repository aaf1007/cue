import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {validate} from '../server/validate.ts';
import {CARDS, EDGE_NAMES, isPictureSrc, linesOf, pictureName, picturesOf, readCard, readEdge, readPrice, readStars, readTick} from '../shared/cards.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {motionFrames, motionOf} from '../shared/motion.ts';
import {deleteClip, duplicateClip, normalizeEdit, orderEdit, partsOf, splitClip, textName} from '../shared/texts.ts';
import {CARD_NAMES, PICTURE_EDGES, emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {findMatches, replaceMatches} from '../src/findText.ts';
import {plainName} from '../src/util.ts';
import {compareVersions} from '../src/versionCompare.ts';

const cut = (...texts: TextItem[]): EditDoc => ({...emptyEdit(), clips: [{id: 'a', src: 'raw/a.mp4', in: 0, out: 2}, {id: 'b', src: 'raw/b.mp4', in: 0, out: 2}], texts});
const card = (extra: Partial<TextItem> = {}): TextItem => ({id: 'k', kind: 'card', card: 'note', text: 'buy oat milk', clip: 'a', ...extra});
const src = 'pictures/ramen-bowl-0a1b2c3d.png';
const picture = (extra: Partial<TextItem> = {}): TextItem => ({id: 'p', kind: 'picture', text: '', src, ratio: 1.5, clip: 'a', ...extra});

test('every card and border has a name of its own, and is read by it', () => {
  assert.deepEqual(Object.keys(CARDS), [...CARD_NAMES]);
  assert.deepEqual(Object.keys(EDGE_NAMES), [...PICTURE_EDGES]);
  assert.equal(new Set(Object.values(CARDS).map(({name}) => name)).size, CARD_NAMES.length);
  for (const name of CARD_NAMES) {
    assert.equal(readCard(CARDS[name].name), name);
    assert.deepEqual(CARDS[name].parts.filter((part) => !CARDS[name].asks[part]), [], name + ' says what each of its lines is');
    assert.deepEqual(partsOf({kind: 'card', card: name}), CARDS[name].parts);
  }
  assert.deepEqual([' Sticky-Note ', 'BIG NUMBER', 'poster', 3].map(readCard), ['note', 'stat', undefined, undefined]);
  assert.deepEqual(['None', 'instant', 'gold'].map(readEdge), ['plain', 'instant', undefined]);
});

test('a card reads its lines as they are typed', () => {
  assert.deepEqual(linesOf('one\n\n  \ntwo'), ['one', 'two']);
  assert.deepEqual(['[x] gym', '[X]gym', '[ ] gym', '[] gym', 'gym', '[z] gym'].map(readTick), [
    {done: true, words: 'gym'}, {done: true, words: 'gym'}, {done: false, words: 'gym'}, {done: false, words: 'gym'}, {done: false, words: 'gym'}, {done: false, words: '[z] gym'},
  ]);
  assert.deepEqual(['Iced latte 6.25', 'Ramen ¥1,200', 'Total $20.75', '2 eggs', '7 up 3 €'].map(readPrice), [
    {words: 'Iced latte', price: '6.25', total: false}, {words: 'Ramen', price: '¥1,200', total: false}, {words: 'Total', price: '$20.75', total: true},
    {words: '2 eggs', price: '', total: false}, {words: '7 up', price: '3 €', total: false},
  ]);
  assert.deepEqual(['4.5', '4,5 stars', '11', 'lots', ''].map(readStars), [4.5, 4.5, 5, 0, 0]);
});

test('each goes by what it says, or by what it is', () => {
  assert.equal(textName(card()), 'buy oat milk');
  assert.equal(textName(card({card: 'quote', sub: 'me'})), 'buy oat milk / me');
  assert.equal(textName(card({card: 'circle', text: ''})), 'Circle');
  assert.equal(textName(card({text: ' '})), '(empty)');
  assert.equal(textName(picture({text: 'never shown'})), 'ramen bowl');
  assert.equal(textName(picture({edge: 'instant', text: 'tuesday'})), 'tuesday');
  assert.equal(plainName(card({card: 'checklist', sub: 'Today', text: '[x] gym\n[ ] ship *it*'})), 'Today / gym ship it');
  assert.equal(pictureName('raw/a.png'), 'picture');
});

test('only a picture Studio imported is one', () => {
  assert.ok(isPictureSrc(src));
  for (const wrong of ['pictures/../raw/a-0a1b2c3d.png', '/pictures/a-0a1b2c3d.png', 'pictures/a.png', 'pictures/a-0a1b2c3d.svg', 'pictures/A-0a1b2c3d.png', 'https://x.org/pictures/a-0a1b2c3d.png', '', null, 3]) assert.ok(!isPictureSrc(wrong), String(wrong));
  assert.doesNotThrow(() => validate(cut(card(), picture())));
  for (const wrong of [{src: undefined}, {src: 'raw/a.jpg'}, {ratio: 0}, {whole: {src: '../a.png'}}]) assert.throws(() => validate(cut(picture(wrong))), /bad picture/, JSON.stringify(wrong));
  assert.deepEqual(picturesOf([card(), picture(), picture({src: undefined})]).map(({id}) => id), ['p']);
});

test('one written by hand is read as it was meant, or left out with a warning', () => {
  const fine = cut(card({turn: -4, fill: '#FFFFFF'}), picture({edge: 'sticker', whole: {src, ratio: 1}, credit: 'Somebody, CC BY 4.0'}));
  assert.deepEqual(normalizeEdit(fine).warnings, []);
  assert.deepEqual(normalizeEdit(fine).edit.texts, orderEdit(fine).texts);
  const read = (text: Record<string, unknown>) => normalizeEdit(cut({id: 't', text: '', ...text} as TextItem));
  const odd = read({kind: 'card', card: 'Sticky note', turn: '12', fill: 3});
  assert.deepEqual([odd.edit.texts[0].card, odd.edit.texts[0].turn, odd.edit.texts[0].fill], ['note', 12, undefined]);
  assert.equal(odd.warnings.length, 3);
  assert.equal(read({kind: 'card', card: 'poster'}).edit.texts[0].card, undefined);
  const frame = read({kind: 'picture', src, edge: 'gold', ratio: -1, whole: {src: 'x'}});
  assert.deepEqual(['edge', 'ratio', 'whole'].filter((key) => key in frame.edit.texts[0]), []);
  assert.equal(frame.warnings.length, 3);
  const lost = read({kind: 'picture', src: 'raw/a.png'});
  assert.deepEqual([lost.edit.texts, lost.warnings.length], [[], 1]);
});

test('they go with their shot like any other text', () => {
  const edit = cut(card(), picture({start: 0.5, dur: 1}));
  let n = 0;
  const split = splitClip(edit, 'a', 30, 'half', () => 'new' + n++);
  assert.deepEqual(split.texts.map(({kind, clip}) => [kind, clip]), [['card', 'a'], ['card', 'half'], ['picture', 'a']]);
  assert.equal(duplicateClip(edit, 'a', 'twin', () => 'new' + n++).texts.filter(({clip}) => clip === 'twin').length, 2);
  assert.deepEqual(deleteClip(edit, 'a').texts, []);
});

test('what has no words to come on one by one fades', () => {
  for (const [text, side, way] of [
    [card({enter: 'type'}), 'enter', 'type'], [card({card: 'circle', text: '', enter: 'type'}), 'enter', 'fade'], [card({card: 'arrow', exit: 'words'}), 'exit', 'fade'],
    [picture({enter: 'words'}), 'enter', 'fade'], [picture({enter: 'pop'}), 'enter', 'pop'], [picture(), 'enter', undefined],
  ] as const) assert.equal(motionOf(text, side), way, JSON.stringify(text));
  assert.equal(motionFrames(picture({enter: 'type'}), 'enter', 60, 30), motionFrames(picture({enter: 'fade'}), 'enter', 60, 30));
});

test('find looks through the lines a card shows, and leaves the rest', () => {
  const edit = cut(card({card: 'quote', text: 'ramen', sub: 'ramen fan'}), card({id: 'n', text: 'x', sub: 'ramen'}), picture({text: 'ramen'}), picture({id: 'i', edge: 'instant', text: 'ramen'}));
  const matches = findMatches(edit, 'ramen', false);
  assert.equal(matches.length, 3);
  const after = replaceMatches(edit, matches, 'pho').texts;
  assert.deepEqual(after.map(({text, sub}) => [text, sub]), [['pho', 'pho fan'], ['x', 'ramen'], ['ramen', undefined], ['pho', undefined]]);
});

test('the assistant adds and changes them, and only shows pictures the project has', () => {
  const pictures = [{src, ratio: 1.5, credit: 'Somebody'}];
  const media = ['a', 'b'].map((id) => ({src: `raw/${id}.mp4`, duration: 2})) as never;
  const plan = (before: EditDoc, ...operations: Record<string, unknown>[]) => planEdit({before, operations: operations as never, selection: null, policy: 'Hybrid', media, pictures});
  const add = (set: Record<string, unknown>) => plan(cut(), {op: 'addText', id: 'one', set: {clip: 'a', ...set}})!.after.texts[0];
  const list = add({kind: 'card', card: 'checklist', sub: 'Today', text: '[x] gym'});
  assert.deepEqual([list.kind, list.card, list.text], ['card', 'checklist', '[x] gym']);
  const shown = add({kind: 'picture', src, edge: 'print', turn: 5});
  assert.deepEqual([shown.src, shown.ratio, shown.credit, shown.edge, shown.turn], [src, 1.5, 'Somebody', 'print', 5]);
  for (const wrong of [
    {kind: 'picture'}, {kind: 'picture', src: 'pictures/other-0a1b2c3d.png'}, {kind: 'picture', src: 'raw/a.mp4'}, {kind: 'caption', text: 'hi', card: 'note'},
    {kind: 'caption', text: 'hi', src}, {kind: 'card', card: 'poster', text: 'hi'}, {kind: 'picture', src, edge: 'gold'}, {kind: 'card', card: 'note', text: 'hi', turn: 400},
  ]) assert.throws(() => add(wrong), JSON.stringify(wrong));
  const bigger = plan(cut(picture({w: 0.4, edge: 'round', turn: 3})), {op: 'text', id: 'p', set: {scale: 1.5, edge: null, turn: null}})!.after.texts[0];
  assert.deepEqual([Math.round(bigger.w! * 100), 'scale' in bigger, 'edge' in bigger, 'turn' in bigger, bigger.src], [60, false, false, false, src]);
});

test('a comparison says what changed about them', () => {
  const details = (from: TextItem, to: TextItem) => compareVersions(cut(from), cut(to)).flatMap(({changes}) => changes.map(({detail}) => detail));
  assert.deepEqual(details(picture(), picture({edge: 'plain', turn: 0})), []);
  assert.equal(details(picture(), picture({edge: 'sticker'})).length, 1);
  assert.match(details(picture(), picture({edge: 'sticker'}))[0], /border from none to sticker/);
  assert.match(reviewMoments(cut(card()), cut(card({card: 'comment', turn: 8})))[0].label, /another design · turned 8°/);
  assert.match(reviewMoments(cut(picture()), cut(picture({src: 'pictures/pho-0a1b2c3e.jpg'})))[0].label, /another picture/);
});
