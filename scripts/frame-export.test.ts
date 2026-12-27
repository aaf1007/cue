// The frame export route on a temp library, with the drawing itself (Chrome, Remotion) replaced.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import express from 'express';
import type {DrawFrame} from '../server/frameExport.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-frame-'));
process.env.STUDIO_REPO = root;
const {editHash} = await import('../server/chat.ts');
const {registerFrameExport} = await import('../server/frameExport.ts');

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const drawPng: DrawFrame = async () => png;
let draw: DrawFrame = drawPng;
const app = express();
app.use(express.json());
registerFrameExport(app, (...args) => draw(...args));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.close();
  server.closeAllConnections();
  await rm(root, {recursive: true, force: true});
});

async function save(project: string, edit: EditDoc): Promise<string> {
  const text = JSON.stringify(edit);
  await mkdir(path.join(root, 'videos', project), {recursive: true});
  await writeFile(path.join(root, 'videos', project, 'edit.json'), text);
  return editHash(text);
}
const ask = (project: string, base: string, frame: unknown, signal?: AbortSignal): Promise<Response> =>
  fetch(`${origin}/api/project/${project}/frame`, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Base-Hash': base}, body: JSON.stringify({frame}), signal,
  });

const cut: EditDoc = {...emptyEdit(), clips: [{id: 'a', src: 'raw/one.mp4', in: 0, out: 2}]}; // frames 0 to 59
const base = await save('cut', cut);

test('the last frame of the saved cut comes back as a PNG and leaves no file in the project', async () => {
  const drawn: unknown[] = [];
  draw = async (project, edit, frame) => {
    drawn.push({project, edit, frame});
    return png;
  };
  const response = await ask('cut', base, 59);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.deepEqual(drawn, [{project: 'cut', edit: cut, frame: 59}]);
  assert.deepEqual(await readdir(path.join(root, 'videos', 'cut')), ['edit.json']);
});

test('cover frames omit timeline text without affecting normal stills or the saved cut', async () => {
  const original:EditDoc = {...cut,texts:[{id:'head',kind:'title',text:'Already on the video'}]};
  const hash = await save('cover',original);
  const draws:EditDoc[] = [];
  draw = async (_project,edit) => { draws.push(edit); return png; };
  const cover = await fetch(origin + '/api/project/cover/frame', {
    method:'POST', headers:{'Content-Type':'application/json','X-Base-Hash':hash},body:JSON.stringify({frame:0,withoutText:true}),
  });
  assert.equal(cover.status,200);
  assert.equal((await ask('cover',hash,0)).status,200);
  assert.deepEqual(draws[0].texts,[]);
  assert.deepEqual(draws[1].texts,original.texts);
});

test('invalid frames, stale cuts and empty or unknown projects are refused before drawing', async () => {
  let draws = 0;
  draw = async () => {
    draws++;
    return png;
  };
  const empty = await save('empty', emptyEdit());
  const refusals: [string, string, unknown, number][] = [
    ...[-1, 60, 1.5, '12', null, undefined].map((frame): [string, string, unknown, number] => ['cut', base, frame, 400]),
    ['cut', 'older', 0, 409],
    ['cut', '', 0, 409],
    ['empty', empty, 0, 400],
    ['unknown', '', 0, 404],
    ['.state', '', 0, 400],
  ];
  for (const [project, hash, frame, status] of refusals) {
    const response = await ask(project, hash, frame);
    assert.equal(response.status, status, `${project} ${String(frame)}`);
    assert.ok(((await response.json()) as {error: string}).error);
  }
  assert.equal(draws, 0);
});

test('one frame at a time, and a failed or abandoned one makes room for the next', {timeout: 10_000}, async t => {
  const log = t.mock.method(console, 'error', () => {});
  let fail: (error: Error) => void = () => {};
  const failing = new Promise<void>(started => {
    draw = () => new Promise((_resolve, reject) => {
      fail = reject;
      started();
    });
  });
  const first = ask('cut', base, 0);
  await failing;
  assert.equal((await ask('cut', base, 0)).status, 429);
  fail(new Error('Chrome closed'));
  assert.equal((await first).status, 500);

  const leave = new AbortController();
  const waiting = new Promise<void>(started => {
    draw = (_project, _edit, _frame, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once: true});
      started();
    });
  });
  const abandoned = ask('cut', base, 0, leave.signal);
  await waiting;
  leave.abort();
  await assert.rejects(abandoned);
  draw = drawPng;
  let next = await ask('cut', base, 0);
  while (next.status === 429) {
    await delay(10); // the server hears of the closed connection a moment later
    next = await ask('cut', base, 0);
  }
  assert.equal(next.status, 200);
  assert.equal(log.mock.callCount(), 1); // the failure, not the abandoned one
});
