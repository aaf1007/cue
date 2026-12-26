import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {AffectedVideo, RecordingUsage, RemovalBlocker, RemovedRecording} from '../shared/desktopRemoval.ts';
import {HttpError} from '../src/api.ts';
import {
  describeVideos, removalRequest, reviewRecording, submitRemoval, submitRestore, type RemovalClient,
} from '../src/desktop/recordingRemoval.ts';

const video = (id: string, change: Partial<AffectedVideo> = {}): AffectedVideo => ({
  id, title: 'Video ' + id, selected: true, current: false, versions: 0, named: [], chats: 0, exporting: false, unverified: [], ...change,
});
const usage = (videos: AffectedVideo[] = [], change: Partial<RecordingUsage> = {}): RecordingUsage => ({
  projectId: 'p', mediaId: 'm', filename: 'Take.mov', size: 1200, blockers: [], videos,
  detachVideoIds: videos.filter(item => item.selected).map(item => item.id), token: 'first', ...change,
});
const waiting: RemovedRecording = {mediaId: 'm', filename: 'Take.mov', size: 1200, removedAt: 1700000000000, available: true};
const lost = new TypeError('Failed to fetch');

type Replies = {
  usage?: RecordingUsage | Error;
  removed?: RemovedRecording[] | Error;
  remove?: Error;
  restore?: Error;
};
function server(replies: Replies): {client: RemovalClient; calls: string[]} {
  const calls: string[] = [];
  async function answer<T>(name: string, reply: T | Error): Promise<T> {
    calls.push(name);
    if (reply instanceof Error) throw reply;
    return reply;
  }
  return {calls, client: {
    usage: () => answer('usage', replies.usage ?? usage()),
    removed: () => answer('removed', replies.removed ?? []),
    remove: () => answer('remove', replies.remove),
    restore: () => answer('restore', replies.restore),
    revealRemoved: () => answer('reveal', undefined),
  }};
}
const {signal} = new AbortController();
const approved = {token: 'first', detachVideoIds: ['a']};
const remove = (client: RemovalClient) => submitRemoval(client, 'p', 'm', approved, signal);
const restore = (client: RemovalClient) => submitRestore(client, 'p', 'm', signal);

test('a confirmed removal sends the reviewed token and exactly the reviewed videos', () => {
  const review = usage([video('a'), video('b')]);
  assert.deepEqual(removalRequest(review, true), {token: 'first', detachVideoIds: ['a', 'b']});
});

test('a recording no video selects needs no agreement to detach', () => {
  assert.deepEqual(removalRequest(usage(), false), {token: 'first', detachVideoIds: []});
});

for (const [name, review, accepted] of [
  ['videos to detach without agreement', usage([video('a')]), false],
  ['a blocked recording', usage([video('a')], {blockers: ['in-use']}), true],
  ['a video to detach that the list doesn’t show', usage([video('a')], {detachVideoIds: ['a', 'hidden']}), true],
] as [string, RecordingUsage, boolean][]) {
  test('refuses ' + name, () => assert.equal(removalRequest(review, accepted), null));
}

test('says what each video holds, in the words of the review', () => {
  const [row] = describeVideos([video('a', {current: true, versions: 2, named: ['Final', 'Short'], chats: 1})]);
  assert.deepEqual(row.uses, [
    'Used in the current cut', 'Used in 2 automatic versions', 'Used in named cut “Final”', 'Used in named cut “Short”',
    'Used in 1 cut saved around an agent change',
  ]);
});

test('an export or an unreadable file is not reported as a use of the recording', () => {
  const [row] = describeVideos([video('a', {exporting: true, unverified: ['edit.json', '.studio/history/odd.json']})]);
  assert.deepEqual(row.uses, ['Export running', 'Can’t verify: Current cut', 'Can’t verify: .studio/history/odd.json']);
});

test('a video that only selects the recording is described as unused', () => {
  assert.deepEqual(describeVideos([video('a')])[0].uses, ['Selected, but not used in a saved cut']);
});

test('only videos that look the same are told apart by ID', () => {
  const rows = describeVideos([video('a', {title: 'Vlog'}), video('b', {title: ' vlog '}), video('c', {title: 'Other'})]);
  assert.deepEqual(rows.map(row => row.distinction), ['ID a', 'ID b', undefined]);
});

test('a review finds a recording that is already in the recovery folder', async () => {
  const {client, calls} = server({usage: new HttpError('Unknown recording.', 400), removed: [waiting]});
  assert.deepEqual(await reviewRecording(client, 'p', 'm', signal), {removed: true});
  assert.deepEqual(calls, ['usage', 'removed']);
});

for (const [name, removed] of [['is not in the recovery folder', []], ['can’t be found there either', lost]] as const) {
  test('a failed review keeps its reason when the recording ' + name, async () => {
    const {client} = server({usage: new HttpError('Unknown recording.', 400), removed: removed as RemovedRecording[] | Error});
    await assert.rejects(reviewRecording(client, 'p', 'm', signal), /Unknown recording/);
  });
}

test('an answered removal needs no further check', async () => {
  const {client, calls} = server({});
  assert.deepEqual(await remove(client), {removed: true});
  assert.deepEqual(calls, ['remove']);
});

test('a stale removal shows the new list and is never repeated', async () => {
  const fresh = usage([video('a'), video('b')], {token: 'second'});
  const {client, calls} = server({remove: new HttpError('Where this recording is used has changed.', 409), usage: fresh});
  const result = await remove(client);
  assert.deepEqual(calls, ['remove', 'usage']);
  assert.equal(result.removed, false);
  assert.equal(result.usage, fresh);
  assert.match(result.problem!, /has changed\..*not removed/);
});

test('a removal whose answer was lost is recognised in the recovery folder', async () => {
  const {client, calls} = server({remove: lost, usage: new HttpError('Unknown recording.', 400), removed: [waiting]});
  assert.deepEqual(await remove(client), {removed: true});
  assert.deepEqual(calls, ['remove', 'usage', 'removed']);
});

test('a lost answer to a removal that didn’t happen asks for a new confirmation', async () => {
  const {client, calls} = server({remove: lost, usage: usage([video('a')])});
  const result = await remove(client);
  assert.deepEqual(calls, ['remove', 'usage']);
  assert.equal(result.removed, false);
  assert.match(result.problem!, /still in the project/);
  assert.doesNotMatch(result.problem!, /Failed to fetch/);
});

test('when nothing can confirm a removal, the old offer is dropped', async () => {
  const {client, calls} = server({remove: lost, usage: lost, removed: lost});
  const result = await remove(client);
  assert.deepEqual(calls, ['remove', 'usage', 'removed']);
  assert.deepEqual([result.removed, result.usage], [false, undefined]);
  assert.match(result.problem!, /couldn’t confirm.*Check again/);
});

test('a restore is confirmed by the recovery folder’s new list', async () => {
  const {client, calls} = server({removed: []});
  assert.deepEqual(await restore(client), {restored: true, rows: []});
  assert.deepEqual(calls, ['restore', 'removed']);
});

test('a restore that worked stays a success when the list can’t be read', async () => {
  const result = await restore(server({removed: lost}).client);
  assert.deepEqual([result.restored, result.rows], [true, undefined]);
});

test('an error after a finished restore is not reported as a failure', async () => {
  const {client, calls} = server({restore: new HttpError('Cue couldn’t check or move this recording.', 500), removed: []});
  assert.deepEqual(await restore(client), {restored: true, rows: []});
  assert.deepEqual(calls, ['restore', 'removed']);
});

test('a refused restore keeps the recording listed with its reason', async () => {
  const {client, calls} = server({restore: new HttpError('Another file is already in this recording’s place.', 400), removed: [waiting]});
  const result = await restore(client);
  assert.deepEqual(calls, ['restore', 'removed']);
  assert.deepEqual([result.restored, result.rows], [false, [waiting]]);
  assert.match(result.problem!, /Another file is already/);
});

test('a restore nothing can confirm is neither a success nor a failure', async () => {
  const result = await restore(server({restore: lost, removed: lost}).client);
  assert.deepEqual([result.restored, result.rows], [false, undefined]);
  assert.match(result.problem!, /couldn’t confirm.*Check again/);
});

for (const blocker of ['in-use', 'exporting', 'protected', 'unverified', 'unavailable'] as RemovalBlocker[]) {
  test('no agreement gets past ' + blocker, () => assert.equal(removalRequest(usage([], {blockers: [blocker]}), true), null));
}
