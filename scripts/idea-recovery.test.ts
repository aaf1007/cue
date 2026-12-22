import assert from 'node:assert/strict';
import {beforeEach, test} from 'node:test';
import {draftIntact, forgetDraft, keepDraft, readDraft, sameIdeas} from '../src/ideaRecovery.ts';
import type {Idea, IdeasDoc} from '../shared/types.ts';

const idea: Idea = {
  id: 'i1', title: 'Rainy commute', pillar: 'vlog', template: 'A: intern', hook: 'Rain', status: 'idea',
  script: 'umbrella\n'.repeat(9000), shots: [{text: 'window', done: false}], project: null, created: '2026-12-01',
};
const doc: IdeasDoc = {version: 1, ideas: [idea]};

const values = new Map<string, string>();
const working = {
  getItem: (key: string): string | null => values.get(key) ?? null,
  setItem: (key: string, value: string): void => {
    values.set(key, value);
  },
  removeItem: (key: string): void => {
    values.delete(key);
  },
};
const useStorage = (get: () => unknown): void => {
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, get});
};
const replaceStored = (text: string): void => {
  for (const key of [...values.keys()]) values.set(key, text);
};

beforeEach(() => {
  useStorage(() => working);
  values.clear();
  forgetDraft();
});

test('a large unsaved board comes back with its base, marked as waiting for a choice', () => {
  assert.equal(readDraft(), null);
  keepDraft({doc, base: 'abc'});
  assert.deepEqual(readDraft(), {doc, base: 'abc', recovered: true});
  assert.deepEqual(readDraft(), {doc, base: 'abc', recovered: true}, 'reading leaves the copy for another reload');
  keepDraft({doc: {version: 1, ideas: []}, base: ''});
  assert.deepEqual(readDraft(), {doc: {version: 1, ideas: []}, base: '', recovered: true}, 'the latest copy wins');
});

test('a saved or discarded copy does not return', () => {
  keepDraft({doc, base: 'abc'});
  forgetDraft();
  assert.equal(readDraft(), null);
  assert.equal(values.size, 0);
});

test('unreadable or misshapen copies are ignored', () => {
  keepDraft({doc, base: 'abc'});
  const broken: unknown[] = [
    null, [], 'text', {doc}, {doc, base: 1}, {base: 'abc'},
    {base: 'abc', doc: {version: 2, ideas: []}},
    {base: 'abc', doc: {version: 1, ideas: {}}},
    {base: 'abc', doc: {version: 1, ideas: [null]}},
    {base: 'abc', doc: {version: 1, ideas: [{...idea, title: 7}]}},
    {base: 'abc', doc: {version: 1, ideas: [{...idea, script: {}}]}},
    {base: 'abc', doc: {version: 1, ideas: [{...idea, shots: null}]}},
    {base: 'abc', doc: {version: 1, ideas: [{...idea, shots: [{done: true}]}]}},
  ];
  for (const text of ['{"doc":', '', ...broken.map((value) => JSON.stringify(value))]) {
    replaceStored(text);
    assert.equal(readDraft(), null, text.slice(0, 80));
  }
});

test('a hand-written idea without its optional fields is still recovered', () => {
  const {id, title, template, status, shots} = idea;
  const sparse = {version: 1, ideas: [{id, title, template, status, shots}]} as unknown as IdeasDoc;
  keepDraft({doc: sparse, base: 'abc'});
  assert.deepEqual(readDraft()?.doc, sparse);
});

test('storage that is off or full never throws, and full storage keeps the earlier copy', () => {
  keepDraft({doc, base: 'earlier'});
  useStorage(() => ({...working, setItem: (): never => {
    throw new Error('QuotaExceededError');
  }}));
  keepDraft({doc, base: 'later'});
  assert.equal(readDraft()?.base, 'earlier');
  assert.equal(draftIntact(), true);

  useStorage((): never => {
    throw new Error('SecurityError');
  });
  keepDraft({doc, base: 'abc'});
  assert.equal(readDraft(), null);
  assert.equal(draftIntact(), true);
  forgetDraft();
});

test('a page back from the back/forward cache notices its copy was dealt with elsewhere', () => {
  assert.equal(draftIntact(), true, 'nothing was kept');
  keepDraft({doc, base: 'abc'});
  assert.equal(draftIntact(), true);
  replaceStored(JSON.stringify({doc, base: 'other'}));
  assert.equal(draftIntact(), false);
  values.clear();
  assert.equal(draftIntact(), false);
  forgetDraft();
  assert.equal(draftIntact(), true, 'this page saved or discarded it itself');
});

test('a copy whose save did land matches the disk whatever the key order', () => {
  const reordered = {ideas: [Object.fromEntries(Object.entries(idea).reverse())], version: 1} as unknown as IdeasDoc;
  assert.equal(sameIdeas(doc, reordered), true);
  assert.equal(sameIdeas(doc, {...doc, ideas: [{...idea, title: 'Sunny commute'}]}), false);
});
