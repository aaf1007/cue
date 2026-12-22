import test from 'node:test';
import assert from 'node:assert/strict';
import {MIN_RANGE, insideRange, moveEdge, parseSeconds} from '../src/sourceRange.ts';

const range = {start: 1, end: 3};

test('an edge inside the recording lands exactly where it was put', () => {
  assert.deepEqual(moveEdge(range, 'in', 1.234, 8.5), {start: 1.234, end: 3});
  assert.deepEqual(moveEdge(range, 'out', 7.891, 8.5), {start: 1, end: 7.891});
  assert.deepEqual(range, {start: 1, end: 3});
});

test('an edge stops at the recording and never crosses the other one', () => {
  assert.deepEqual(moveEdge(range, 'in', -2, 8.5), {start: 0, end: 3});
  assert.deepEqual(moveEdge(range, 'out', 20, 8.5), {start: 1, end: 8.5});
  for (const seconds of [3, 5]) assert.deepEqual(moveEdge(range, 'in', seconds, 8.5), {start: 3 - MIN_RANGE, end: 3});
  for (const seconds of [1, 0]) assert.deepEqual(moveEdge(range, 'out', seconds, 8.5), {start: 1, end: 1 + MIN_RANGE});
});

test('a recording shorter than the minimum keeps its full length', () => {
  const full = {start: 0, end: 0.03};
  for (const seconds of [-1, 0, 0.02, 1]) {
    assert.deepEqual(moveEdge(full, 'in', seconds, 0.03), full);
    assert.deepEqual(moveEdge(full, 'out', seconds, 0.03), full);
  }
});

test('only a complete number is a time', () => {
  assert.equal(parseSeconds('1.25'), 1.25);
  assert.equal(parseSeconds('0'), 0);
  assert.equal(parseSeconds('-1'), -1);
  for (const text of ['', ' ', '-', 'two', 'Infinity']) assert.equal(parseSeconds(text), null);
});

test('a seek inside the selection keeps it playing, one before In or from Out on ends it', () => {
  for (const seconds of [0.999, 1, 2, 2.99]) assert.equal(insideRange(range, seconds), true);
  for (const seconds of [0, 0.9, 3, 4]) assert.equal(insideRange(range, seconds), false);
});
