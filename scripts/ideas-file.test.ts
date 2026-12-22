import test from 'node:test';
import assert from 'node:assert/strict';
import {readIdeas} from '../shared/ideas.ts';
import type {Idea} from '../shared/types.ts';

const whole: Idea = {
  id: 'i1', title: 'Rainy commute', pillar: 'vlog', template: 'A: intern', hook: 'Rain', status: 'shooting', script: 'umbrella',
  shots: [{text: 'window', done: true}], project: 'videos/rain', created: '2026-12-01',
};
const read = (...ideas: unknown[]): Idea[] => readIdeas(JSON.stringify({version: 1, ideas})).ideas;
const blank = {title: '', pillar: '', template: '', hook: '', status: 'idea', script: '', shots: [], project: null, created: ''};

test('a well-formed board is read as it is', () => {
  const doc = {version: 1, note: 'mine', ideas: [{...whole, extra: 1}, {...whole, id: 'i2', project: null}]};
  assert.deepEqual(readIdeas(JSON.stringify(doc)), doc);
});

test('what an idea leaves out or gets wrong is filled in, and its words are kept', () => {
  assert.deepEqual(read({id: 'i1', title: 'Bus'}), [{...blank, id: 'i1', title: 'Bus'}]);
  assert.deepEqual(read({...whole, status: 'someday', script: ['one', 'two'], shots: ['window', null, {text: 5}, {}], project: 3, title: 7}),
    [{...whole, status: 'idea', script: 'one\ntwo', shots: [{text: 'window', done: false}, {text: '5', done: false}, {text: '', done: false}], project: '3', title: '7',
      asWritten: [{status: 'someday', script: ['one', 'two'], shots: ['window', null, {text: 5}, {}]}]}]);
  assert.deepEqual(read({...whole, hook: {}, shots: 'window\nlift'}),
    [{...whole, hook: '', shots: [{text: 'window', done: false}, {text: 'lift', done: false}], asWritten: [{hook: {}}]}]);
  // The board's own names for its columns.
  assert.deepEqual(read({...whole, status: 'To film'}, {...whole, id: 'i2', status: 'Ideas'}).map(({status}) => status), ['shooting', 'idea']);
});

test('nothing of a board written another way is lost when it is saved again', () => {
  const written = [
    {title: 'Lunch', hook: {line: 'POV: free lunch'}, script: [{time: '0-2s', text: 'the queue'}, {time: '2-4s', text: 'the bowl'}], shots: 'ramen close-up, elevator', status: 'Next week'},
    {id: 'b', title: ['Two', 'lines'], pillar: {name: 'food'}, shots: {first: 'steam', second: {shot: 'chopsticks', done: true}}, project: {folder: 'ramen'}, created: ['2026']},
    {id: 'c', script: {'0-2s': 'pour', '2-4s': 'sip'}, shots: {window: false, 'lift doors': true}, status: 'Later', asWritten: [{status: 'Never'}]},
    'Just a line', ['one', ['two']], {id: 'b', title: 'same id', shots: [{shot: 'tray', lens: 'wide'}]},
  ];
  const strings = (value: unknown): string[] => (typeof value === 'string' ? value.split('\n') : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, each]) => [...(Array.isArray(value) ? [] : [key]), ...strings(each)]) : []);
  const again = readIdeas(JSON.stringify(readIdeas(JSON.stringify({version: 1, ideas: written}))));
  const saved = strings(again).join('\n');
  for (const word of strings(written)) assert.ok(saved.includes(word), word);
  assert.equal(again.ideas[0].script, '0-2s the queue\n2-4s the bowl');
  assert.deepEqual(again.ideas[1].shots.map(({text, done}) => [text, done]), [['steam', false], ['chopsticks', true]]);
  assert.deepEqual(again.ideas[2].shots, [{text: 'window', done: false}, {text: 'lift doors', done: true}]);
  assert.deepEqual((again.ideas[2] as unknown as {asWritten: unknown[]}).asWritten, [{status: 'Never'}, {status: 'Later', script: {'0-2s': 'pour', '2-4s': 'sip'}, shots: {window: false, 'lift doors': true}}]);
  assert.deepEqual(readIdeas(JSON.stringify(again)), again, 'read again, nothing more changes');
});

test('entries that are not ideas', () => {
  assert.deepEqual(read(null, 'Film the queue', [], whole), [{...blank, id: 'idea-1', title: 'Film the queue'}, whole]);
});

test('every idea has an id of its own, the same on every read', () => {
  const ids = (): string[] => read({title: 'a'}, {id: 'idea-2'}, {id: 'x'}, {id: 'x'}, {title: 'b'}).map(({id}) => id);
  assert.equal(new Set(ids()).size, 5);
  assert.deepEqual(ids(), ids());
  assert.deepEqual(read({title: 'new'}, {id: 'idea-1', title: 'old'}).map(({id, title}) => [id, title]), [['idea-2', 'new'], ['idea-1', 'old']]);
});

test('a file without a list of ideas is refused', () => {
  for (const text of ['{}', 'null', '[]', '{"ideas":{}}', '{']) assert.throws(() => readIdeas(text));
});
