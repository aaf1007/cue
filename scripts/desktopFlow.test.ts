import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {DesktopMedia, DesktopProject, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {EditDoc, ProjectSummary} from '../shared/types.ts';
import type {ProjectData} from '../src/api.ts';
import {editorURL, proxyRequest, type Backend} from '../desktop/proxy.ts';

async function start(root: string) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    process.parentPort = {
      postMessage: data => process.send(data),
      on: (name, listener) => process.on(name, data => listener({data})),
    };
    await import('./server/index.ts');
  `], {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: {
    HOME: root, TMPDIR: root, PATH: process.env.PATH, CUE_TEST_ROOT: root,
    CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state'),
  }});
  const exited = once(child, 'exit');
  const [backend] = await Promise.race([once(child, 'message'), exited.then(() => {throw new Error('Server stopped before ready.');})]);
  async function ask(route: string, method = 'GET', body?: unknown, base?: string): Promise<Response> {
    const headers = new Headers();
    if (base !== undefined) headers.set('X-Base-Hash', base);
    if (body !== undefined) headers.set('content-type', Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json');
    return proxyRequest(new Request(editorURL + route, {
      method, headers, body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
    }), backend as Backend);
  }
  async function json<T>(...args: Parameters<typeof ask>): Promise<T> {
    const answer = await ask(...args);
    const text = await answer.text();
    assert.equal(answer.status, 200, args[0] + ' ' + text.slice(0, 300));
    return JSON.parse(text);
  }
  async function stop(): Promise<void> {
    if (child.connected) child.send('shutdown');
    const [code] = await exited;
    assert.equal(code, 0);
  }
  return {ask, json, stop};
}

test('the project list stays usable when a sibling project needs mask recovery', {timeout: 30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-recovery-list-')));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  await fs.mkdir(path.join(root,'ui'));
  await fs.writeFile(path.join(root, 'ui/index.html'), '<html></html>');
  await fs.writeFile(path.join(root, '.cue-test-root'), 'isolated\n');
  const first = await start(root);
  t.after(first.stop);
  async function create(title: string): Promise<DesktopVideo> {
    const project = await first.json<DesktopProject>('api/desktop/projects', 'POST', {title});
    return first.json('api/desktop/videos', 'POST', {projectId:project.id, title, mediaIds:[]});
  }
  const healthy = await create('Healthy');
  const damaged = await create('Interrupted');
  await first.stop();
  const history = path.join(root, 'videos', damaged.id, '.studio/history');
  await fs.mkdir(history, {recursive:true});
  await fs.writeFile(path.join(history, 'edit-1700000000000.json'), '');
  const reopened = await start(root);
  t.after(reopened.stop);
  const summaries = await reopened.json<ProjectSummary[]>('api/projects');
  assert.equal(summaries.length, 2);
  assert.ok(summaries.find(row => row.name === healthy.id)?.updated);
  assert.equal(summaries.find(row => row.name === damaged.id)?.updated, 0);
  assert.equal((await reopened.ask('api/project/' + damaged.id)).status, 423);
  assert.equal((await reopened.ask('api/project/' + healthy.id)).status, 200);
  assert.equal(await fs.readFile(path.join(history,'edit-1700000000000.json'),'utf8'), '');
});

for (const cause of ['damaged sibling', 'new mask']) test('a ' + cause + ' interrupts Save a Copy before it finishes', {timeout: 30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-save-copy-')));
  t.after(() => fs.rm(root, {force: true, recursive: true}));
  await fs.mkdir(path.join(root, 'ui'));
  await fs.writeFile(path.join(root, 'ui/index.html'), '<html></html>');
  await fs.writeFile(path.join(root, '.cue-test-root'), 'isolated\n');
  const {ask, json, stop} = await start(root);
  t.after(stop);
  const {id} = await json<DesktopProject>('api/desktop/projects', 'POST', {title: 'Off Script'});
  const create = (): Promise<DesktopVideo> => json('api/desktop/videos', 'POST', {projectId: id, title: 'Story', mediaIds: []});
  const [video, sibling] = await Promise.all([create(), create()]);
  const out = path.join(root, 'videos', video.id, 'out');
  const bytes = 64 * 1024 ** 2;
  await fs.mkdir(out, {recursive: true});
  await fs.writeFile(path.join(out, 'Story.mp4'), 'fixture');
  await fs.truncate(path.join(out, 'Story.mp4'), bytes);
  const url = 'media/' + video.id + '/out/Story.mp4';
  const response = await ask(url);
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.ok(!first.done && first.value.length > 0);
  const history = path.join(root, 'videos', sibling.id, '.studio/history');
  await fs.mkdir(history, {recursive: true});
  const masked: EditDoc = {version: 2, width: 1080, height: 1920, fps: 30, texts: [], clips: [{
    id: 'shot', src: 'raw/Guest.mp4', in: 0, out: 2, blur: [{x: .1, y: .1, w: .6, h: .5, from: 0, to: 2}],
  }]};
  await fs.writeFile(path.join(history, 'edit-1700000000000.json'), cause === 'new mask' ? JSON.stringify(masked) : '');
  await json('api/desktop/projects/' + id + '/recovery');
  let copied = first.value.length;
  await assert.rejects(async () => {
    for (let result = await reader.read(); !result.done; result = await reader.read()) copied += result.value.length;
  });
  assert.ok(copied < bytes);
  assert.equal((await ask(url)).status, 403);
  assert.equal((await fs.stat(path.join(out, 'Story.mp4'))).size, bytes);
});

test('an imported project keeps Library browsing separate from its original video', {timeout: 30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-import-selection-')));
  t.after(() => fs.rm(root, {force: true, recursive: true}));
  await fs.mkdir(path.join(root, 'ui'));
  await fs.writeFile(path.join(root, 'ui/index.html'), '<html></html>');
  await fs.writeFile(path.join(root, '.cue-test-root'), 'isolated\n');
  await fs.mkdir(path.join(root, 'videos/demo'), {recursive: true});
  const cut: EditDoc = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []};
  await fs.writeFile(path.join(root, 'videos/demo/edit.json'), JSON.stringify(cut));
  const file = path.join(root, 'Guest.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=0.5', '-c:v', 'libx264', file]);
  const {ask, json, stop} = await start(root);
  t.after(stop);
  const bytes = await fs.readFile(file);
  const {src, mediaId} = await json<{src: string; mediaId: string}>('api/project/demo/import?scope=project&name=Guest.mp4', 'POST', bytes);
  assert.deepEqual((await json<ProjectData>('api/project/demo')).media, []);
  assert.equal((await ask('media/demo/' + src)).status, 403);
  assert.equal((await ask('media/demo/' + src + '?view=cut')).status, 403);
  assert.equal((await ask('media/demo/' + src + '?view=library')).status, 200);
  assert.deepEqual(await json('api/desktop/projects/demo/media/' + mediaId + '/words'), {words: []});
  const shot = await json<{src: string}>('api/project/demo/import?name=Selected.mp4', 'POST', bytes);
  assert.deepEqual((await json<ProjectData>('api/project/demo')).media.map(row => row.src), [shot.src]);
});

test('the desktop server keeps independent cuts and enforces shared privacy through a restart', {timeout: 30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-flow-')));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  await fs.mkdir(path.join(root,'ui'));
  await fs.writeFile(path.join(root, 'ui/index.html'), '<html></html>');
  await fs.writeFile(path.join(root, '.cue-test-root'), 'isolated\n');
  const file = path.join(root, 'Interview.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2', '-c:v', 'libx264', file]);
  const {ask, json, stop} = await start(root);
  t.after(stop);
  const {id: project} = await json<DesktopProject>('api/desktop/projects', 'POST', {title: 'Off Script'});
  const uploaded = await json<{src:string;mediaId:string}>('api/project/' + project + '/import?name=Interview.mp4', 'POST', await fs.readFile(file));
  const src = uploaded.src;
  const create = (mediaIds:string[]):Promise<DesktopVideo> =>
    json('api/desktop/videos', 'POST', {title:'First ten', projectId: project, mediaIds});
  const [a, b, empty] = await Promise.all([create([uploaded.mediaId]), create([uploaded.mediaId]), create([])]);
  const editor = (id: string): string => 'api/project/' + id;
  const open = (id:string): Promise<ProjectData> => json(editor(id));
  const mediaPath = 'api/desktop/projects/' + project + '/media';
  const wordsPath = mediaPath + '/' + uploaded.mediaId + '/words';
  const shot = {id:'same',src,in:0,out:2};
  const edit = (initial:ProjectData, note:string):EditDoc => ({...initial.edit,clips:[{...shot,note}]});
  const put = (id:string, cut:EditDoc, hash:string):Promise<{hash:string}> => json(editor(id) + '/edit', 'PUT', cut, hash);

  await t.test('project metadata, timeline and chat routes cannot bypass the video or consent boundary', async () => {
    const renamed = await json<DesktopVideo>('api/desktop/videos/' + empty.id, 'PATCH', {title:'Another idea'});
    assert.equal(renamed.title, 'Another idea');
    assert.ok((await ask('api/projects', 'POST', {name:'stray'})).status >= 400);
    assert.ok((await ask('api/chat', 'POST', {message:'',project:'unknown'})).status >= 400);
    assert.ok((await ask(editor(project))).status >= 400);
    assert.ok((await ask('api/timeline/' + project + '/status','POST',{items:[]})).status >= 400);
    assert.ok((await ask('media/' + empty.id + '/' + src)).status >= 400);
    assert.equal((await ask('media/' + a.id + '/' + src)).status, 200);
    assert.deepEqual((await open(empty.id)).media, []);
    assert.deepEqual(await json(wordsPath), {words:[]});
    assert.deepEqual((await json<ProjectSummary[]>('api/projects')).map(v => v.name).sort(), [a.id,b.id,empty.id].sort());
  });

  const first = await open(a.id);
  const second = await open(b.id);
  const beforeA = edit(first, 'A');
  const beforeB = edit(second, 'B');
  const savedA = await put(a.id, beforeA, first.hash);
  const savedB = await put(b.id, beforeB, second.hash);
  await t.test('shared footage has one physical original and each cut gets independent history', async () => {
    assert.deepEqual(await fs.readdir(path.join(root,'videos',project,'raw')), ['Interview.mp4']);
    for (const [id, label, base] of [[a.id,'A',savedA.hash],[b.id,'B',savedB.hash]] as const) {
      assert.equal((await open(id)).edit.clips[0].note, label);
      const kept = await json<{stamp:number}>(editor(id) + '/kept','POST',{name: 'Version'},base);
      assert.equal((await json<EditDoc>(editor(id) + '/kept/' + kept.stamp)).clips[0].note, label);
      await assert.rejects(fs.stat(path.join(root,'videos',id,src)),{code:'ENOENT'});
    }
  });

  const masked = {...beforeA, clips:[{...shot, blur:[{x:0.2,y:0.2,w:0.4,h:0.3,from:0.5,to:1.5}]}]};
  const media = async ():Promise<DesktopMedia> => (await json<DesktopMedia[]>(mediaPath))[0];
  let recording = await media();
  for (let i = 0; !recording.thumb && i < 80; i++) {
    await delay(50);
    recording = await media();
  }
  assert.ok(recording.thumb, 'automatic poster available before masking');
  await t.test('relinking a missing file restores its full preview without another import', async () => {
    const original = path.join(root,'videos',project,src);
    await fs.rm(original);
    assert.equal((await media()).missing, true);
    await fs.rm(path.join(root, 'videos', project, recording.thumb!));
    if (recording.proxy) await fs.rm(path.join(root, 'videos', project, recording.proxy));
    await json(mediaPath + '/' + uploaded.mediaId + '/relink', 'POST', await fs.readFile(file));
    for (let i = 0; i < 100; i++) {
      recording = await media();
      if (recording.thumb && recording.proxy) break;
      await delay(75);
    }
    assert.ok(recording.thumb && recording.proxy);
    assert.equal(recording.id, uploaded.mediaId);
    assert.equal((await ask('media/' + project + '/' + recording.thumb)).status, 200);
  });
  assert.ok((await json<{previewBytes:number}>('api/desktop/storage')).previewBytes > 0);
  const poster = 'media/' + project + '/' + recording.thumb;
  assert.equal((await ask(poster)).status, 200);
  assert.equal((await ask(editor(a.id) + '/edit', 'PUT', masked, first.hash)).status, 409);
  assert.ok(!(await media()).protected, 'a rejected edit has no side effects');
  const privateWords = mediaPath + '/' + uploaded.mediaId + '/local-words';
  await t.test('local protected search does not replace the ordinary transcript route', async () => {
    assert.equal((await ask(privateWords, 'POST', {action:'cached'})).status, 409);
  });
  const savedMask = await put(a.id, masked, savedA.hash);
  await t.test('only an explicit local word lookup can read the protected recording without any sharing grant', async () => {
    const read = {action:'cached'};
    assert.notEqual((await ask(privateWords)).status, 200);
    for (const body of [undefined, {}, {action:'auto'}, {...read, src:'raw/anything.mp4'}, [read]]) {
      assert.equal((await ask(privateWords, 'POST', body)).status, 400);
    }
    for (const id of [b.id, 'unknown']) {
      assert.ok((await ask(privateWords.replace(project,id), 'POST', read)).status >= 400);
    }
    assert.deepEqual(await json(privateWords, 'POST', read), {words:[]});
    const info = await fs.stat(path.join(root, 'videos', project, src));
    const words = [{from:0.7, to:1.1, text:'private words'}];
    const key = 'raw:' + info.size + ':' + info.mtimeMs;
    await fs.writeFile(path.join(root, 'videos', project, '.studio/speech.json'), JSON.stringify({[src]:{key,words}}));
    for (const action of ['cached','transcribe']) {
      const reply = await ask(privateWords, 'POST', {action});
      assert.equal(reply.status, 200);
      assert.equal(reply.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await reply.json(), {words});
    }
    assert.equal((await ask(wordsPath)).status,409);
    const original = path.join(root,'videos',project,src);
    await fs.rename(original,original + '.absent');
    try {
      assert.ok((await ask(privateWords,'POST',read)).status >= 400);
    } finally {
      await fs.rename(original + '.absent',original);
    }
  });
  await t.test('a saved mask blocks uncovered exports, cached posters, skimming and transcript routes', async () => {
    assert.ok((await media()).protected);
    assert.equal((await media()).thumb,null);
    await assert.rejects(fs.stat(path.join(root, 'videos', project, recording.thumb!)), {code:'ENOENT'});
    assert.ok((await ask(poster)).status >= 400);
    assert.ok((await ask('media/' + project + '/' + src)).status >= 400);
    assert.equal((await ask(wordsPath)).status,409);
    assert.equal((await ask(wordsPath,'POST')).status,409);
    assert.equal((await ask(editor(b.id) + '/speech?src=' + encodeURIComponent(src))).status,409);
    assert.equal((await open(b.id)).hash,savedB.hash);
    assert.ok((await open(b.id)).sourceRules?.length);
    assert.equal((await ask(editor(b.id) + '/render','POST',{},savedB.hash)).status,409);
    assert.equal((await ask(editor(b.id) + '/frame','POST',{frame:20},savedB.hash)).status,409);
    assert.equal(await json(editor(b.id) + '/render'),null);
    assert.ok((await json<ProjectSummary[]>('api/projects')).every(v => !v.cover && !v.coverFrame));
    const timeline = await json<{sources:Record<string,{film:{status:string}}>}>('api/timeline/' + b.id + '/status','POST',{items:[{src,film:true}]});
    assert.equal(timeline.sources[src].film.status,'skipped');
  });

  await put(a.id, beforeA, savedMask.hash);
  const duplicate = await json<{mediaId:string}>('api/project/' + project + '/import?name=Same.mp4', 'POST', await fs.readFile(file));
  const copied = (await json<DesktopMedia[]>(mediaPath)).find(m => m.id === duplicate.mediaId);
  assert.ok(copied?.protected);
  assert.equal(copied.thumb, null);
  await stop();
  const reopened = await start(root);
  t.after(reopened.stop);
  assert.ok((await reopened.json<ProjectData>(editor(a.id))).sourceRules?.length);
  assert.equal((await reopened.ask(editor(b.id) + '/render','POST',{},savedB.hash)).status,409);
  assert.equal((await reopened.json<ProjectData>(editor(b.id))).hash,savedB.hash);
});
