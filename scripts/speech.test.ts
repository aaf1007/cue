import assert from 'node:assert/strict';
import test from 'node:test';
import {asWords} from '../server/speech.ts';

test('the pieces the Mac hears become whole words', () => {
  const piece = (from: number, to: number, text: string) => ({from, to, text});
  assert.deepEqual(asWords([piece(0, 0.4, 'I'), piece(0.4, 0.6, ' don'), piece(0.6, 0.7, "'t"), piece(0.7, 1.1, ' really know,'), piece(1.1, 1.1, ' '), piece(1.2, 1.4, 'ok')]), [
    {from: 0, to: 0.4, text: 'I'}, {from: 0.4, to: 0.7, text: "don't"},
    {from: 0.7, to: 0.918, text: 'really'}, {from: 0.918, to: 1.1, text: 'know,'}, {from: 1.2, to: 1.4, text: 'ok'},
  ]);
  assert.deepEqual(asWords([]), []);
});
