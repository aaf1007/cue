// The undo history a tab keeps over Back, Forward and a reload. Run: node --test scripts/undo-memory.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import {keepSteps, retainedHistoryOwner, stepsUseRecording, takeSteps} from '../src/undoMemory.ts';

const stored = new Map<string, string>();
let full = false;
Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, text: string) => {
    if (full) throw new Error('QuotaExceededError');
    stored.set(key, text);
  },
  removeItem: (key: string) => stored.delete(key),
}});
const cut = (notes: string): EditDoc => ({...emptyEdit(), notes});

for (const direction of ['past','future'] as const) {
  test('removal notices ' + direction + ' recordings in memory and after reload without consuming the steps', () => {
    const edit = cut('now');
    const withTake = {...cut('take'), clips:[{id:'a',src:'raw/Café.MOV',in:0,out:1}]};
    const steps = {past:[cut('before')], future:[cut('after')], [direction]:[withTake]};
    const src = 'raw/cafe\u0301.mov';
    assert.equal(stepsUseRecording(steps, src), true);
    assert.equal(stepsUseRecording(steps, 'raw/other.mov'), false);
    keepSteps('coffee', edit, steps);
    assert.equal(retainedHistoryOwner('raw/other.mov'), undefined);
    assert.equal(retainedHistoryOwner(src), 'coffee');
    assert.deepEqual(takeSteps('coffee', edit), steps);
    assert.equal(retainedHistoryOwner(src), undefined);
  });
}

test('the history comes back once, for the same cut only', () => {
  const steps = {past: [cut('a'), cut('b')], future: [cut('d')]};
  keepSteps('coffee', cut('c'), steps);
  assert.deepEqual(takeSteps('coffee', cut('c')), steps);
  assert.equal(takeSteps('coffee', cut('c')), null);
  for (const [project, edit] of [['coffee', cut('changed on disk')], ['walk', cut('c')]] as const) {
    keepSteps('coffee', cut('c'), steps);
    assert.equal(takeSteps(project, edit), null);
    assert.equal(stored.size, 0);
  }
});

test('a page left with no history leaves none of an earlier page', () => {
  keepSteps('coffee', cut('c'), {past: [cut('b')], future: []});
  keepSteps('coffee', cut('c'), {past: [], future: []});
  assert.equal(stored.size, 0);
});

test('a long history keeps its latest steps, and one with no room is given up', () => {
  const past = Array.from({length: 200}, (_, i) => cut(i + 'x'.repeat(20_000)));
  keepSteps('coffee', cut('now'), {past, future: past.slice(0, 3)});
  assert.ok([...stored.values()][0].length < 1_100_000);
  const kept = takeSteps('coffee', cut('now'))!;
  assert.ok(kept.past.length > 40);
  assert.deepEqual(kept.past, past.slice(-kept.past.length));
  assert.deepEqual(kept.future, past.slice(0, 3));
  full = true;
  keepSteps('coffee', cut('now'), {past, future: []});
  assert.equal(takeSteps('coffee', cut('now')), null);
  full = false;
});

test('what this app did not write is ignored', () => {
  for (const text of ['{', 'null', '7', '{"project":"coffee"}', JSON.stringify({project: 'coffee', edit: cut('c'), past: [null], future: []})]) {
    stored.set('studio.undo', text);
    assert.equal(takeSteps('coffee', cut('c')), null, text);
  }
});
