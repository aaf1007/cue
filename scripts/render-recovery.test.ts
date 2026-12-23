// The second chance of an export whose renderer page never opened, with attempts that end only when a test says so.
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {test} from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {cancelRender, renderStatus, runRender} from '../server/renderJobs.ts';
import {isStartupError, withStartupRetry, type RenderAttempt} from '../server/renderRecovery.ts';
import type {RenderStatus} from '../shared/types.ts';

const NO_RESPONSE = 'Visited "http://localhost:3000/index.html" but got no response.';
const REFUSED = 'net::ERR_CONNECTION_REFUSED at http://localhost:3001/index.html';

type Attempt = RenderAttempt & {finish: (out: string) => void; fail: (message: string) => void};
type Export = {id: string; signal: AbortSignal; attempts: Attempt[]; updates: RenderStatus[]};

function begin(project: string): Export {
  let signal!: AbortSignal;
  const attempts: Attempt[] = [];
  const updates: RenderStatus[] = [];
  const {status} = runRender(project, task => {
    signal = task.signal;
    return withStartupRetry(task, attempt => new Promise<string>((resolve, reject) => {
      attempts.push({...attempt, finish: resolve, fail: message => reject(new Error(message))});
    }));
  }, update => {updates.push(update);});
  return {id: status.id, signal, attempts, updates};
}

test('only an unanswered visit to the local bundle index counts as a startup error', () => {
  for (const message of [NO_RESPONSE, REFUSED]) assert.equal(isStartupError(new Error(message)), true, message);
  for (const message of [
    'Visited "https://example.com/index.html" but got no response.',
    'Visited "http://localhost.example.com:3000/index.html" but got no response.',
    'Visited "http://localhost:3000/media/demo/raw/clip.mp4" but got no response.',
    'net::ERR_CONNECTION_REFUSED at http://192.168.1.4:3001/index.html',
    'net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4317/media/demo/raw/clip.mp4',
    'net::ERR_CONNECTION_REFUSED at http://localhost:3001/index.html?clip=1',
    'net::ERR_ABORTED at http://localhost:3001/index.html',
    `Could not load the clip: ${REFUSED}`,
    `${NO_RESPONSE}\nThe clip is missing.`,
    'renderMedia() got cancelled',
  ]) assert.equal(isStartupError(new Error(message)), false, message);
  assert.equal(isStartupError(NO_RESPONSE), false);
});

test('an export whose page never opened starts over as the same job, with one page', async () => {
  for (const [project, message] of [['no-response', NO_RESPONSE], ['refused', REFUSED]] as const) {
    const {id, attempts, updates} = begin(project);
    attempts[0].report(0, 0);
    attempts[0].fail(message);
    await settle();
    assert.deepEqual(attempts.map(attempt => attempt.concurrency), [undefined, 1]);

    attempts[1].report(0.5, 15);
    attempts[1].claimOutput();
    attempts[1].finish('out/recovered.mp4');
    await settle();
    assert.deepEqual(updates, [
      {id, progress: 0, stage: 'bundling'},
      {id, progress: 0, stage: 'rendering'},
      {id, progress: 0.5, stage: 'rendering'},
      {id, progress: 1, stage: 'finishing'},
      {id, progress: 1, stage: 'done', out: 'out/recovered.mp4'},
    ]);
  }
});

test('a second startup error ends the export', async () => {
  const {id, attempts} = begin('twice');
  attempts[0].fail(NO_RESPONSE);
  await settle();
  attempts[1].fail(REFUSED);
  await settle();
  assert.equal(attempts.length, 2);
  assert.deepEqual(renderStatus('twice'), {id, progress: 0, stage: 'error', error: REFUSED});
});

test('another error, a rendered frame or a claimed file rules out a second attempt', async () => {
  const cases: [string, string, (first: Attempt) => void][] = [
    ['unrelated', 'The clip is missing', () => {}],
    // The first frames of a long video still round to no progress.
    ['first-frame', NO_RESPONSE, first => first.report(0, 1)],
    ['progress', REFUSED, first => first.report(0.01, 0)],
    ['publishing', NO_RESPONSE, first => first.claimOutput()],
  ];
  for (const [project, message, before] of cases) {
    const {id, attempts} = begin(project);
    before(attempts[0]);
    attempts[0].fail(message);
    await settle();
    assert.equal(attempts.length, 1, project);
    assert.deepEqual(renderStatus(project), {id, progress: 0, stage: 'error', error: message});
  }
});

test('late progress of the failed attempt does not reach the second one', async () => {
  const {id, attempts} = begin('late');
  attempts[0].fail(NO_RESPONSE);
  await settle();
  attempts[1].report(0, 0);
  attempts[0].report(0.9, 27);
  assert.deepEqual(renderStatus('late'), {id, progress: 0, stage: 'rendering'});
  attempts[1].finish('out/late.mp4');
  await settle();
  assert.equal(renderStatus('late')?.stage, 'done');
});

test('a cancel wins over a startup error of either attempt', async () => {
  const early = begin('cancel-first-attempt');
  cancelRender('cancel-first-attempt', early.id);
  assert.equal(early.attempts[0].signal.aborted, true);
  early.attempts[0].fail(NO_RESPONSE);
  await settle();
  assert.equal(early.attempts.length, 1);
  assert.equal(renderStatus('cancel-first-attempt')?.stage, 'cancelled');

  const late = begin('cancel-second-attempt');
  late.attempts[0].fail(NO_RESPONSE);
  await settle();
  assert.equal(cancelRender('cancel-second-attempt', late.id).accepted, true);
  assert.deepEqual(late.attempts.map(attempt => attempt.signal.aborted), [false, true]);
  assert.throws(() => late.attempts[1].claimOutput(), {name: 'AbortError'});
  late.attempts[1].fail(REFUSED);
  await settle();
  assert.equal(late.attempts.length, 2);
  assert.equal(renderStatus('cancel-second-attempt')?.stage, 'cancelled');
});

test('a cancel before the first attempt starts nothing', async () => {
  const task = {signal: AbortSignal.abort(), report: () => {}, claimOutput: () => {}};
  await assert.rejects(withStartupRetry(task, () => assert.fail('A cancelled export was rendered')), {name: 'AbortError'});
});

test('each attempt takes its listener off the job when it ends', async () => {
  const {signal, attempts} = begin('listeners');
  assert.equal(getEventListeners(signal, 'abort').length, 1);
  attempts[0].fail(NO_RESPONSE);
  await settle();
  assert.equal(attempts.length, 2);
  assert.equal(getEventListeners(signal, 'abort').length, 1);
  attempts[1].finish('out/listeners.mp4');
  await settle();
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});
