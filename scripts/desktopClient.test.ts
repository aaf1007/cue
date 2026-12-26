import assert from 'node:assert/strict';
import {test} from 'node:test';
import {desktopApi} from '../src/desktop/api.ts';

test('the project selector uses the project ID, preserves file names and never posts file content as JSON', async t => {
  const file = new File(['test footage'], 'Hello & café.mp4');
  const ctl = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/project/p%20one/import?name=Hello%20%26%20caf%C3%A9.mp4');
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
  assert.deepEqual(await desktopApi.transcript('p', 'm', false, ctl.signal), []);
  await desktopApi.transcript('p', 'm', true, ctl.signal);
  assert.deepEqual(calls, ['GET /api/desktop/projects/p/media/m/words', 'POST /api/desktop/projects/p/media/m/words']);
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
  await desktopApi.send('one/two', ctl.signal);
  await desktopApi.revoke('one/two');
  assert.deepEqual(calls, [
    ['POST', '/api/desktop/requests/one%2Ftwo/send', undefined, ctl.signal],
    ['DELETE', '/api/desktop/requests/one%2Ftwo', undefined, undefined],
  ]);
});
