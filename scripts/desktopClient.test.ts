import assert from 'node:assert/strict';
import {test} from 'node:test';
import {desktopApi} from '../src/desktop/api.ts';
import type {DesktopRequest} from '../shared/desktopAgent.ts';

const request: DesktopRequest = {
  project: 'project', conversation: 'test-chat', turn: 'test-turn', base: 'saved', selection: null,
  policy: 'Review', model: 'claude-opus-5-6', message: 'Look at the first take', history: [],
  sharing: {frames: true, transcript: false, details: false, history: false, notes: false},
};

test('the project selector uses the project ID, preserves file names and never posts file content as JSON', async t => {
  const file = new File(['test footage'], 'Hello & café.mp4');
  const ctl = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/project/p%20one/import?scope=project&name=Hello%20%26%20caf%C3%A9.mp4');
    assert.equal(init.method, 'POST');
    assert.equal(init.body, file);
    assert.equal(init.signal, ctl.signal);
    return Response.json({mediaId: 'm', src: 'raw/test.mp4'});
  });
  assert.equal((await desktopApi.importMedia('p one', file, ctl.signal)).mediaId, 'm');
});

test('reading available words never requests transcription and cancelling survives the transport', async t => {
  const ctl = new AbortController();
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.signal, ctl.signal);
    calls.push(init.method + ' ' + url);
    return Response.json({words: []});
  });
  assert.deepEqual(await desktopApi.transcript('p', 'm', {action:'cached', signal:ctl.signal}), []);
  await desktopApi.transcript('p', 'm', {action:'transcribe', signal:ctl.signal});
  assert.deepEqual(calls, ['GET /api/desktop/projects/p/media/m/words', 'POST /api/desktop/projects/p/media/m/words']);
});

test('an explicit protected word lookup posts only the chosen action, separately from ordinary transcript requests', async t => {
  const {signal} = new AbortController();
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.signal, signal);
    assert.equal(init.method, 'POST');
    assert.equal(url, '/api/desktop/projects/p%201/media/m%202/local-words');
    calls.push(String(init.body));
    return Response.json({words: [{from:0, to:1, text:'one'}]});
  });
  for (const action of ['cached','transcribe'] as const) {
    const result = await desktopApi.localWords('p 1','m 2',{action,signal});
    assert.equal(result[0].text, 'one');
  }
  assert.deepEqual(calls,['{"action":"cached"}','{"action":"transcribe"}']);
});

test('a failed create carries the original actionable error to the draft', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({error: 'Recording moved'}, {status: 409}));
  await assert.rejects(desktopApi.createVideo({projectId: 'p', title: 'My cut', mediaIds: ['m']}), /Recording moved/);
});

test('approving or revoking a preview can only reference its immutable request ID', async t => {
  const ctl = new AbortController();
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([init.method, url, init.body, init.signal]);
    return Response.json({ok:true});
  });
  await assert.rejects(desktopApi.send('one/two'), /sharing/i);
  await assert.rejects(desktopApi.prepare(request), /sharing/i);
  await desktopApi.setSharing({allowFrames: false, allowTranscript: false});
  await desktopApi.send('one/two', ctl.signal);
  await desktopApi.revoke('one/two');
  assert.deepEqual(calls, [
    ['POST', '/api/desktop/sharing', '{"allowFrames":false,"allowTranscript":false}', undefined],
    ['POST', '/api/desktop/requests/one%2Ftwo/send', undefined, ctl.signal],
    ['DELETE', '/api/desktop/requests/one%2Ftwo', undefined, undefined],
  ]);
});

test('a grant and revocation arrive in order, with no preview or send using the old choice', async t => {
  const calls: unknown[] = [];
  let acknowledge!: (value: Response) => void;
  let received!: () => void;
  const first = new Promise<Response>(resolve => {acknowledge = resolve;});
  const started = new Promise<void>(resolve => {received = resolve;});
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([init.method, url, JSON.parse(String(init.body ?? 'null'))]);
    if (calls.length === 1) {
      received();
      return first;
    }
    return Response.json({ok:true});
  });
  const granted = {allowFrames:true, allowTranscript:false, other:'private'};
  const ready = desktopApi.setSharing(granted);
  await started;
  const drawing = desktopApi.prepare(request);
  const send = desktopApi.send('stale-turn');
  const revoked = desktopApi.setSharing({allowFrames:false, allowTranscript:false});
  await desktopApi.revoke('stale-turn');
  assert.equal(calls.length, 2);
  acknowledge(Response.json({ok:true}));
  await Promise.all([ready, revoked, assert.rejects(drawing, /sharing/i), assert.rejects(send, /sharing/i)]);
  assert.deepEqual(calls, [
    ['POST', '/api/desktop/sharing', {allowFrames:true, allowTranscript:false}],
    ['DELETE', '/api/desktop/requests/stale-turn', null],
    ['POST', '/api/desktop/sharing', {allowFrames:false, allowTranscript:false}],
  ]);
});

test('an unconfirmed change blocks sending, a later successful sync permits fresh requests', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ok: calls.length > 1});
  });
  const choices = {allowFrames:true, allowTranscript:false};
  await assert.rejects(desktopApi.setSharing(choices), /sharing/i);
  await assert.rejects(desktopApi.send('pending'), /sharing/i);
  await desktopApi.setSharing(choices);
  await desktopApi.prepare(request);
  assert.deepEqual(calls, ['/api/desktop/sharing', '/api/desktop/sharing', '/api/desktop/requests']);
});
