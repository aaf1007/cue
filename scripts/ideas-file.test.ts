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
    [{...whole, status: 'idea', script: 'one\ntwo', shots: [{text: 'window', done: false}, {text: '5', done: false}, {text: '', done: false}], project: '3', title: '7'}]);
  assert.deepEqual(read({...whole, hook: {}, shots: 'window'}), [{...whole, hook: '', shots: []}]);
});

test('entries that are not ideas', () => {
  assert.deepEqual(read(null, 'Film the queue', [], whole), [{...blank, id: 'idea-1', title: 'Film the queue'}, whole]);
});

test('every idea has an id of its own, the same on every read', () => {
  const ids = (): string[] => read({title: 'a'}, {id: 'idea-2'}, {id: 'x'}, {id: 'x'}, {title: 'b'}).map(({id}) => id);
  assert.equal(new Set(ids()).size, 5);
  assert.deepEqual(ids(), ids());
});

test('a file without a list of ideas is refused', () => {
  for (const text of ['{}', 'null', '[]', '{"ideas":{}}', '{']) assert.throws(() => readIdeas(text));
});
