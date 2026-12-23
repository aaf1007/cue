import assert from 'node:assert/strict';
import test from 'node:test';
import {planEdit} from '../server/assistantPlan.ts';
import {validate} from '../server/validate.ts';
import {addComment, commentFrame, commentsInOrder, openComments, patchComment, readComment, removeComment} from '../shared/comments.ts';
import {deleteClip, duplicateClip, normalizeEdit, orderEdit, splitClip} from '../shared/texts.ts';
import {emptyEdit, type Comment, type EditDoc} from '../shared/types.ts';
import {editChanges} from '../src/util.ts';
import {compareVersions} from '../src/versionCompare.ts';

// Two shots: frames 0 to 60 and 60 to 120.
const cut = (...comments: Comment[]): EditDoc => ({...emptyEdit(), texts: [], clips: [{id: 'a', src: 'raw/a.mp4', in: 0, out: 2}, {id: 'b', src: 'raw/b.mp4', in: 0, out: 2}], ...(comments.length ? {comments} : {})});
const note = (id: string, extra: Partial<Comment> = {}): Comment => ({id, text: 'longer', clip: 'a', ...extra});

test('a new one is on the moment it was made at, stuck to the clip there', () => {
  const edit = addComment(cut(), 'n', {text: 'here', x: 0.5, y: 0.25}, 75);
  assert.deepEqual(edit.comments, [{id: 'n', clip: 'b', start: 0.5, x: 0.5, y: 0.25, text: 'here'}]);
  assert.equal(commentFrame(edit, edit.comments![0]), 75);
  assert.equal(commentFrame({...edit, clips: edit.clips.toReversed()}, edit.comments![0]), 15, 'it goes with its clip');
  assert.equal(addComment(cut(), 'n', {text: 'past the end'}, 900).comments![0].clip, 'b');
});

test('each is where the video shows it, and the list goes in the order of the video', () => {
  const edit = cut(note('free', {clip: undefined, start: 3}), note('lost', {clip: 'gone'}), note('trimmed', {start: 9}), note('first'));
  assert.deepEqual(commentsInOrder(edit).map(({comment, frame}) => [comment.id, frame]), [['first', 0], ['trimmed', 59], ['free', 90], ['lost', null]]);
});

test('an edit to a clip keeps its comments where they belong', () => {
  const edit = cut(note('early', {start: 0.5}), note('late', {start: 1.5}), note('other', {clip: 'b'}));
  const split = splitClip(edit, 'a', 30, 'half', () => 't');
  assert.deepEqual(split.comments!.map(({id, clip, start}) => [id, clip, start]), [['early', 'a', 0.5], ['late', 'half', 0.5], ['other', 'b', undefined]]);
  assert.deepEqual(split.comments!.map((one) => commentFrame(split, one)), edit.comments!.map((one) => commentFrame(edit, one)));
  assert.equal(duplicateClip(edit, 'a', 'twin', () => 't').comments!.length, 3, 'a copy starts without any');
  assert.deepEqual(deleteClip(edit, 'a').comments!.map(({id}) => id), ['other']);
  assert.ok(!('comments' in deleteClip(cut(note('only')), 'a')), 'without comments there is no list');
});

test('they are resolved, changed and removed', () => {
  const edit = cut(note('a1'), note('a2', {done: true}));
  assert.deepEqual(openComments(edit).map(({id}) => id), ['a1']);
  const done = patchComment(edit, 'a1', {done: true});
  assert.deepEqual(openComments(done), []);
  assert.deepEqual(patchComment(done, 'a1', {done: undefined}).comments![0], note('a1'));
  assert.ok(!('comments' in removeComment(removeComment(edit, 'a1'), 'a2')));
});

test('ones written by hand are read as far as they can be', () => {
  const fine = cut(note('n', {start: 1, x: 0.2, y: 0.3, done: true}));
  assert.equal(normalizeEdit(fine).edit, fine);
  assert.doesNotThrow(() => validate(fine));
  assert.deepEqual(orderEdit(fine).comments, fine.comments);
  const read = (comments: unknown) => normalizeEdit({...cut(), comments});
  assert.deepEqual(read([{text: 'a', start: '0.5', x: 3, y: 0.2, done: 'yes', clip: 'a'}, {text: 'b', id: 'x'}, {text: 'c', id: 'x'}, {id: 'none'}, 'words']).edit.comments, [
    {id: 'comment-1', clip: 'a', start: 0.5, done: true, text: 'a'}, {text: 'b', id: 'x'}, {id: 'x-2', text: 'c'},
  ]);
  assert.equal(read([{text: 'a', id: 'a', start: -1}]).warnings.length, 1);
  assert.ok(!('comments' in read('none').edit) && !('comments' in read([]).edit));
  assert.equal(readComment({id: 'n'}), undefined);
  for (const wrong of ['none', [{id: 'a'}], [{text: 'a'}], [{id: 'a', text: 'a', start: -1}], [{id: 'a', text: 'a', x: 0.5}], [null]]) assert.throws(() => validate({...cut(), comments: wrong} as EditDoc), /bad comments/, JSON.stringify(wrong));
  const numbered = normalizeEdit({...cut(note('n', {clip: 7 as never})), clips: [{id: 7, src: 'raw/a.mp4', in: 0, out: 1}]}).edit;
  assert.equal(numbered.comments![0].clip, '7');
});

test('the assistant resolves the ones it did and can leave one', () => {
  const media = ['a', 'b'].map((id) => ({src: `raw/${id}.mp4`, duration: 2})) as never;
  const plan = (before: EditDoc, ...operations: unknown[]) => planEdit({before, operations, selection: {kind: 'clip', id: 'a'}, policy: 'Hybrid', media});
  const edit = cut(note('n'));
  const did = plan(edit, {op: 'clip', id: 'a', set: {muted: true}}, {op: 'comment', id: 'n', set: {done: true}})!;
  assert.equal(did.after.comments![0].done, true);
  assert.deepEqual(did.changes.at(-1), 'Resolve comment “longer”');
  assert.equal(did.automatic, plan(edit, {op: 'clip', id: 'a', set: {muted: true}})!.automatic, 'resolving one asks for no review of its own');
  const left = plan(edit, {op: 'addComment', id: 'new', set: {text: 'cut here?', clip: 'b', start: 0.5}})!;
  assert.deepEqual(left.after.comments![1], {id: 'new', clip: 'b', start: 0.5, text: 'cut here?'});
  for (const wrong of [
    {op: 'comment', id: 'nope', set: {done: true}}, {op: 'comment', id: 'n', set: {text: 'rewritten'}}, {op: 'comment', id: 'n', set: {done: 'yes'}}, {op: 'addComment', id: 'n', set: {text: 'x'}},
    {op: 'addComment', id: 'a', set: {text: 'x'}}, {op: 'addComment', id: 'q', set: {text: ' '}}, {op: 'addComment', id: 'q', set: {text: 'x', clip: 'gone'}}, {op: 'addComment', id: 'q', set: {text: 'x', x: 0.5}},
  ]) assert.throws(() => plan(edit, wrong), JSON.stringify(wrong));
});

test('versions and changes on disk name them', () => {
  const [from, to] = [cut(note('n')), cut(note('n', {done: true}), note('m', {text: 'new one', clip: 'b'}))];
  assert.deepEqual(editChanges(from, to), ['n', 'm']);
  assert.deepEqual(compareVersions(from, to).map(({title, changes}) => [title, changes.map(({label, detail, jump}) => [label, detail, jump?.frame])]), [
    ['Add 1 comment', [['Comment · “new one”', '', 60]]], ['Change 1 comment', [['Comment · “longer”', 'state from open to resolved', 0]]],
  ]);
});
