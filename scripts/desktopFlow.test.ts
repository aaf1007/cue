import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {DesktopMedia, DesktopProject, DesktopRecovery, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {EditDoc, ProjectSummary} from '../shared/types.ts';
import type {ProjectData} from '../src/api.ts';
import {editorURL, proxyRequest, type Backend} from '../desktop/proxy.ts';

type SaveFault = {file: string; when: 'before' | 'after' | 'full' | 'changed'};
async function startServer(root: string, fault?: SaveFault) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import path from 'node:path';
    if (process.env.SAVE_FAULT) {
      const {file, when} = JSON.parse(process.env.SAVE_FAULT);
      const history = path.join(path.dirname(file), '.studio/history');
      const rename = fs.rename;
      fs.rename = async (from, to) => {
        if (to === file && when === 'before') process.kill(process.pid, 'SIGKILL');
        if (path.dirname(to) === history && when === 'full') throw Object.assign(new Error('ENOSPC ' + to), {code:'ENOSPC'});
        await rename(from, to);
        if (to === file && when === 'after') process.kill(process.pid, 'SIGKILL');
        if (path.dirname(to) === history && when === 'changed') {
          const current = JSON.parse(await fs.readFile(file, 'utf8'));
          await fs.writeFile(file, JSON.stringify({...current, notes:'External edit'}));
        }
      };
    }
    process.parentPort = {
      postMessage: data => process.send(data),
      on: (name, listener) => process.on(name, data => listener({data})),
    };
    await import('./server/index.ts');
  `], {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: {
    HOME: root, TMPDIR: root, PATH: process.env.PATH, CUE_TEST_ROOT: root, SAVE_FAULT: JSON.stringify(fault),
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
    const [code, signal] = await exited;
    if (fault?.when === 'before' || fault?.when === 'after') assert.equal(signal, 'SIGKILL');
    else assert.equal(code, 0);
  }
  return {ask, json, stop, exited};
}

async function library(t: TestContext, prefix: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  const stops: (() => Promise<void>)[] = [];
  t.after(async () => {
    // Preview jobs can recreate files during cleanup if their server is still running.
    try {
      await Promise.all(stops.map(stop => stop()));
    } finally {
      await fs.rm(root, {force: true, recursive: true});
    }
  });
  await fs.mkdir(path.join(root, 'ui'));
  await fs.writeFile(path.join(root, 'ui/index.html'), '<html></html>');
  await fs.writeFile(path.join(root, '.cue-test-root'), 'isolated\n');
  async function start(fault?: SaveFault) {
    const service = await startServer(root, fault);
    stops.push(service.stop);
    return service;
  }
  return {root, start};
}

for (const when of ['before', 'after', 'full', 'changed'] as const) {
  test('desktop save interruption at publication · ' + when, {timeout: 30000}, async t => {
    const {root, start} = await library(t, 'cue-save-crash-');
    const setup = await start();
    const project = (title: string) => setup.json<DesktopProject>('api/desktop/projects', 'POST', {title});
    const video = (projectId: string, mediaIds: string[]) =>
      setup.json<DesktopVideo>('api/desktop/videos', 'POST', {title:'Interview', projectId, mediaIds});
    const healthy = await video((await project('Other')).id, []);
    const {id: owner} = await project('Weekend');
    const recording = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:d=1',
      '-c:v', 'libx264', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1']);
    const {src, mediaId} = await setup.json<{src:string; mediaId:string}>('api/project/' + owner + '/import?name=Take.mp4', 'POST', recording);
    const {id} = await video(owner, [mediaId]);
    await setup.stop();
    const dir = path.join(root, 'videos', id);
    const file = path.join(dir, 'edit.json');
    const other = path.join(root, 'videos', healthy.id, 'edit.json');
    const untouched = await fs.readFile(other);
    // A valid cut brought in from outside Cue has no watcher snapshot yet.
    const prior = JSON.stringify({version:2, width:640, height:360, fps:30, clips:[{src,id:'a',in:0,out:1}], texts:[], notes:'Prior'});
    await fs.writeFile(file, prior);
    const route = 'api/project/' + id;
    const service = await start({file, when});
    const {hash, edit} = await service.json<ProjectData>(route);
    const response = await service.ask(route + '/edit', 'PUT', {...edit, notes:'Next'}, hash);
    if (when === 'full') {
      assert.ok(!response.ok);
      const error = await response.text();
      assert.match(error, /space/i);
      assert.ok(!error.includes(root));
    } else if (when === 'changed') assert.equal(response.status, 409);
    else {
      assert.equal(response.status, 502);
      await service.exited;
    }
    await service.stop();
    const current = await fs.readFile(file, 'utf8');
    if (when === 'before' || when === 'full') assert.equal(current, prior);
    else assert.equal(JSON.parse(current).notes, when === 'changed' ? 'External edit' : 'Next');
    const reopened = await start();
    assert.equal((await reopened.json<ProjectData>(route)).edit.notes, JSON.parse(current).notes);
    assert.deepEqual(await fs.readFile(other), untouched);
    if (when !== 'after') return;
    await reopened.stop();

    // Lose the published cut and the original while Cue is closed. Repair only on request.
    await fs.writeFile(file, '{"version":');
    await fs.rm(path.join(root, 'videos', owner, src));
    const repair = await start();
    assert.equal((await repair.ask('api/project/' + healthy.id)).status, 200);
    const projectRoute = 'api/desktop/projects/' + owner;
    const {videos:[offer]} = await repair.json<DesktopRecovery>(projectRoute + '/recovery');
    assert.equal(offer.action, 'restore');
    assert.equal(await fs.readFile(file, 'utf8'), '{"version":');
    await repair.json(projectRoute + '/recovery', 'POST', {videoId:id, token:offer.token, acceptUnverifiedMasks:true});
    assert.equal(await fs.readFile(file, 'utf8'), prior);
    const restored = await repair.json<ProjectData>(route);
    assert.deepEqual(restored.unreadable, [src]);
    await repair.json(projectRoute + '/media/' + mediaId + '/relink', 'POST', recording);
    await repair.json(route + '/edit', 'PUT', {...restored.edit, notes:'Repaired'}, restored.hash);
    await repair.stop();
    const final = await start();
    const saved = await final.json<ProjectData>(route);
    assert.equal(saved.edit.notes, 'Repaired');
    assert.deepEqual(saved.unreadable, []);
    assert.deepEqual(await fs.readFile(other), untouched);
    assert.deepEqual(await fs.readFile(path.join(root, 'videos', owner, src)), recording);
  });
}

test('the project list stays usable when a sibling project needs mask recovery', {timeout: 30000}, async t => {
  const {root, start} = await library(t, 'cue-recovery-list-');
  const first = await start();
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
  const reopened = await start();
  const summaries = await reopened.json<ProjectSummary[]>('api/projects');
  assert.equal(summaries.length, 2);
  assert.ok(summaries.find(row => row.name === healthy.id)?.updated);
  assert.equal(summaries.find(row => row.name === damaged.id)?.updated, 0);
  assert.equal((await reopened.ask('api/project/' + damaged.id)).status, 423);
  assert.equal((await reopened.ask('api/project/' + healthy.id)).status, 200);
  assert.equal(await fs.readFile(path.join(history,'edit-1700000000000.json'),'utf8'), '');
});

for (const cause of ['damaged sibling', 'new mask']) test('a ' + cause + ' interrupts Save a Copy before it finishes', {timeout: 30000}, async t => {
  const {root, start} = await library(t, 'cue-save-copy-');
  const {ask, json} = await start();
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

for (const extension of ['jpg','mp4']) test('desktop shutdown stops an import preview and removes the partial '+extension, {timeout:15000}, async t=>{
  const {root,start}=await library(t,'cue-quit-import-');
  const file=path.join(root,'clip.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=red:s=160x90:r=30:d=0.5','-c:v','libx264',file]);
  const marker=path.join(root,'started');
  // Hold a real child open just after it opens the temporary poster or proxy.
  await fs.writeFile(path.join(root,'ffmpeg'),`#!/usr/bin/env node
    const fs=require('node:fs'), path=require('node:path');
    const out=process.argv.at(-1);
    if (!out.endsWith('.part.${extension}')) {
      fs.writeFileSync(out,'completed preview');
      process.exit(0);
    }
    fs.writeFileSync(out,'part');
    fs.appendFileSync(path.join(process.env.STUDIO_REPO,'started'),JSON.stringify({out,pid:process.pid})+'\\n');
    // Bound cleanup if shutdown regresses, but never count a natural exit as a kill.
    setTimeout(()=>{
      fs.writeFileSync(path.join(process.env.STUDIO_REPO,'encoder-expired'),'expired');
      process.exit(1);
    },5000);
  `,{mode:0o700});
  const original=process.env.PATH;
  process.env.PATH=root+path.delimiter+original;
  const {json,stop}=await start().finally(()=>{process.env.PATH=original;});
  const {id}=await json<DesktopProject>('api/desktop/projects','POST',{title:'Test'});
  const upload='api/project/'+id+'/import?scope=project&name=';
  const bytes=await fs.readFile(file);
  await json(upload+'A.mp4','POST',bytes);
  for(let i=0;i<250 && !await fs.stat(marker,{throwIfNoEntry:false});i++) await delay(20);
  const started=await fs.readFile(marker,'utf8');
  const {out:partial,pid}=JSON.parse(started);
  assert.ok(partial.endsWith('.part.'+extension));
  await fs.access(partial);
  await json(upload+'B.mp4','POST',bytes);
  await stop();
  assert.equal(await fs.stat(path.join(root,'encoder-expired'),{throwIfNoEntry:false}),undefined,
    'shutdown waited for the preview encoder to exit on its own');
  assert.equal(await fs.readFile(marker,'utf8'),started,'a queued job started while quitting');
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'},'the preview encoder outlived its server');
  assert.equal(await fs.stat(partial,{throwIfNoEntry:false}),undefined,'a half-written preview survived shutdown');
  if (extension==='mp4') {
    const poster=path.join(root,'videos',id,'thumbs','A.jpg');
    assert.equal(await fs.readFile(poster,'utf8'),'completed preview');
  }
});

test('an imported project keeps Library browsing separate from its original video', {timeout: 30000}, async t => {
  const {root, start} = await library(t, 'cue-import-selection-');
  await fs.mkdir(path.join(root, 'videos/demo'), {recursive: true});
  const cut: EditDoc = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []};
  await fs.writeFile(path.join(root, 'videos/demo/edit.json'), JSON.stringify(cut));
  const file = path.join(root, 'Guest.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=0.5', '-c:v', 'libx264', file]);
  const {ask, json} = await start();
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
  const {root, start} = await library(t, 'cue-flow-');
  const file = path.join(root, 'Interview.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=2', '-c:v', 'libx264', file]);
  const {ask, json, stop} = await start();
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
  const reopened = await start();
  assert.ok((await reopened.json<ProjectData>(editor(a.id))).sourceRules?.length);
  assert.equal((await reopened.ask(editor(b.id) + '/render','POST',{},savedB.hash)).status,409);
  assert.equal((await reopened.json<ProjectData>(editor(b.id))).hash,savedB.hash);
});
