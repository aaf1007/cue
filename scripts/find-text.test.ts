import test from 'node:test';
import assert from 'node:assert/strict';
import {findMatches, matchPage, matchSummary, matchTime, pageOf, replaceMatches} from '../src/findText.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

// Two shots: frames 0 to 60 and 60 to 150.
const cut = (texts: TextItem[]): EditDoc => ({
  ...emptyEdit(),
  notes: 'coffee in the notes',
  clips: [
    {id: 'a', src: 'raw/coffee.mp4', in: 0, out: 2},
    {id: 'b', src: 'raw/train.mp4', in: 1, out: 4, muted: true, note: 'coffee'},
  ],
  texts,
});
const caption = (text: string, more: Partial<TextItem> = {}): TextItem => ({id: 'caption', kind: 'caption', clip: 'a', text, ...more});
const wordsOf = (edit: EditDoc): string[] => edit.texts.map((text) => text.text);

test('regex symbols are searched literally and $ patterns are inserted as typed', () => {
  for (const query of ['.*', '$5', 'a+b', '(c)', '[d]', '{2}', '^', '|', '\\n', '/', '-', '?']) {
    const edit = cut([caption(`x ${query} y`)]);
    const matches = findMatches(edit, query, false);
    assert.deepEqual(matches.map((match) => match.hit), [query]);
    assert.deepEqual(wordsOf(replaceMatches(edit, matches, "$& $1 $$ $'")), ["x $& $1 $$ $' y"]);
  }
  assert.deepEqual(findMatches(cut([caption('abc')]), '.', false), []);
  assert.deepEqual(findMatches(cut([caption('abc')]), '', false), []);
});

test('case is ignored unless asked for, and folding never shifts a position', () => {
  const edit = cut([caption('İİ Coffee, COFFEE 👋 coffee')]); // lowercasing İ makes it longer
  const matches = findMatches(edit, 'coffee', false);
  assert.deepEqual(matches.map((match) => match.hit), ['Coffee', 'COFFEE', 'coffee']);
  assert.deepEqual(wordsOf(replaceMatches(edit, matches, 'tea')), ['İİ tea, tea 👋 tea']);
  assert.deepEqual(findMatches(edit, 'COFFEE', true).map((match) => match.hit), ['COFFEE']);
});

test('matches follow the video, then the lines of each text', () => {
  const matches = findMatches(cut([
    {id: 'end', kind: 'end', dur: 1.5, text: 'go'},
    {id: 'late', kind: 'caption', clip: 'b', start: 1, text: 'go'},
    {id: 'bubble', kind: 'bubble', clip: 'a', start: 0.5, text: 'go go'},
    {id: 'title', kind: 'title', text: 'go', sub: 'go'},
  ]), 'go', false);
  assert.deepEqual(matches.map(({id, field, start, from}) => [id, field, start, from]), [
    ['title', 'text', 0, 0], ['title', 'sub', 0, 0], ['bubble', 'text', 0, 15], ['bubble', 'text', 3, 15],
    ['late', 'text', 0, 90], ['end', 'text', 0, 105],
  ]);
  // Settled past its pop; the subtitle once it has typed on, before the fade.
  assert.deepEqual(matches.map((match) => match.seek), [8, 55, 23, 23, 98, 113]);
});

test('only words the text draws are searched', () => {
  const edit = cut([
    {id: 'label', kind: 'label', clip: 'a', time: '9:00 coffee', text: 'coffee', sub: 'coffee', note: 'coffee'},
    {id: 'popup', kind: 'popup', clip: 'a', start: 1, text: 'coffee', bar: 'coffee?', button: 'coffee!'},
    {id: 'plain', kind: 'popup', clip: 'b', text: ''},
  ]);
  assert.deepEqual(findMatches(edit, 'coffee', false).map(({id, field}) => `${id}.${field}`),
    ['label.time', 'label.text', 'popup.bar', 'popup.text', 'popup.button']);
  assert.deepEqual(findMatches(edit, 'reminder', false), []);
});

test('hidden and off-screen texts are found and say so', () => {
  const edit = cut([
    caption('go'),
    caption('go', {id: 'hidden', hidden: true}),
    caption('go', {id: 'missing', clip: 'gone', start: 1}),
    {id: 'after', kind: 'caption', start: 60, text: 'go'},
  ]);
  const matches = findMatches(edit, 'go', false);
  assert.deepEqual(matches.map(({id, unseen, seek}) => [id, unseen, seek]), [
    ['caption', '', 8], ['hidden', 'hidden', 8], ['missing', 'off screen', null], ['after', 'off screen', null],
  ]);
  assert.equal(matchSummary(matches), '4 matches in 4 texts (3 hidden or off screen)');
  assert.equal(matchSummary(matches.slice(0, 1)), '1 match in 1 text');
  assert.ok(findMatches({...edit, clips: []}, 'go', false).every((match) => match.seek === null));
});

test('a single replacement changes that match alone', () => {
  const edit = cut([caption('one two\none two one'), {id: 'other', kind: 'end', text: 'one'}]);
  const match = findMatches(edit, 'one', false)[1];
  const next = replaceMatches(edit, [match], 'three');
  assert.deepEqual(wordsOf(next), ['one two\nthree two one', 'one']);
  assert.equal(next.texts[1], edit.texts[1]);
});

test('replace all keeps ids, timing, look and everything else', () => {
  const title: TextItem = {
    id: 'title', kind: 'title', clip: 'a', start: 0.25, dur: 1.5, hidden: true, text: 'Coffee *coffee*\ncoffee', sub: 'more coffee',
    x: 0.2, y: 0.4, w: 0.7, align: 'left', scale: 1.4, font: 'Caveat', color: '#FFFFFF', highlight: '#FFE14D', note: 'coffee',
  };
  const edit = cut([title, caption('no match')]);
  const before = structuredClone(edit);
  const next = replaceMatches(edit, findMatches(edit, 'coffee', false), 'iced tea');
  assert.deepEqual(next, {...before, texts: [{...title, text: 'iced tea *iced tea*\niced tea', sub: 'more iced tea'}, before.texts[1]]});
  assert.equal(next.clips, edit.clips);
  assert.deepEqual(edit, before);
  assert.deepEqual(wordsOf(replaceMatches(edit, findMatches(edit, 'no match', false), '')), [title.text, '']);
});

test('nothing is replaced once any matched words have changed', () => {
  const edit = cut([caption('go now'), {id: 'end', kind: 'end', text: 'go'}]);
  const matches = findMatches(edit, 'go', false);
  const versions: TextItem[][] = [
    [{...edit.texts[0], text: 'so go now'}, edit.texts[1]],
    [{...edit.texts[0], kind: 'bubble'}, edit.texts[1]],
    [edit.texts[1]],
  ];
  for (const texts of versions) {
    const changed = {...edit, texts};
    assert.equal(replaceMatches(changed, matches, 'stop'), changed);
  }
  // A change elsewhere, such as a moved text, is kept.
  const moved = {...edit, texts: [{...edit.texts[0], start: 1}, edit.texts[1]]};
  assert.deepEqual(replaceMatches(moved, matches, 'stop').texts[0], {...moved.texts[0], text: 'stop now'});
  assert.equal(replaceMatches(edit, [], 'stop'), edit);
});

test('words are found as the video shows them, across line breaks and highlights', () => {
  const found = (text: string, query: string): string[] => findMatches(cut([caption(text)]), query, false).map((match) => match.hit);
  assert.deepEqual(found('day in\nmy life', 'day in my life'), ['day in\nmy life']);
  assert.deepEqual(found('let the *color* pop', 'the color'), ['the *color*']);
  assert.deepEqual(found('let the *color* pop', 'the color pop'), ['the *color* pop']);
  assert.deepEqual(found('let the *color* pop', '*color*'), ['*color*']);
  assert.deepEqual(found('2 * 3', '2 3'), []);
  assert.deepEqual(found('day in \n my life', 'day in my life'), ['day in \n my life']);
});

test('spaces that are not between two words are found as typed', () => {
  const found = (text: string, query: string): string[] => findMatches(cut([caption(text)]), query, false).map((match) => match.hit);
  assert.deepEqual(found('day  in\nmy life', '  '), ['  ']);
  assert.deepEqual(found('a b\nc', ' '), [' ']);
  assert.deepEqual(found('the\nbest of the best', 'the '), ['the ']);
  assert.deepEqual(found('the\nbest of the best', ' best'), [' best']);
  assert.deepEqual(found('day  in', 'day in'), []);
});

test('stars in the search are replaced as typed', () => {
  const replaced = (query: string, words: string): string => {
    const edit = cut([caption('the *color* pop')]);
    return replaceMatches(edit, findMatches(edit, query, false), words).texts[0].text;
  };
  assert.equal(replaced('color*', 'hue*'), 'the *hue* pop');
  assert.equal(replaced('*color', '*hue'), 'the *hue* pop');
  assert.equal(replaced('*color*', 'hue'), 'the hue pop');
  assert.equal(replaced('*', ''), 'the color pop');
  const two = cut([caption('*big* *day*')]);
  assert.equal(replaceMatches(two, findMatches(two, 'big* *day', false), '').texts[0].text, ''); // not two stars on the video
});

test('a replacement never leaves a highlight open or empty', () => {
  const replaced = (text: string, query: string, words: string): string => {
    const edit = cut([caption(text)]);
    return replaceMatches(edit, findMatches(edit, query, false), words).texts[0].text;
  };
  assert.equal(replaced('hot *coffee* now', 'coffee', ''), 'hot  now');
  assert.equal(replaced('*coffee*', 'coffee', ''), '');
  assert.equal(replaced('*gogo*', 'go', ''), '');
  assert.equal(replaced('*iced coffee*', 'coffee', ''), '*iced *');
  assert.equal(replaced('the *color* pop', 'the color', 'a hue'), 'a hue pop');
  assert.equal(replaced('the *color* pop', 'color pop', 'hue'), 'the hue');
  assert.equal(replaced('the *color pop* now', 'the color', 'hue'), 'hue* pop* now');
  assert.equal(replaced('*the color* pop', 'color pop', 'hue'), '*the *hue');
  assert.equal(replaced('go*gogo*go', 'gogo', 'R'), 'RR');
  assert.equal(replaced('go*gogogo*go', 'gogo', 'R'), 'R*R*go');
  assert.equal(replaced('*gogogo*go', 'gogo', 'R'), '*R*R');
  assert.equal(replaced('go*gogo*go', 'gogo', ''), '');
  assert.equal(replaced('*a*b', 'b', '*c*'), '*a**c*'); // two highlights side by side
  assert.equal(replaced('*foo*', 'foo', '*bar*'), '*bar*');
  assert.equal(replaced('*a foo b*', 'foo', 'x *bar*'), '*a x bar b*');
  assert.equal(replaced('a ** b', 'b', ''), 'a ** '); // typed that way, so it stays
});

test('pages of 50 cover every result once, in order', () => {
  const edit = cut([caption('e'.repeat(70)), {id: 'end', kind: 'end', text: 'e'.repeat(50)}]);
  const matches = findMatches(edit, 'e', false);
  const pages = [0, 1, 2].map((wanted) => matchPage(matches, wanted));
  assert.deepEqual(pages.map(({page, last, start, rows}) => [page, last, start, rows.length]), [[0, 2, 0, 50], [1, 2, 50, 50], [2, 2, 100, 20]]);
  assert.deepEqual(pages.flatMap(({rows}) => rows.map((row) => row.key)), matches.map((match) => match.key));
  assert.deepEqual([0, 49, 50, 99, 100].map((index) => pageOf(index)), [0, 0, 1, 1, 2]);
  assert.deepEqual(wordsOf(replaceMatches(edit, matches, 'a')), ['a'.repeat(70), 'a'.repeat(50)]);
});

test('a page out of range gives the nearest one', () => {
  const matches = findMatches(cut([caption('e'.repeat(51))]), 'e', false);
  assert.equal(matchPage(matches, 5).page, 1);
  assert.equal(matchPage(matches, -1).page, 0);
  const {page, last, rows} = matchPage(matches.slice(1), 1); // the last page's only result is gone
  assert.deepEqual([page, last, rows.length], [0, 0, 50]);
  assert.deepEqual(matchPage([], 1), {page: 0, last: -1, start: 0, rows: []});
});

test('context is cut around the hit and times read in tenths', () => {
  const [match] = matchPage(findMatches(cut([caption(`${'a'.repeat(40)}\nhit ${'👋'.repeat(40)}`)]), 'hit', false), 0).rows;
  assert.equal(match.before, `…${'a'.repeat(31)} `);
  assert.equal(match.after, ` ${'👋'.repeat(31)}…`);
  assert.deepEqual([0, 135, 1799, 1800].map((frame) => matchTime(frame, 30)), ['0:00.0', '0:04.5', '0:59.9', '1:00.0']);
});
