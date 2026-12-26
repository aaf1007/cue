import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DamagedVideo, DesktopRecovery, RecoveryRequest} from '../shared/desktopLibrary.ts';
import {HttpError} from '../src/api.ts';
import {
  canOpen, describeFile, describeReport, describeRevision, repairRequest, submitRepair, type RecoveryClient,
} from '../src/desktop/recovery.ts';

const revision = {stamp: 1700000000002, kind: 'history', clips: 3, texts: 1, seconds: 64.6} as const;
const broken = (id: string, change: Partial<DamagedVideo> = {}): DamagedVideo => ({
  id, title: 'Video ' + id, files: [{path: 'edit.json', problem: 'damaged'}], action: 'restore', revision,
  masksUncertain: false, token: 'token-' + id, ...change,
});
const report = (videos: DamagedVideo[], damaged = videos.length > 0): DesktopRecovery =>
  ({projectId: 'p', videos, ...(damaged ? {damage: {message: 'Masks can’t be verified.'}} : {})});

test('a repair sends mask consent only when the video asked for it', () => {
  assert.deepEqual(repairRequest(broken('a'), false), {videoId: 'a', token: 'token-a'});
  assert.deepEqual(repairRequest(broken('a'), true), {videoId: 'a', token: 'token-a'});
  assert.deepEqual(repairRequest(broken('a', {masksUncertain: true}), true),
    {videoId: 'a', token: 'token-a', acceptUnverifiedMasks: true});
});

for (const [name, video] of Object.entries({
  'uncertain masks without consent': broken('a', {masksUncertain: true}),
  'no safe action': broken('a', {action: null}),
  'a restore without its version': broken('a', {revision: undefined}),
})) {
  test('refuses ' + name, () => assert.equal(repairRequest(video, false), null));
}

test('setting versions aside needs no revision', () => {
  assert.deepEqual(repairRequest(broken('a', {action: 'set-aside', revision: undefined}), false), {videoId: 'a', token: 'token-a'});
});

test('project damage without a repairable video is never called healthy', () => {
  const locked = describeReport(report([], true));
  assert.match(locked.heading, /can’t repair/);
  assert.match(locked.text, /backup/);
  assert.doesNotMatch(locked.heading + locked.text, /available/);
});

test('says whether the damage closes the whole project or only some videos', () => {
  assert.match(describeReport(report([broken('a')])).text, /Every video/);
  assert.match(describeReport(report([broken('a')], false)).text, /other videos/);
  assert.match(describeReport(report([])).heading, /available/);
});

test('a video opens only when nothing still blocks it', () => {
  assert.equal(canOpen(report([]), 'a'), true);
  assert.equal(canOpen(report([broken('b')], false), 'a'), true);
  assert.equal(canOpen(report([broken('a')], false), 'a'), false);
  assert.equal(canOpen(report([broken('b')]), 'a'), false);
});

test('describes a version by its kind and contents', () => {
  assert.match(describeRevision(revision).name, /^Automatic version from /);
  assert.match(describeRevision({...revision, kind: 'named'}).name, /^Named cut from /);
  assert.equal(describeRevision(revision).contents, '3 clips · 1 text · 1:05');
  assert.equal(describeRevision({...revision, clips: 1, texts: 0, seconds: 0}).contents, '1 clip · 0 texts · 0:00');
});

test('names files without hiding an unfamiliar path', () => {
  assert.equal(describeFile('edit.json'), 'Current cut');
  assert.match(describeFile('.studio/history/edit-1700000000002.json'), /^Automatic version from /);
  assert.match(describeFile('.studio/kept/cut-1700000000003.json'), /^Named cut from /);
  assert.equal(describeFile('.studio/history/edit-later.json'), '.studio/history/edit-later.json');
  assert.equal(describeFile('.studio/history/edit-99999999999999999999.json'), '.studio/history/edit-99999999999999999999.json');
});

type Reply = DesktopRecovery | Error;
function server(posted: Reply, checked: Reply = report([])): {client: RecoveryClient; calls: string[]} {
  const calls: string[] = [];
  const answer = async (name: string, reply: Reply): Promise<DesktopRecovery> => {
    calls.push(name);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return {calls, client: {repair: () => answer('repair', posted), recovery: () => answer('check', checked)}};
}
const request: RecoveryRequest = {videoId: 'a', token: 'token-a'};
const submit = (client: RecoveryClient) => submitRepair(client, 'p', request, new AbortController().signal);

test('a completed repair uses the server’s answer without another check', async () => {
  const {client, calls} = server(report([broken('b')]));
  assert.deepEqual(await submit(client), {repaired: true, report: report([broken('b')])});
  assert.deepEqual(calls, ['repair']);
});

test('a video that is still damaged after its repair is not reported as repaired', async () => {
  const result = await submit(server(report([broken('a')])).client);
  assert.equal(result.repaired, false);
  assert.match(result.problem!, /still needs/);
});

test('a stale repair checks again and asks for confirmation without repeating it', async () => {
  const fresh = report([broken('a', {token: 'fresh'})]);
  const {client, calls} = server(new HttpError('Stale', 409), fresh);
  const result = await submit(client);
  assert.deepEqual(calls, ['repair', 'check']);
  assert.equal(result.repaired, false);
  assert.equal(result.report, fresh);
  assert.match(result.problem!, /nothing was repaired.*confirm again/i);
});

for (const [name, error, expected] of [
  ['a refused repair', new HttpError('The disk is full.', 500), /The disk is full\./],
  ['a lost connection', new TypeError('Failed to fetch'), /couldn’t confirm/],
] as const) {
  test(name + ' is never repeated, and the fresh check decides what is shown', async () => {
    const {client, calls} = server(error, report([broken('a')]));
    const result = await submit(client);
    assert.deepEqual(calls, ['repair', 'check']);
    assert.equal(result.repaired, false);
    assert.match(result.problem!, expected);
    assert.doesNotMatch(result.problem!, /Failed to fetch/);
  });
}

test('a lost answer to a repair that finished is recognised', async () => {
  const result = await submit(server(new TypeError('Failed to fetch'), report([])).client);
  assert.deepEqual(result, {repaired: true, report: report([])});
});

// The server leaves a video it can't read at all out of its report, so absence alone proves nothing.
for (const [name, error, expected] of [
  ['a refused repair', new HttpError('Check permissions.', 500), /Check permissions\./],
  ['a lost connection', new TypeError('Failed to fetch'), /couldn’t confirm/],
] as const) {
  test(name + ' is not a success while the project stays closed', async () => {
    const result = await submit(server(error, report([], true)).client);
    assert.equal(result.repaired, false);
    assert.match(result.problem!, expected);
    assert.match(result.problem!, /still closed/);
  });
}

test('files that recovered by themselves are not claimed as Cue’s repair', async () => {
  const result = await submit(server(new HttpError('Stale', 409), report([])).client);
  assert.equal(result.repaired, false);
  assert.match(result.problem!, /nothing was repaired.*no longer needs repair/i);
});

test('when the check after a failure fails too, no old offer survives', async () => {
  const result = await submit(server(new HttpError('Stale', 409), new TypeError('Failed to fetch')).client);
  assert.equal(result.report, undefined);
  assert.equal(result.repaired, false);
  assert.match(result.problem!, /check again/i);
});
