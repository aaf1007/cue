// The life of a cancelled export, with work that ends only when a test says so.
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {test} from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {cancelRender, renderStatus, runRender, untilAborted, type RenderTask} from '../server/renderJobs.ts';
import type {RenderStatus} from '../shared/types.ts';

type Export = {
  id: string;
  task: RenderTask;
  stages: RenderStatus['stage'][];
  finish: (out: string) => void;
  fail: (error: Error) => void;
};

function begin(project: string): Export {
  let task!: RenderTask;
  let finish!: (out: string) => void;
  let fail!: (error: Error) => void;
  const stages: RenderStatus['stage'][] = [];
  const {started, status} = runRender(project, given => {
    task = given;
    return new Promise<string>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  }, update => {stages.push(update.stage);});
  assert.equal(started, true);
  return {id: status.id, task, stages, finish, fail};
}

test('a cancel while encoding holds the project until the work has stopped, then allows a retry', async () => {
  const first = begin('encoding');
  first.task.report(0.4);
  assert.deepEqual(cancelRender('encoding', first.id), {
    accepted: true, status: {id: first.id, progress: 0.4, stage: 'cancelling'},
  });
  assert.equal(first.task.signal.aborted, true);
  first.task.report(0.5);
  assert.equal(cancelRender('encoding', first.id).accepted, true);
  const early = runRender('encoding', () => assert.fail('Two exports of one project ran together'), () => {});
  assert.deepEqual(early, {started: false, status: {id: first.id, progress: 0.4, stage: 'cancelling'}});

  first.fail(new Error('The encoder stopped'));
  await settle();
  assert.deepEqual(cancelRender('encoding', first.id), {
    accepted: true, status: {id: first.id, progress: 0, stage: 'cancelled'},
  });
  assert.deepEqual(first.stages, ['bundling', 'rendering', 'cancelling', 'cancelled']);

  const retry = begin('encoding');
  first.task.report(0.9);
  assert.deepEqual(renderStatus('encoding'), {id: retry.id, progress: 0, stage: 'bundling'});
  retry.finish('out/retry.mp4');
  await settle();
  assert.deepEqual(renderStatus('encoding'), {id: retry.id, progress: 1, stage: 'done', out: 'out/retry.mp4'});
});

test('a cancel while bundling is prompt and leaves the shared bundle to other projects', async () => {
  let bundled!: (url: string) => void;
  const bundle = new Promise<string>(resolve => {bundled = resolve;});
  const work = ({signal}: RenderTask): Promise<string> => untilAborted(bundle, signal);
  const {status} = runRender('bundling-a', work, () => {});
  runRender('bundling-b', work, () => {});
  assert.equal(cancelRender('bundling-a', status.id).accepted, true);
  await settle();
  assert.equal(renderStatus('bundling-a')?.stage, 'cancelled');
  assert.equal(renderStatus('bundling-b')?.stage, 'bundling');

  bundled('out/b.mp4');
  await settle();
  assert.equal(renderStatus('bundling-a')?.stage, 'cancelled');
  assert.equal(renderStatus('bundling-b')?.stage, 'done');
});

test('a cancel before the wait starts still wins, and a later bundle error is handled', async () => {
  const failed = Promise.reject(new Error('The bundle failed'));
  await assert.rejects(untilAborted(failed, AbortSignal.abort()), {name: 'AbortError'});
});

test('a wait that ends by itself leaves no listener on the signal', async () => {
  const {signal} = new AbortController();
  const bundled = untilAborted(Promise.resolve('bundle'), signal);
  const failed = untilAborted(Promise.reject(new Error('The bundle failed')), signal);
  assert.equal(getEventListeners(signal, 'abort').length, 2);
  await Promise.all([
    assert.doesNotReject(bundled),
    assert.rejects(failed, {message: 'The bundle failed'}),
  ]);
  await settle();
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('a stale id cancels neither a retry nor another project', async () => {
  const old = begin('stale');
  old.fail(new Error('No space left'));
  await settle();
  const retry = begin('stale');
  const other = begin('stale-other');
  assert.deepEqual(cancelRender('stale', old.id), {accepted: false, status: renderStatus('stale')});
  assert.deepEqual(cancelRender('stale', other.id), {accepted: false, status: renderStatus('stale')});
  assert.deepEqual(cancelRender('stale-none', retry.id), {accepted: false, status: null});
  for (const running of [retry, other]) {
    assert.equal(running.task.signal.aborted, false);
    running.finish('out/kept.mp4');
  }
  await settle();
  assert.equal(renderStatus('stale')?.stage, 'done');
  assert.equal(renderStatus('stale-other')?.stage, 'done');
});

test('a cancel that lands first stops the file from being published', async () => {
  const run = begin('cancel-first');
  run.task.report(1);
  cancelRender('cancel-first', run.id);
  assert.throws(() => run.task.claimOutput(), {name: 'AbortError'});
  run.finish('out/late.mp4');
  await settle();
  assert.deepEqual(renderStatus('cancel-first'), {id: run.id, progress: 0, stage: 'cancelled'});
});

test('a cancel after the file is claimed is refused, so the export ends as done or as its own error', async () => {
  const saved = begin('claimed');
  const unsaved = begin('claimed-error');
  for (const [project, run] of [['claimed', saved], ['claimed-error', unsaved]] as const) {
    run.task.claimOutput();
    assert.deepEqual(cancelRender(project, run.id), {
      accepted: false, status: {id: run.id, progress: 1, stage: 'finishing'},
    });
    run.task.report(0.8);
    assert.equal(run.task.signal.aborted, false);
  }
  saved.finish('out/saved.mp4');
  unsaved.fail(new Error('Could not move the file'));
  await settle();
  assert.deepEqual(saved.stages, ['bundling', 'finishing', 'done']);
  assert.deepEqual(unsaved.stages, ['bundling', 'finishing', 'error']);
  assert.equal(cancelRender('claimed', saved.id).accepted, false);
  assert.equal(cancelRender('claimed-error', unsaved.id).accepted, false);
  assert.equal(renderStatus('claimed')?.stage, 'done');
  assert.equal(renderStatus('claimed-error')?.stage, 'error');
});
