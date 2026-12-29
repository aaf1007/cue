import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {link, mkdir, mkdtemp, symlink, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import express from 'express';
import {editorURL, proxyRequest, type Backend} from '../desktop/proxy.ts';

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cue-transfer-')));
after(() => rm(root, {recursive:true, force:true}));
process.env.CUE_DESKTOP_ROOT = path.join(root, 'app');
process.env.STUDIO_REPO = path.join(root, 'library');
process.env.STUDIO_STATE = path.join(root, 'state');
const {registerDesktopTransfer} = await import('../server/desktopTransfer.ts');
const {desktopHost} = await import('../server/desktop.ts');
const {initializeDesktopLibrary, desktopLibrary} = await import('../server/desktopLibrary.ts');
const {VIDEOS} = await import('../server/paths.ts');
const source = path.join(root, 'Interview');
const edit = JSON.stringify({version:2, width:1080, height:1920, fps:30, clips:[], texts:[], future:42});
await mkdir(source);
await mkdir(VIDEOS, {recursive:true});
await writeFile(path.join(source, 'edit.json'), edit);
await initializeDesktopLibrary();

class FakePort extends EventEmitter {
  postMessage(data:unknown): void { this.emit('out', data); }
}
const port = new FakePort();
Object.defineProperty(process, 'parentPort', {value:port, configurable:true});
const app = express();
const ready = desktopHost(app);
app.use(express.json());
app.use((_req, res, next) => {
  res.once('close', () => port.emit('disconnected'));
  next();
});
const prepared: string[] = [];
registerDesktopTransfer(app, id => {prepared.push(id);});
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
const announced = once(port, 'out');
ready(server);
const [backend] = await announced as [Backend];
const endpoint = 'api/desktop/import';
function request(body:unknown = {}, suffix = '', signal?:AbortSignal): Promise<Response> {
  return proxyRequest(new Request(editorURL + endpoint + suffix, {
    method:'POST', body:JSON.stringify(body), signal, headers:{'content-type':'application/json'},
  }), backend);
}
function reply(data:unknown): void {
  port.emit('message', {data});
}
async function choose(signal?:AbortSignal) {
  const message = once(port, 'out', {signal:AbortSignal.timeout(2000)});
  const response = request({}, '', signal);
  const [prompt] = await message;
  assert.deepEqual(prompt, {type:'choose-browser-project', id:prompt.id});
  assert.match(prompt.id, /^[a-f0-9-]{36}$/);
  return {response, selection:{type:'browser-project', id:prompt.id, directory:source}};
}

test('only the authenticated, empty JSON request can prompt for a folder', async t => {
  const sent = t.mock.method(port, 'postMessage');
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/' + endpoint;
  assert.equal((await fetch(url, {method:'POST', headers:{'content-type':'application/json'}, body:'{}'})).status, 403);
  for (const body of [{directory:source}, {id:'from-client'}, {__protoKey:1}, [], [source]]) {
    assert.equal((await request(body)).status, 400);
  }
  assert.equal((await request({}, '?directory=foo')).status, 400);
  assert.equal((await proxyRequest(new Request(editorURL + endpoint, {method:'POST', body:'{}'}), backend)).status, 400);
  assert.equal(sent.mock.callCount(), 0);
});

test('only one prompt can run, with a single matching reply and no replay after cancel', async () => {
  const first = await choose();
  reply({...first.selection, id:'stale'});
  assert.equal((await request()).status, 409);
  reply({...first.selection, directory:null});
  assert.deepEqual(await (await first.response).json(), {cancelled:true});
  const second = await choose();
  assert.notEqual(first.selection.id, second.selection.id);
  reply(first.selection);
  reply({...second.selection, directory:'relative'});
  assert.equal((await second.response).status, 503);
  assert.equal((await desktopLibrary()).projects.length, 0);
});

test('a lost requester releases the prompt and discards any late selection', async () => {
  const controller = new AbortController();
  const lost = await choose(controller.signal);
  const closed = once(port, 'disconnected', {signal:AbortSignal.timeout(2000)});
  controller.abort();
  await Promise.all([lost.response, closed]);
  const next = await choose();
  reply(lost.selection);
  reply({...next.selection, directory:null});
  assert.deepEqual(await (await next.response).json(), {cancelled:true});
  assert.equal((await desktopLibrary()).projects.length, 0);
});

test('a chooser timeout drops the pending request and ignores the late folder', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const pending = await choose();
  t.mock.timers.tick(10 * 60_000);
  reply(pending.selection);
  assert.equal((await pending.response).status, 408);
  assert.equal((await desktopLibrary()).projects.length, 0);
});

test('verification failure returns an actionable error without leaking the folder or switching', async () => {
  const pending = await choose();
  const events: unknown[] = [];
  const record = (data: unknown): void => { events.push(data); };
  port.on('out', record);
  reply({...pending.selection, directory:root});
  const response = await pending.response;
  port.off('out', record);
  assert.deepEqual(events, [{importing: true}, {importing: false}]);
  assert.equal(response.status, 422);
  const {error} = await response.json();
  assert.match(error, /project/i);
  assert.ok(!error.includes(root));
  assert.equal((await desktopLibrary()).projects.length, 0);
});

test('the selected folder becomes one verified independent video, returning only IDs and counts', async () => {
  const pending = await choose();
  const events: unknown[] = [];
  const record = (data: unknown): void => { events.push(data); };
  port.on('out', record);
  reply(pending.selection);
  reply(pending.selection);
  const response = await pending.response;
  port.off('out', record);
  assert.deepEqual(events, [{importing: true}, {importing: false}]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  const {videos} = await desktopLibrary();
  assert.equal(videos.length, 1);
  assert.deepEqual(result, {projectId:videos[0].projectId, videoId:videos[0].id, media:0, comments:0, versions:0, keptCuts:0, exports:0, warnings:[]});
  assert.deepEqual(prepared, [result.videoId], 'Only a successful import should start preview preparation');
  assert.equal(await readFile(path.join(VIDEOS, result.videoId, 'edit.json'), 'utf8'), edit);
  assert.equal(await readFile(path.join(source, 'edit.json'), 'utf8'), edit);
});

function folderRequest(body: unknown = {}, suffix = ''): Promise<Response> {
  return proxyRequest(new Request(editorURL + 'api/desktop/skills/folder' + suffix, {
    method:'POST', body:JSON.stringify(body), headers:{'content-type':'application/json'},
  }), backend);
}

async function skillFolder(directory: string | null): Promise<Response> {
  const message = once(port, 'out', {signal:AbortSignal.timeout(2000)});
  const response = folderRequest();
  const [prompt] = await message;
  assert.deepEqual(prompt, {type:'choose-skill-folder', id:prompt.id});
  assert.match(prompt.id, /^[a-f0-9-]{36}$/);
  reply({type:'browser-project', id:'wrong', directory:root});
  assert.equal((await request()).status, 409);
  reply({type:'browser-project', id:prompt.id, directory});
  return response;
}

test('a native folder choice previews only referenced guidance, without disclosing paths or installing', async () => {
  const folder = path.join(root, 'Daylight');
  await mkdir(folder);
  await writeFile(path.join(folder, 'SKILL.md'), '---\nname: Daylight\ndescription: Watch daylight\n---\nSee [tips](tips.md)');
  await writeFile(path.join(folder, 'tips.md'), 'Watch the light.');
  await writeFile(path.join(folder, 'private.md'), 'x'.repeat(200_000));
  assert.equal((await folderRequest({directory:folder})).status, 400);
  assert.equal((await folderRequest({}, '?path=anything')).status, 400);
  assert.deepEqual(await (await skillFolder(null)).json(), {cancelled:true});
  const response = await skillFolder(folder);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const review = await response.json();
  assert.match(review.token, /^[a-f0-9-]{36}$/);
  assert.equal(review.skill.source, 'Local folder · Daylight');
  assert.match(review.skill.instructions, /Watch the light/);
  assert.deepEqual(review.skill.omitted, ['private.md']);
  assert.equal(JSON.stringify(review).includes(root), false);
  assert.deepEqual(await (await proxyRequest(new Request(editorURL + 'api/desktop/skills'), backend)).json(), []);
});

test('the native chooser refuses symlinks, hard links, and the global skill directory', async () => {
  const secret = path.join(root, 'secret');
  await writeFile(secret, 'secret content');
  for (const name of ['symbolic', 'hard', 'linked-root', '.agents/skills/skill']) {
    const folder = path.join(root, name);
    if (name === 'linked-root') await symlink(source, folder);
    else {
      await mkdir(folder, {recursive:true});
      if (name === 'symbolic') await symlink(secret, path.join(folder, 'SKILL.md'));
      if (name === 'hard') await link(secret, path.join(folder, 'SKILL.md'));
    }
    const response = await skillFolder(folder);
    assert.equal(response.status, 422);
    const {error} = await response.json();
    assert.match(error, /links|global/);
    assert.equal(error.includes(root), false);
  }
});

test('shutdown releases a waiting request and rejects further prompts', async () => {
  const before = await desktopLibrary();
  const pending = await choose();
  reply('shutdown');
  reply(pending.selection);
  assert.equal((await pending.response).status, 503);
  assert.equal((await request()).status, 503);
  assert.deepEqual(await desktopLibrary(), before);
});
