import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {MaskShape} from '../shared/maskCorrections.ts';
import {describeMask, sourceRange} from '../src/desktop/maskComparison.ts';

const shape: MaskShape = {
  width: 1080, height: 1920, zoom: null,
  box: {from: 2, to: 3, x: 0.1, y: 0.2, w: 0.4, h: 0.3},
};

for (const [from, to, label] of [
  [0, 1 / 30, '0–0.033 s'],
  [61.25, 3661.125, '61.25–3661.125 s'],
  [2, undefined, 'From 2 s onward'],
  [1.0001, 1.0002, '1.0001–1.0002 s'],
] as const) {
  test('recording time ' + label, () => {
    assert.equal(sourceRange({...shape.box, from, to}), label);
  });
}

test('two nearly identical positions remain distinguishable without footage', () => {
  const moved = {...shape, box: {...shape.box, x: 0.1001}};
  assert.equal(describeMask(shape).position, 'Left 10% · Top 20%');
  assert.equal(describeMask(moved).position, 'Left 10.01% · Top 20%');
  assert.equal(describeMask(shape).size, '40% × 30%');
});

test('a zoom alone changes the comparison even if the box is unchanged', () => {
  assert.equal(describeMask(shape).framing, '1080 × 1920 · No zoom');
  assert.equal(describeMask({...shape, zoom: {scale: 1.2, x: 0.15, y: 0.61}}).framing,
    '1080 × 1920 · 1.2× zoom at 15%, 61%');
});

test('a box crossing an edge retains its original dimensions', () => {
  const description = describeMask({...shape, box: {...shape.box, x: -0.07, w: 1.15}});
  assert.equal(description.position, 'Left -7% · Top 20%');
  assert.equal(description.size, '115% × 30%');
});
