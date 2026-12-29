import assert from 'node:assert/strict';
import test from 'node:test';
import {deleteClip, splitClip} from '../shared/texts.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import {draftComment, draftRequest, saveDraft, spotIn} from '../src/commentDraft.ts';

// Two shots: frames 0 to 60 and 60 to 120.
const cut: EditDoc = {...emptyEdit(), texts: [], clips: [{id: 'a', src: 'raw/private-name.mp4', in: 0, out: 2}, {id: 'b', src: 'raw/b.mp4', in: 0, out: 2}]};
const spot = {x: 0.25, y: 0.75};

test('a press is a place of the picture, never outside it', () => {
  const box = {left: 100, top: 50, width: 200, height: 400};
  assert.deepEqual(spotIn(box, {clientX: 150, clientY: 350}), spot);
  assert.deepEqual(spotIn(box, {clientX: 99, clientY: 451}), {x: 0, y: 1});
});

test('a draft is saved where it was started, wherever its clip went while it was typed', () => {
  const draft = draftComment(cut, 'n', spot, 75);
  assert.equal(cut.comments, undefined, 'nothing is in the edit before it is saved');
  const saved = {id: 'n', clip: 'b', start: 0.5, ...spot, text: 'longer'};
  assert.deepEqual(saveDraft(cut, draft, 'longer')!.comments, [saved]);
  assert.deepEqual(saveDraft({...cut, clips: cut.clips.toReversed()}, draft, 'longer')!.comments, [saved]);
  assert.deepEqual(saveDraft(splitClip(cut, 'a', 30, 'half', () => 't'), draft, 'longer')!.comments, [saved]);
  assert.equal(saveDraft(deleteClip(cut, 'b'), draft, 'longer'), null, 'and never on another shot');
});

test('the assistant is told the words, the time and the place, and no file', () => {
  const draft = draftComment(cut, 'n', spot, 15);
  const message = draftRequest(cut, draft, 'Let this shot breathe')!;
  assert.equal(message, 'Let this shot breathe\n\nAt 0.5 s into the cut, 0.5 s into the selected shot, at x 0.25, y 0.75 of the picture (0 to 1 from its top left).');
  assert.doesNotMatch(message, /private-name/);
  assert.match(draftRequest({...cut, clips: cut.clips.toReversed()}, draft, 'x')!, /At 2\.5 s into the cut, 0\.5 s into the selected shot/);
  assert.equal(draftRequest(deleteClip(cut, 'a'), draft, 'x'), null);
});
