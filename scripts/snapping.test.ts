// Text snapping on the timeline (src/components/textSnap.ts). Run: node --test scripts/snapping.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTextSnap, saveTextSnap, snapReach, snapTargets, snapTo, type SnapRules} from '../src/components/textSnap.ts';
import {retimeText, textWindow} from '../shared/texts.ts';
import {emptyEdit, totalFrames, type EditDoc} from '../shared/types.ts';

// Cuts at 0, 60 and 105. mine: 15–45, other: 75–90, the end card: 90–105.
const edit: EditDoc = {
  ...emptyEdit(),
  clips: [
    {id: 'walk', src: 'raw/walk.mp4', in: 0, out: 4, speed: 2},
    {id: 'desk', src: 'raw/desk.mp4', in: 1, out: 2.5},
  ],
  texts: [
    {id: 'mine', kind: 'caption', clip: 'walk', start: 0.5, dur: 1, text: 'mine'},
    {id: 'other', kind: 'caption', clip: 'desk', start: 0.5, dur: 0.5, text: 'other'},
    {id: 'hidden', kind: 'caption', start: 1, dur: 0.1, hidden: true, text: 'hidden'},
    {id: 'lost', kind: 'caption', clip: 'gone', start: 0.7, dur: 0.1, text: 'lost'},
    {id: 'end', kind: 'end', dur: 0.5, text: 'bye'},
  ],
};
const sorted = (frames: number[]): number[] => [...frames].sort((a, b) => a - b);
const rules = (over: Partial<SnapRules> = {}): SnapRules => ({edges: [0], targets: [60], reach: 3, min: 0, max: 104, ...over});

test('cuts and the other texts that show pull, the dragged text itself does not', () => {
  assert.deepEqual(sorted(snapTargets(edit, 'mine')), [0, 60, 75, 90, 105]);
  assert.deepEqual(sorted(snapTargets(edit, 'other')), [0, 15, 45, 60, 90, 105]);
  assert.deepEqual(sorted(snapTargets(edit, 'end')), [0, 15, 45, 60, 75, 90, 105]);
  assert.deepEqual(snapTargets({...edit, clips: [], texts: [edit.texts[0]]}, 'mine'), []);
});

test('the sounds that are heard pull too', () => {
  const doc: EditDoc = {...edit, texts: [], sounds: [{id: 'hit', src: 'thud', start: 1}, {id: 'off', src: 'pop', start: 0.2, muted: true}, {id: 'last', src: 'boom', clip: 'desk', start: 1}]};
  assert.deepEqual(sorted(snapTargets(doc, 'mine')), [0, 30, 42, 60, 90, 105]);
  assert.deepEqual(sorted(snapTargets(doc, 'hit')), [0, 60, 90, 105]);
});

test('the pull is the same few pixels at any zoom', () => {
  for (const pps of [15, 70, 200]) {
    const pulled = (px: number): number | undefined => snapTo(60 + (px / pps) * 30, rules({reach: snapReach(pps, 30)}))?.at;
    assert.deepEqual([-6.1, -5.9, 5.9, 6.1].map(pulled), [undefined, 60, 60, undefined], `${pps} px/s`);
  }
});

test('a snapped edge plays on exactly the target frame at any frame rate', () => {
  for (const fps of [24, 29.97, 30, 60]) {
    const doc = {...edit, fps};
    for (const guide of snapTargets(doc, 'mine').filter((f) => f > 0)) {
      const snap = snapTo(guide - 12 + 0.4, rules({edges: [0, 12], targets: [guide], max: totalFrames(doc) - 1}));
      assert.deepEqual(snap, {at: guide - 12, guide});
      const moved = retimeText(doc, 'mine', guide - 12, 12);
      assert.deepEqual(textWindow(moved, moved.texts[0]), {from: guide - 12, len: 12}, `${fps} fps, frame ${guide}`);
    }
  }
});

test('a move snaps whichever edge is nearer, a trim only its own', () => {
  const targets = [60, 75];
  assert.deepEqual(snapTo(58, rules({edges: [0, 16], targets})), {at: 59, guide: 75});
  assert.deepEqual(snapTo(59.6, rules({edges: [0, 16], targets})), {at: 60, guide: 60});
  assert.deepEqual(snapTo(58, rules({targets})), {at: 60, guide: 60});
});

test('the nearest of many targets wins when zoomed out', () => {
  assert.deepEqual(snapTo(60.4, rules({targets: [50, 63, 58, 70], reach: 12})), {at: 58, guide: 58});
});

test('ties go to the start edge, then the earlier target, in any order', () => {
  for (const targets of [[60, 64], [64, 60]]) assert.deepEqual(snapTo(62, rules({targets})), {at: 60, guide: 60});
  // The start is 2 frames before 12, the end (30 later) 2 frames past 38.
  for (const targets of [[12, 38], [38, 12]]) assert.deepEqual(snapTo(10, rules({edges: [0, 30], targets})), {at: 12, guide: 12});
  assert.deepEqual(snapTo(10, rules({edges: [30, 0], targets: [38, 12]})), {at: 12, guide: 12});
  // Both edges fit at once.
  for (const targets of [[60, 90], [90, 60]]) assert.deepEqual(snapTo(58.3, rules({edges: [0, 30], targets})), {at: 60, guide: 60});
});

test('a target out of bounds is passed over for one that fits', () => {
  // mine's start stays before its end (45), and its end after its start (15).
  assert.equal(snapTo(44, rules({targets: [45], max: 44})), null);
  assert.deepEqual(snapTo(44, rules({targets: [45, 42], max: 44})), {at: 42, guide: 42});
  assert.equal(snapTo(16, rules({targets: [15], min: 16, max: 105})), null);
  // A move: never before 0:00, never starting at the video's end, but it may end there.
  assert.equal(snapTo(0, rules({edges: [0, 30], targets: [28]})), null);
  assert.equal(snapTo(104, rules({edges: [0, 30], targets: [105]})), null);
  assert.deepEqual(snapTo(73, rules({edges: [0, 30], targets: [105]})), {at: 75, guide: 105});
});

test('a target that is not a number is passed over', () => {
  for (const targets of [[NaN, 60], [60, NaN]]) assert.deepEqual(snapTo(59, rules({edges: [0, 30], targets})), {at: 60, guide: 60});
  assert.equal(snapTo(59, rules({targets: [NaN]})), null);
});

test('the switch starts off, is remembered, and works without storage', () => {
  const kept = new Map<string, string>();
  const provide = (get: () => unknown): void => {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, get});
  };
  provide(() => ({getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v)}));
  assert.equal(loadTextSnap(), false);
  for (const on of [true, false]) {
    saveTextSnap(on);
    assert.equal(loadTextSnap(), on);
  }
  provide(() => {
    throw new Error('storage is blocked');
  });
  assert.equal(loadTextSnap(), false);
  assert.doesNotThrow(() => saveTextSnap(true));
});
