import assert from 'node:assert/strict';
import test from 'node:test';
import {transitionLook, type Layer} from '../remotion/transitionLook.ts';
import {focusFrame} from '../shared/assistant.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {deleteClip, duplicateClip, normalizeEdit, splitClip} from '../shared/texts.ts';
import {TRANSITIONS, nearestCut, readTransition, setTransition, transitionAt, transitionFrames, transitionName} from '../shared/transitions.ts';
import {TRANSITION_TYPES, emptyEdit, type Clip, type EditDoc} from '../shared/types.ts';
import {maskExportQuestion} from '../src/blurExport.ts';
import {compareVersions} from '../src/versionCompare.ts';

const clip = (id: string, extra: Partial<Clip> = {}): Clip => ({id, src: `raw/${id}.mp4`, in: 0, out: 2, ...extra});
const cut = (...clips: Clip[]): EditDoc => ({...emptyEdit(), texts: [], clips});
const whip = {type: 'whip-left'} as const;

test('every type is offered once, by a name of its own', () => {
  assert.deepEqual(TRANSITIONS.flatMap(({types}) => types).sort(), [...TRANSITION_TYPES].sort());
  assert.equal(new Set(TRANSITION_TYPES.map(transitionName)).size, TRANSITION_TYPES.length);
  assert.equal(transitionName('whip-up'), 'Whip up');
  assert.equal(transitionName('dip-black'), 'Dip to black');
});

// How much of the frame a cut-out picture covers, 0 to 1: a circle() by its radius, an inset() by its sides, a wipe by its edge.
const shown = ({clip: path, mask}: Layer): number => {
  const [, circle] = path?.match(/^circle\((\S+)%/) ?? [];
  const [, side] = path?.match(/^inset\(0 (\S+)%\)$/) ?? [];
  const [, solid, clear] = mask?.match(/#000 (\S+)%, transparent (\S+)%\)$/) ?? [];
  assert.ok((!path || circle || side) && (!mask || solid), `unknown shape ${path ?? mask}`);
  if (circle) return Number(circle) / 71; // the corners are 70.7% away
  if (side) return 1 - Number(side) / 50;
  return mask ? (Number(solid) > 99 ? 1 : Number(clear) / 100) : 1;
};
// Nothing done to a picture, or so little that nobody sees it.
const asItIs = (layer: Layer): boolean => {
  const {opacity = 1, x = 0, y = 0, scale = 1, turn = 0, soft = 0, smear = [0, 0]} = layer;
  return shown(layer) > 0.99 && [1 - opacity, x, y, scale - 1, turn / 90, soft, ...smear].every((part) => Math.abs(part) < 0.01);
};
const outOfSight = (layer: Layer): boolean =>
  shown(layer) < 0.01 || (layer.opacity ?? 1) < 0.01 || Math.abs(layer.x ?? 0) > 0.98 || Math.abs(layer.y ?? 0) > 0.98;

for (const type of TRANSITION_TYPES) {
  test(`${type} starts on the shot before and ends on the shot after`, () => {
    const start = transitionLook(type, 0.0001);
    // A flash starts at its brightest: neither shot shows.
    const covered = (start.over?.opacity ?? 0) > 0.99;
    assert.ok(covered || (asItIs(start.before) && outOfSight(start.after)), JSON.stringify(start));
    const end = transitionLook(type, 0.9999);
    assert.ok(asItIs(end.after) && (end.over?.opacity ?? 0) < 0.01, JSON.stringify(end));
  });
}

test('it takes no more than the shot it leads into, and nothing leads into the first shot', () => {
  const edit = cut(clip('a', {transition: whip}), clip('b', {transition: whip}), clip('c', {out: 0.2, transition: {...whip, dur: 1}}), clip('d'), clip('e', {speed: 4, transition: {...whip, dur: 0.001}}));
  assert.deepEqual(edit.clips.map((_, index) => transitionFrames(edit, index)), [0, 12, 6, 0, 1]);
  const steps = Array.from({length: 12}, (_, frame) => transitionAt(frame, 12));
  assert.ok(steps[0] > 0 && steps[11] < 1 && steps.every((at, i) => !i || at > steps[i - 1]));
});

test('one written by hand is read as it was meant, or left out with a warning', () => {
  assert.equal(readTransition(whip), whip);
  assert.deepEqual(readTransition('Dip Black'), {type: 'dip-black'});
  assert.deepEqual(readTransition({type: 'whip_left', dur: '0.8'}), {type: 'whip-left', dur: 0.8});
  assert.deepEqual(readTransition({type: 'spin', dur: -1}), {type: 'spin'});
  for (const unknown of ['sparkle', 3, [], {dur: 1}]) assert.equal(readTransition(unknown), undefined);
  const read = (transition: unknown) => normalizeEdit(cut(clip('a'), {...clip('b'), transition} as Clip));
  assert.deepEqual(read(whip).warnings, []);
  const fixed = read('Spin');
  assert.deepEqual(fixed.edit.clips[1].transition, {type: 'spin'});
  assert.match(fixed.warnings.join(), /"transition" was "Spin"; read as \{"type":"spin"\}/);
  const dropped = read({type: 'sparkle'});
  assert.ok(!('transition' in dropped.edit.clips[1]));
  assert.match(dropped.warnings.join(), /left out \(a plain cut\)/);
});

test('a split keeps it on the first half and a copy comes in with a plain cut', () => {
  const edit = cut(clip('a'), clip('b', {transition: whip}), clip('c', {transition: {type: 'spin'}}));
  const types = ({clips}: EditDoc) => clips.map(({transition}) => transition?.type);
  assert.deepEqual(types(splitClip(edit, 'b', 20, 'half', () => 't')), [undefined, 'whip-left', undefined, 'spin']);
  assert.deepEqual(types(duplicateClip(edit, 'b', 'copy', () => 't')), [undefined, 'whip-left', undefined, 'spin']);
  assert.deepEqual(types(deleteClip(edit, 'b')), [undefined, 'spin']);
});

test('one cut or every cut takes it, and nothing changes when they have it', () => {
  const edit = cut(clip('a'), clip('b'), clip('c', {transition: {...whip, dur: 1}}));
  const one = setTransition(edit, whip, 'b');
  assert.deepEqual(one.clips.map(({transition}) => transition), [undefined, whip, {...whip, dur: 1}]);
  const all = setTransition(edit, whip);
  assert.deepEqual(all.clips.map(({transition}) => transition), [undefined, whip, whip]);
  assert.equal(setTransition(all, whip), all);
  assert.equal(setTransition(edit, whip, 'a'), edit);
  assert.ok(setTransition(all, undefined).clips.every((one) => !('transition' in one)));
});

test('the nearest cut follows the playhead', () => {
  const edit = cut(clip('a'), clip('b'), clip('c', {out: 0.5}), clip('d')); // cuts at 60, 120 and 135
  assert.deepEqual([0, 60, 89, 91, 120, 128, 400].map((frame) => nearestCut(edit, frame)), [1, 1, 1, 2, 2, 3, 3]);
  assert.equal(nearestCut(cut(clip('a')), 0), -1);
  assert.equal(nearestCut(cut(), 0), -1);
});

test('a shot is looked at once it shows alone', () => {
  const edit = cut(clip('a'), clip('b', {transition: whip}), clip('c', {out: 0.2, transition: whip}));
  assert.deepEqual(['a', 'b', 'c'].map((id) => focusFrame(edit, {kind: 'clip', id})), [0, 72, 125]);
});

test('an image saved during a transition also asks about the shot under it', () => {
  const edit = cut(clip('a', {blur: [{x: 0.2, y: 0.2, w: 0, h: 0.2}]}), clip('b', {transition: whip}));
  assert.equal(maskExportQuestion(edit, 75), null);
  assert.match(maskExportQuestion(edit, 63) ?? '', /Shot 1 \(a\.mp4\), box 1/);
  assert.equal(maskExportQuestion(setTransition(edit, undefined), 63), null);
});

test('a comparison names it and shows it halfway', () => {
  const [plain, moved] = [cut(clip('a'), clip('b')), cut(clip('a'), clip('b', {transition: whip}))];
  assert.deepEqual(reviewMoments(plain, moved), [{frame: 66, label: 'Shot 2 · whip left transition'}]);
  assert.deepEqual(reviewMoments(moved, plain), [{frame: 66, label: 'Shot 2 · plain cut'}]);
  const details = (from: EditDoc, to: EditDoc) => compareVersions(from, to).flatMap(({changes}) => changes.map(({detail}) => detail));
  assert.deepEqual(details(plain, moved), ['transition from none to whip left, 0.4 s']);
  assert.deepEqual(details(moved, setTransition(moved, {type: 'dip-black', dur: 1})), ['transition from whip left, 0.4 s to dip to black, 1 s']);
});

test('Spin covers the corners of ultrawide and tall shots while preserving the standard transition', () => {
  for (let i = 0; i <= 100; i++) {
    const at = i / 100;
    const original = transitionLook('spin', at);
    for (const ratio of [9/16, 1, 4/3, 16/9]) assert.deepEqual(transitionLook('spin', at, ratio), original);
    for (const ratio of [21/9, 4, 1/4, 9/21]) {
      const {before, after} = transitionLook('spin', at, ratio);
      for (const layer of [before, after]) {
        const angle = Math.abs(layer.turn!) * Math.PI / 180;
        const corner = Math.cos(angle) + Math.max(ratio, 1/ratio) * Math.sin(angle);
        assert.ok(layer.scale! >= corner, 'no exposed corner at ' + at + ' and ratio ' + ratio);
      }
    }
  }
});
