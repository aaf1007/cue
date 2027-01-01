import assert from 'node:assert/strict';
import type {ChildProcess} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, beforeEach, test} from 'node:test';
import express from 'express';
import type {InstalledSkill, SkillPackage} from '../shared/skillLibrary.ts';
import {releases} from '../shared/skillCatalog.ts';
import type {EngineInput} from '../shared/engineReview.ts';
import {timingSample, type TimingInput, type TimingNote} from '../shared/timingAnalysis.ts';
import {canDraw,motionEngine,rankSkills} from '../shared/skillRouting.ts';
import {validateScene, type MotionScene} from '../shared/scene.ts';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-skills-'));
const state = path.join(root, 'state');
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: state});
const {graphicsEngineFor, installedSkills, registerSkillLibrary} = await import('../server/skillLibrary.ts');
const app = express();
app.use(express.json({limit: '5mb'}));
registerSkillLibrary(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/desktop/skills';
const request = globalThis.fetch;

beforeEach(() => fs.rm(state, {recursive: true, force: true}));
after(async () => {
  server.close();
  server.closeAllConnections();
  await fs.rm(root, {recursive: true, force: true});
});

async function call<T = InstalledSkill[]>(body?: unknown, status = 200, route = ''): Promise<T> {
  const response = await request(endpoint + route, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  if (status !== 200) assert.equal(typeof result.error, 'string');
  return result;
}

type Review = {token: string; skill: SkillPackage; sample?:EngineInput|TimingInput};
const text = (name: string, instruction: string) => '---\nname: ' + name + '\ndescription: Edit for pacing\n---\n' + instruction;
function preview(name: string, instruction = 'Hold a beat.'): Promise<Review> {
  return call({folder: name, files: [{path: 'SKILL.md', text: text(name, instruction)}]}, 200, '/preview');
}
const install = ({token}: Review, replace?: string, status = 200) => call({action: 'install', token, replace}, status);

test('preview is inert, an update preserves disabled state, rollback restores a whole version, removal works offline', async () => {
  assert.deepEqual(await call(), []);
  const first = await preview('Pacing');
  const {id} = first.skill;
  assert.deepEqual(await installedSkills(), []);
  const current = {...first.skill, enabled: true, canRollback: false};
  assert.deepEqual(await install(first), [current]);
  await install(first, undefined, 409);
  assert.deepEqual(await call({action: 'disable', id}), [{...current, enabled: false}]);
  const second = await preview('Pacing', 'Cut on movement.');
  assert.notEqual(first.skill.version, second.skill.version);
  await install(second, undefined, 409);
  await install(second, id, 409);
  const update = await preview('Pacing', 'Cut on movement.');
  assert.deepEqual(await install(update, id), [{...second.skill, enabled: false, canRollback: true}]);
  assert.deepEqual(await installedSkills(), await call());
  assert.deepEqual(await call({action: 'rollback', id}), [{...current, enabled: false}]);
  await call({action: 'rollback', id}, 409);
  assert.deepEqual(await call({action: 'enable', id}), [current]);
  assert.deepEqual(await call({action: 'remove', id}), []);
  assert.deepEqual(await installedSkills(), []);
  await call({action: 'enable', id}, 409);
});

test('a rollback preview is read-only and confirmation checks both versions', async () => {
  const first = await preview('Pacing');
  const [one] = await install(first);
  const {id} = one;
  const [two] = await install(await preview('Pacing', 'Hold the first frame.'), id);
  const previous = await call<SkillPackage>({id, version: two.version}, 200, '/previous');
  assert.deepEqual(previous, first.skill);
  await call({id, version: one.version}, 409, '/previous');
  await call({action: 'rollback', id, version: two.version, previous: 'wrong'}, 409);
  await call({action: 'remove', id, version: one.version}, 409);
  assert.deepEqual(await call(), [two]);
  assert.deepEqual(await call({action: 'rollback', id, version: two.version, previous: one.version}), [one]);
  await call({id, version: one.version}, 409, '/previous');
});

test('reject stale confirmations, unreviewed instructions, wrong targets, replays and expired tokens', async t => {
  await call({action: 'install', token: 'made up'}, 409);
  await call({folder: 'empty', files: []}, 400, '/preview');
  const review = await preview('Pacing');
  await call({action: 'install', token: review.token, instructions: 'replace'}, 400);
  await install(review, undefined, 409);
  await install(await preview('Pacing'), 'unrelated', 409);
  assert.deepEqual(await call(), []);
  const [first] = await install(await preview('Pacing'));
  const stale = await preview('Pacing', 'Change three');
  const [second] = await install(await preview('Pacing', 'Change two'), first.id);
  await install(stale, first.id, 409);
  await install(await preview('Pacing', 'Change two'), first.id, 409);
  const expired = await preview('Pacing', 'Change four');
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 6 * 60_000);
  await install(expired, first.id, 409);
  assert.deepEqual(await installedSkills(), [second]);
});

test('rolling back to an identical pin does not restore a pending review of an update', async () => {
  const [first] = await install(await preview('Duration'));
  const pending = await preview('Duration','Hold for ten seconds.');
  await install(await preview('Duration','Hold for five seconds.'),first.id);
  await call({action:'rollback',id:first.id});
  await install(pending,first.id,409);
  assert.deepEqual(await call(),[first]);
});

test('concurrent installs preserve both skills and a token can win only once', async () => {
  const [one, two] = await Promise.all([preview('Quiet'), preview('Fast')]);
  await Promise.all([install(one), install(two)]);
  assert.deepEqual((await call()).map(skill => skill.name).sort(), ['Fast', 'Quiet']);
  const {token} = await preview('Third');
  const responses = await Promise.all([1, 2].map(() => request(endpoint, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action: 'install', token}),
  })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal((await call()).length, 3);
});

test('interrupted rename leaves the installed library intact and the next update can proceed', async t => {
  const original = await install(await preview('Pacing'));
  const id = original[0].id;
  const next = await preview('Pacing', 'A new direction.');
  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('interrupted'); });
  await install(next, id, 500);
  rename.mock.restore();
  assert.deepEqual(await fs.readdir(state), ['skills.json']);
  assert.deepEqual(await call(), original);
  await install(next, id, 409);
  await install(await preview('Pacing', 'A new direction.'), id);
  assert.deepEqual(await call({action: 'rollback', id}), original);
});

test('a damaged or linked library cannot be silently replaced', async () => {
  const file = path.join(state, 'skills.json');
  const outside = path.join(root, 'outside.json');
  const review = await preview('Quiet');
  await fs.mkdir(state);
  await fs.writeFile(file, '[{}]');
  await install(review, undefined, 500);
  assert.equal(await fs.readFile(file, 'utf8'), '[{}]');
  await fs.unlink(file);
  await fs.writeFile(outside, '[]');
  await fs.symlink(outside, file);
  await call(undefined, 500);
  await call({action: 'remove', id: 'quiet'}, 500);
  assert.equal(await fs.readFile(outside, 'utf8'), '[]');
  await fs.unlink(file);
  await fs.link(outside, file);
  await call(undefined, 500);
  await fs.rm(state, {recursive: true});
  await fs.symlink(root, state);
  await call(undefined, 500);
});

test('moving a GitHub branch cannot swap previewed bytes or update an installed copy', async t => {
  let revision = 'a'.repeat(40);
  const github = 'https://github.com/sample/quiet/tree/main';
  const remote = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/commits/')) return new Response(revision);
    if (url.includes('/trees/')) return Response.json({truncated: false, tree: [
      {path: 'SKILL.md', type: 'blob', mode: '100644', sha: revision},
    ]});
    return new Response(text('Quiet', 'Reviewed ' + revision));
  });
  const first = await call<Review>({github}, 200, '/preview');
  revision = 'b'.repeat(40);
  const [current] = await install(first);
  assert.equal(current.version, first.skill.version);
  assert.equal(current.instructions, first.skill.instructions);
  assert.equal(remote.mock.callCount(), 3);
  const second = await call<Review>({github}, 200, '/preview');
  assert.equal(second.skill.version, revision);
  assert.deepEqual(await call(), [current]);
  await install(second, current.id);
  assert.deepEqual(await call({action: 'rollback', id: current.id}), [current]);
  assert.equal(remote.mock.callCount(), 6);
});

const plugin = {id:'mosaic',api:1,version:'1.2.0',operation:'render-shot',permissions:['brand'],
  source:'() => {throw Error("Never run at import")}'} as const;
const reviewEngine = (hybrid = false, engine:unknown = plugin) => call<Review>({folder:'kit',files:[
  ...(hybrid ? [{path:'SKILL.md',text:text('poster','Use bold type.')}]:[]),
  {path:'cue-engine.json',text:JSON.stringify(engine)},
]},200,'/preview');

const sampleApproval = ({token,skill}:Review)=>({token,engineDigest:skill.engine?.digest,approve:true});
const trial = (body:unknown,status=200)=>call<MotionScene|TimingNote[]>(body,status,'/sample');

const analyzer={id:'pulse',api:1,operation:'analyze-timing',version:'1.0.0',permissions:['shot-lengths'],
  source:'({frames,fps})=>frames.flatMap((n,i)=>n<fps/3?[{shot:i+1,flag:"brief"}]:[])'};

test('review timing privately on disposable shots, install once and never route it as a graphics engine',async()=>{
  const review=await reviewEngine(false,analyzer);
  assert.deepEqual(review.sample,timingSample);
  assert.doesNotMatch(JSON.stringify(review),/flatMap/);
  await trial({...sampleApproval(review),frames:[15]},400);
  assert.deepEqual(await trial(sampleApproval(review)),[{shot:2,flag:'brief'}]);
  await trial(sampleApproval(review),409);
  assert.deepEqual(await installedSkills(),[]);
  const list=await call({action:'install',token:review.token,engineDigest:review.skill.engine!.digest});
  assert.equal(list[0].engine?.operation,'analyze-timing');
  assert.equal(canDraw(list[0]),false);
  assert.deepEqual(rankSkills(list,'pulse',{lead:'pulse'},{renderer:'motion'}),[]);
  assert.deepEqual(rankSkills(list,'pulse'),[]);
  assert.equal(await graphicsEngineFor('pulse','pulse'),undefined);
});

test('a timing plugin with a guide offers only its writing to chat and supports removing its analysis permission',async()=>{
  const review=await reviewEngine(true,analyzer);
  const engineDigest=review.skill.engine!.digest;
  const list=await call({action:'install',token:review.token,engineDigest});
  const [{id,version}]=list;
  assert.equal(rankSkills(list,'poster')[0].role,'lead');
  assert.equal(motionEngine(list,'poster',{lead:id}),undefined);
  assert.equal(await graphicsEngineFor('poster',id),undefined);
  const [only]=await call({action:'guides-only',id,version,engineDigest});
  assert.equal(only.engine,undefined);
  assert.equal(only.instructions,'Use bold type.');
});

test('a package trial runs only the displayed sample and cannot install the engine',async()=>{
  for (const permissions of [[],['brand'],['pictures'],['brand','pictures']]) {
    const review=await reviewEngine(true,{...plugin,permissions,
      source:'input=>({layers:[{type:"text",id:"echo",text:JSON.stringify(input),size:12}]})'});
    assert.deepEqual(review.sample,{
      width:640,height:360,frames:60,fps:30,shot:1,count:1,seed:1,
      ...(permissions.includes('brand') && {brand:'Cue',copy:'First take',accent:'#286df8'}),
      ...(permissions.includes('pictures') && {pictures:['logo','image1']}),
    });
    const approval=sampleApproval(review);
    const scene=validateScene(await trial(approval));
    const echo=scene.layers[0];
    assert.ok(echo.type==='text');
    assert.deepEqual(JSON.parse(echo.text),review.sample);
    assert.doesNotMatch(JSON.stringify(scene),/input=>|Use bold type|SKILL\.md|kit\//);
    assert.deepEqual(await call(),[]);
    await trial(approval,409);
    const [installed]=await install(review);
    assert.equal(installed.engine,undefined);
    await call({action:'remove',id:installed.id});
  }
});

test('a package trial rejects extra data, unapproved code, a spent review and changed access',async()=>{
  const previewOnly=await preview('No engine');
  assert.equal(previewOnly.sample,undefined);
  await trial(sampleApproval(previewOnly),409);
  const good={...plugin,source:'()=>({layers:[{type:"circle",id:"stamp",r:10}]})'};
  const review=await reviewEngine(false,good);
  const approval=sampleApproval(review);
  for (const patch of [{approve:false},{approve:1},{input:{brand:'Private'}},{project:'my-film'},{source:good.source}]) {
    await trial({...approval,...patch},400);
  }
  await trial({...approval,engineDigest:'changed'},409);
  const run=()=>request(endpoint+'/sample',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(approval)});
  const winners=await Promise.all([run(),run()]);
  assert.deepEqual(winners.map(result=>result.status).sort(),[200,409]);
  await Promise.all(winners.map(result=>result.json()));
  const old=sampleApproval(await reviewEngine(false,good));
  await call({action:'install',token:review.token,engineDigest:approval.engineDigest});
  await trial(approval,409);
  await trial(old,409);
  const update=sampleApproval(await reviewEngine(false,good));
  await call({action:'disable',id:'mosaic'});
  await call({action:'enable',id:'mosaic'});
  await trial(update,409);
});

test('stopping a package trial kills the worker without installing or blocking a fresh review',{timeout:8000},async()=>{
  const review=await reviewEngine(false,{...plugin,source:'()=>{while(true){}}'});
  const controller=new AbortController();
  const workers=channel('child_process');
  let stopped:Promise<NodeJS.Signals|null>|undefined;
  function watch(event:unknown) {
    const child=(event as {process:ChildProcess}).process;
    child.once('spawn',()=>{
      if (!child.spawnargs.some(arg=>arg.endsWith('/engineWorker.ts'))) return;
      stopped=new Promise(resolve=>child.once('exit',(_,signal)=>resolve(signal)));
      controller.abort();
    });
  }
  workers.subscribe(watch);
  try {
    await assert.rejects(request(endpoint+'/sample',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(sampleApproval(review)),signal:controller.signal}),{name:'AbortError'});
    const signal=await stopped;
    assert.ok(signal==='SIGTERM' || signal==='SIGKILL','The cancelled worker should exit by signal');
  } finally {
    workers.unsubscribe(watch);
  }
  assert.deepEqual(await call(),[]);
  const other=await reviewEngine(false,{...plugin,permissions:['pictures'],
    source:'({pictures})=>({layers:[{type:"image",id:"one",src:pictures[1],width:40,height:40}]})'});
  const scene=validateScene(await trial(sampleApproval(other)));
  assert.deepEqual(scene.layers[0],{type:'image',id:'one',src:'pictures/camera-00000002.png',width:40,height:40});
});

test('an expired, unsupported or invalid package trial leaves the library untouched',async t=>{
  for (const source of ['()=>({unsupported:true})','()=>({layers:[]})',plugin.source]) {
    const review=await reviewEngine(false,{...plugin,source});
    await trial(sampleApproval(review),400);
    await trial(sampleApproval(review),409);
  }
  const expired=await reviewEngine();
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+6*60_000);
  await trial(sampleApproval(expired),409);
  assert.deepEqual(await call(),[]);
});

test('standalone engines require their own confirmation and never return code to the editor',async()=>{
  for (const engineDigest of [undefined,'bogus']) {
    const {token,skill}=await reviewEngine();
    assert.equal(skill.id,'mosaic');
    assert.equal(skill.instructions,'');
    assert.deepEqual(skill.engine?.permissions,['brand']);
    assert.doesNotMatch(JSON.stringify(skill),/Never run/);
    await call({action:'install',token,engineDigest},409);
    assert.deepEqual(await installedSkills(),[]);
  }
  const {token,skill}=await reviewEngine();
  const [installed]=await call({action:'install',token,engineDigest:skill.engine!.digest});
  assert.deepEqual(installed.engine,skill.engine);
  assert.doesNotMatch(JSON.stringify(installed),/Never run/);
  assert.doesNotMatch(JSON.stringify(await call()),/Never run/);
});

test('a hybrid skill can install just the guides or pin a reviewed engine and roll back permission changes',async()=>{
  const first=await reviewEngine(true);
  const [guides]=await install(first);
  assert.equal(guides.instructions,'Use bold type.');
  assert.equal(guides.engine,undefined);
  assert.match(guides.engineUnavailable!,/guides were installed/);
  assert.deepEqual(guides.omitted,['cue-engine.json']);
  assert.doesNotMatch(await fs.readFile(path.join(state,'skills.json'),'utf8'),/Never run/);
  const {token,skill}=await reviewEngine(true);
  const [both]=await call({action:'install',token,replace:guides.id,engineDigest:skill.engine!.digest});
  assert.deepEqual(both.engine,skill.engine);
  assert.ok(both.files.includes('cue-engine.json'));
  assert.deepEqual(both.omitted,[]);
  assert.equal(both.engineUnavailable,undefined);
  const update=await reviewEngine(true,{...plugin,permissions:['pictures']});
  assert.notEqual(update.skill.engine?.digest,skill.engine?.digest);
  await call({action:'install',token:update.token,replace:guides.id,engineDigest:skill.engine!.digest},409);
  assert.deepEqual((await call())[0].engine,both.engine);
  const [old]=await call({action:'rollback',id:guides.id,version:both.version,previous:guides.version});
  assert.equal(old.engine,undefined);
  assert.equal(old.instructions,guides.instructions);
});

test('unsupported engines stay inert with an explanation and only usable guidance can still install',async()=>{
  const bad={...plugin,api:100};
  const {skill}=await reviewEngine(true,bad);
  assert.equal(skill.engine,undefined);
  assert.match(skill.engineUnavailable!,/incompatible/i);
  const file={path:'cue-engine.json',text:JSON.stringify(bad)};
  await call({folder:'kit',files:[file]},400,'/preview');
  await call({folder:'kit',files:[{...file,text:'{'}]},400,'/preview');
});

test('a guides-only confirmation cannot modify an engine added from the same release', async () => {
  const [guides] = await install(await reviewEngine(true));
  const {id, version} = guides;
  const {token, skill} = await reviewEngine(true);
  const engineDigest = skill.engine!.digest;
  const [both] = await call({action:'install', token, replace:id, engineDigest});
  assert.equal(both.version, version);
  const stale = {id, version, engineDigest:null};
  await call(stale, 409, '/previous');
  for (const action of ['disable', 'remove', 'rollback']) await call({...stale, action}, 409);
  const current = {id, version, engineDigest};
  const previous = await call<SkillPackage>(current, 200, '/previous');
  assert.equal(previous.engine, undefined);
  await call({...current, action:'rollback', previous:version, previousEngineDigest:engineDigest}, 409);
  assert.deepEqual(await call(), [both]);
  const [restored] = await call({...current, action:'rollback', previous:version, previousEngineDigest:null});
  assert.deepEqual(restored, guides);
  await call({...current, action:'remove'}, 409);
});

test('keep guides without reinstalling, preserving the off switch and revoking the engine', async () => {
  const {token, skill} = await reviewEngine(true);
  const {id, version} = skill;
  const engineDigest = skill.engine!.digest;
  await call({action:'install', token, engineDigest});
  await call({action:'disable', id, version, engineDigest});
  await call({action:'guides-only', id, version}, 409);
  const [guides] = await call({action:'guides-only', id, version, engineDigest});
  assert.equal(guides.enabled, false);
  assert.equal(guides.engine, undefined);
  assert.equal(guides.instructions, skill.instructions);
  assert.deepEqual(guides.files, ['SKILL.md']);
  assert.deepEqual(guides.omitted, ['cue-engine.json']);
  assert.doesNotMatch(await fs.readFile(path.join(state,'skills.json'),'utf8'), /Never run/);
  await call({action:'guides-only', id, version, engineDigest}, 409);
  const next = await reviewEngine(true);
  const [reinstalled] = await call({action:'install', token:next.token, replace:id, engineDigest});
  assert.deepEqual(reinstalled.engine, skill.engine);
  assert.equal(reinstalled.enabled, false);
  assert.equal(reinstalled.canRollback, true);
  assert.deepEqual(await call({action:'guides-only', id, version, engineDigest}), [guides]);
});

test('an engine-only skill cannot be converted to empty guides', async () => {
  const {token, skill} = await reviewEngine();
  const engineDigest = skill.engine!.digest;
  const initial = await call({action:'install', token, engineDigest});
  await call({action:'guides-only', id:skill.id, version:skill.version, engineDigest}, 409);
  assert.deepEqual(await call(), initial);
});

test('cancelling a GitHub review stops the outstanding download and leaves an installed skill usable',{timeout:6000},async t=>{
  const installed=await install(await preview('Quiet'));
  const client=new AbortController();
  let started!:(signal:AbortSignal)=>void;
  let finish!:()=>void;
  const reading=new Promise<AbortSignal>(resolve=>{started=resolve;});
  const hold=new Promise<void>(resolve=>{finish=resolve;});
  const remote=t.mock.method(globalThis,'fetch',async (_url:string,{signal}:{signal:AbortSignal})=>{
    started(signal);
    await hold;
    signal.throwIfAborted();
    return new Response('a'.repeat(40));
  });
  const incoming=once(server,'request',{signal:AbortSignal.timeout(3000)});
  const response=request(endpoint+'/preview',{method:'POST',signal:client.signal,
    headers:{'Content-Type':'application/json'},body:JSON.stringify({github:'https://github.com/sample/quiet'})});
  const [,res]=await incoming;
  const closed=once(res,'close',{signal:AbortSignal.timeout(3000)});
  const signal=await reading;
  try {
    client.abort();
    await assert.rejects(response,{name:'AbortError'});
    await closed;
    assert.ok(signal.aborted,'The cancelled review is still downloading.');
  } finally {
    finish();
  }
  assert.deepEqual(await call(),installed);
  assert.equal(remote.mock.callCount(),1);
  const next=await preview('Quiet','Updated after cancellation.');
  assert.equal((await install(next,'quiet'))[0].instructions,next.skill.instructions);
});

test('a cancelled folder scan stops before opening the next guide, then a fresh read works',async t=>{
  const {readSkillFolder}=await import('../server/skillFolder.ts');
  const folder=path.join(root,'local');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder,'SKILL.md'),text('Quiet','[Pacing](pacing.md)'));
  await fs.writeFile(path.join(folder,'pacing.md'),'Use longer takes.');
  const scan=new AbortController();
  const open=fs.open;
  const opened=t.mock.method(fs,'open',async (...args:Parameters<typeof open>)=>{
    const handle=await open(...args);
    scan.abort();
    return handle;
  });
  await assert.rejects(readSkillFolder(folder,scan.signal),{name:'AbortError'});
  assert.equal(opened.mock.callCount(),1);
  opened.mock.restore();
  assert.match((await readSkillFolder(folder)).instructions,/Use longer takes/);
  assert.deepEqual(await installedSkills(),[]);
});

const catalog = (id: string) => call<Review>({id}, 200, '/catalog');

test('bundled skills use the reviewed bytes, distinguish guides and engines and stay inert until installed', async () => {
  const day = await catalog('day-in-the-life');
  assert.equal(day.skill.source, 'Cue catalog · day-in-the-life');
  assert.match(day.skill.instructions, /chronolog/i);
  assert.equal(day.skill.engine, undefined);
  assert.equal((await catalog(day.skill.id)).skill.version, day.skill.version);
  const tutorial = await catalog('one-take-tutorial');
  assert.notEqual(tutorial.skill.version, day.skill.version);
  const chapter = await catalog('chapter-labels');
  assert.deepEqual(chapter.skill.engine?.permissions, ['brand']);
  assert.equal('runtime' in chapter.skill, false);
  assert.deepEqual(await installedSkills(), []);
  await install(day);
  const installed = await install(chapter);
  assert.equal(installed[1].engine, undefined);
  const {token, skill} = await catalog(chapter.skill.id);
  const full = await call({action:'install', token, replace:skill.id, engineDigest:skill.engine!.digest});
  assert.equal(full[1].engine?.digest, chapter.skill.engine?.digest);
  assert.equal(full[1].canRollback, true);
  const reverted = await call({action:'rollback',id:skill.id,version:skill.version, previous:skill.version,
    engineDigest:skill.engine!.digest, previousEngineDigest:null});
  assert.equal(reverted[1].engine, undefined);
  assert.equal(reverted[1].instructions, chapter.skill.instructions);
  assert.deepEqual((await call({action:'remove',id:skill.id})).map(entry => entry.id), [day.skill.id]);
});

test('the catalog rejects custom code, unknown packages, private files and user input to demos', async () => {
  for (const body of [{}, {id:'constructor'}, {id:'../private'}, {id:'chapter-labels', source:'1'},
    {id:'day-in-the-life',files:[{path:'SKILL.md',text:'Private'}]}, {id:'one-take-tutorial',dependencies:[]}]) {
    await call(body,400,'/catalog');
  }
  for (const body of [{id:'chapter-labels', index:3},{id:'day-in-the-life',index:0},
    {id:'chapter-labels',index:0,brand:'Private'},{id:'chapter-labels',index:1.5}]) {
    await call(body,400,'/catalog/sample');
  }
  assert.deepEqual(await installedSkills(), []);
});

test('trying a chapter uses the bundled engine in isolation and returns only editable native layers', async () => {
  for (const [index,label] of ['Capture','Arrange','Share'].entries()) {
    const sample = await call<MotionScene>({id:'chapter-labels',index},200,'/catalog/sample');
    const actual = sample.layers.flatMap(layer => layer.type === 'text' ? [layer.text] : []);
    assert.deepEqual(actual, ['0' + (index+1), label]);
    assert.equal(sample.background, undefined);
    assert.equal(sample.layers.some(layer => layer.type === 'image'),false);
    assert.doesNotMatch(JSON.stringify(sample), /=>|file:|https:|pictures\//);
  }
  assert.deepEqual(await installedSkills(), []);
});

test('Chapter labels can be selected by name and saved layers survive removal', async () => {
  const {renderEngineShot, UnsupportedShot} = await import('../server/graphicsPlugin.ts');
  const {token,skill} = await catalog('chapter-labels');
  await call({action:'install',token,engineDigest:skill.engine!.digest});
  const selected = await graphicsEngineFor('$chapter-labels');
  assert.ok(selected);
  assert.equal(selected.skill.version,skill.version);
  const draw = (copy: string) => renderEngineShot({
    engine:selected.engine, film:{edit:emptyEdit(),brief:{...defaultMotion('Test'),copy,mode:'overlay'}},
    shot:{index:1,id:'shot-2',start:120,from:120,frames:120,width:1080,height:1920},
    count:3,seed:1,signal:new AbortController().signal,
  });
  const scene = await draw('Prep|Make   coffee|Pack');
  assert.ok(scene.layers.some(layer => layer.type === 'text' && layer.text === 'Make coffee'));
  await assert.rejects(draw('Prep|A very long heading that would be cut off'), UnsupportedShot);
  await call({action:'remove',id:skill.id});
  assert.equal(await graphicsEngineFor('$chapter-labels'),undefined);
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(scene))).layers,scene.layers);
});

async function simulateCatalogChange(field:'version'|'source'|'instructions'|'engine') {
  const file=path.join(state,'skills.json');
  const entries=JSON.parse(await fs.readFile(file,'utf8'));
  const bundle=entries[0].current;
  if (field==='engine') bundle.runtime.source+=' ';
  else if (field==='source') bundle.source='Cue catalog · no-longer-listed';
  else bundle[field]=field==='version' ? '9'.repeat(64) : 'A different set of instructions.';
  const saved=JSON.stringify(entries);
  await fs.writeFile(file,saved);
  return {file,saved};
}

test('withdrawal blocks the starter demo, open trials, pending installs and both installed variants', async t=>{
  const id='chapter-labels';
  const first=await catalog(id);
  await install(first);
  const {token,skill}=await catalog(id);
  const engineDigest=skill.engine!.digest;
  await call({action:'install',token,replace:id,engineDigest});
  const pending=await catalog(id);
  const release=releases[id][0];
  release.withdrawn='Example moderation decision.';
  t.after(()=>{delete release.withdrawn;});
  const [current]=await call();
  assert.match(current.blocked!,/Example moderation decision/);
  assert.equal(current.enabled,false);
  assert.equal(current.canRollback,false);
  await call({id},400,'/catalog');
  await call({id,index:0},400,'/catalog/sample');
  await call({token:pending.token,engineDigest,approve:true},409,'/sample');
  await call({action:'install',token:pending.token,replace:id},409);
  await call({action:'rollback',id},409);
  await install(await preview(skill.name),id);
  assert.equal((await call())[0].blocked,undefined);
});

test('an unlisted or changed starter cannot run or block recovery', async ()=>{
  for (const field of ['version','source','engine','instructions'] as const) {
    const {token,skill}=await catalog('chapter-labels');
    const {id}=skill;
    await call({action:'install',token,engineDigest:skill.engine!.digest});
    const {file,saved}=await simulateCatalogChange(field);
    const [blocked]=await installedSkills();
    assert.equal(blocked.enabled,false);
    assert.match(blocked.blocked!,/catalog|changed|withdrawn/i);
    assert.equal(await graphicsEngineFor('label chapters',id),undefined);
    await call({action:'enable',id},409);
    await call({action:'guides-only',id,version:blocked.version,engineDigest:blocked.engine?.digest},409);
    assert.equal(await fs.readFile(file,'utf8'),saved);
    assert.deepEqual(await call({action:'remove',id}),[]);
  }
});

test('replacing a withdrawn skill stays off and rollback cannot reactivate it', async ()=>{
  const starter=await catalog('day-in-the-life');
  await install(starter);
  const {id}=starter.skill;
  await simulateCatalogChange('version');
  const [safe]=await install(await catalog(id),id);
  assert.equal(safe.enabled,false);
  assert.equal(safe.canRollback,false);
  assert.equal(safe.blocked,undefined);
  await call({action:'rollback',id},409);
  await call({id,version:safe.version},409,'/previous');
  assert.equal((await call({action:'enable',id}))[0].enabled,true);
});

test('a withdrawn active version can roll back to reviewed local guidance, initially off', async ()=>{
  const {skill}=await catalog('day-in-the-life');
  await install(await preview(skill.name));
  await install(await catalog(skill.id),skill.id);
  await simulateCatalogChange('version');
  const [replacement]=await install(await catalog(skill.id),skill.id);
  assert.equal(replacement.canRollback,true);
  const [restored]=await call({action:'rollback',id:skill.id});
  assert.equal(restored.enabled,false);
  assert.equal(restored.blocked,undefined);
  assert.ok(restored.source.startsWith('Local folder'));
});

for (const [feature,change] of Object.entries({
  api:{api:2},operation:{operation:'measure-color'},permission:{permissions:['brand','swatches']},
})) test('an unsupported engine '+feature+' on disk disables that skill alone and preserves its last good rollback', async ()=>{
  const {token,skill}=await catalog('chapter-labels');
  const {id}=skill;
  await install({token,skill});
  const full=await catalog(id);
  await call({action:'install',token:full.token,replace:id,engineDigest:skill.engine!.digest});
  await install(await preview('Other'));
  const file=path.join(state,'skills.json');
  const entries=JSON.parse(await fs.readFile(file,'utf8'));
  Object.assign(entries[0].current.runtime,change);
  const original=JSON.stringify(entries);
  await fs.writeFile(file,original);

  const [blocked,unrelated]=await call();
  assert.equal(blocked.enabled,false);
  assert.equal(blocked.engine,undefined);
  assert.equal('runtime' in blocked,false);
  assert.match(blocked.blocked!,/incompatible/i);
  assert.equal(blocked.canRollback,true);
  assert.equal(unrelated.enabled,true);
  assert.equal(await graphicsEngineFor('chapters',id),undefined);
  await call({action:'enable',id},409);
  assert.equal(await fs.readFile(file,'utf8'),original);
  await call({action:'disable',id:unrelated.id});
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8'))[0],entries[0]);
  const query={id,version:skill.version,engineDigest:null};
  const safe=await call<SkillPackage>(query,200,'/previous');
  const [restored]=await call({action:'rollback',...query,previous:safe.version,previousEngineDigest:null});
  assert.equal(restored.enabled,false);
  assert.equal(restored.blocked,undefined);
  assert.equal(restored.instructions,skill.instructions);
});

type TimingReview={token:string; input:typeof timingSample};
async function installAnalysis(source=analyzer.source) {
  const {skill,token}=await reviewEngine(false,{...analyzer,source});
  const engineDigest=skill.engine!.digest;
  await call({action:'install',token,engineDigest});
  return {id:skill.id,version:skill.version,engineDigest,input:{fps:25,frames:[5,9,45]}};
}
const analyzePreview=(body:unknown,status=200)=>call<TimingReview>(body,status,'/timing/review');
const analyze=(token:string,status=200)=>call<TimingNote[]>({token,approve:true},status,'/timing/run');

test('Pacing check previews two flags and can add or remove local analysis independently of the guide',async()=>{
  const id='pacing-check';
  const preview=await catalog(id);
  assert.deepEqual(preview.sample,timingSample);
  assert.deepEqual(await trial(sampleApproval(preview)),[{shot:2,flag:'brief'},{shot:4,flag:'long'}]);
  await call({id,index:0},400,'/catalog/sample');
  const [guide]=await install(preview);
  assert.ok(guide.enabled && guide.instructions && !guide.engine && !guide.blocked);
  const {token,skill}=await catalog(id);
  const engineDigest=skill.engine!.digest;
  const [full]=await call({action:'install',token,replace:id,engineDigest});
  assert.equal(full.engine?.operation,'analyze-timing');
  assert.equal(await graphicsEngineFor('check pacing',id),undefined);
  const input={fps:24,frames:[7,8,95,96,24,24,24,24]};
  const review=await analyzePreview({id,version:skill.version,engineDigest,input});
  assert.deepEqual(await analyze(review.token),[{shot:1,flag:'brief'},{shot:4,flag:'long'},{shot:7,flag:'repeated'}]);
  const [restored]=await call({action:'rollback',id,version:skill.version,previous:skill.version,
    engineDigest,previousEngineDigest:null});
  assert.equal(restored.engine,undefined);
  assert.equal(restored.instructions,guide.instructions);
  assert.ok(restored.enabled && !restored.blocked);
  assert.deepEqual(await call({action:'remove',id}),[]);
});

test('one timing approval can inspect only the durations and installed code reviewed',async()=>{
  const pick=await installAnalysis();
  const unchanged=await call();
  for (const patch of [{path:'file'},{input:{...pick.input,clips:[]}},{input:{fps:99,frames:[-1]}}]) {
    await analyzePreview({...pick,...patch},400);
  }
  for (const patch of [{id:'another'},{engineDigest:'different'},{version:'another'}]) {
    await analyzePreview({...pick,...patch},409);
  }
  const {token,input}=await analyzePreview(pick);
  assert.deepEqual(input,pick.input);
  for (const extra of [{approve:false},{input:timingSample},{source:'()=>[]'},{path:'/'}]) {
    await call({token,approve:true,...extra},400,'/timing/run');
  }
  const send=()=>request(endpoint+'/timing/run',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({token,approve:true})});
  const responses=await Promise.all([send(),send()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await responses.find(r=>r.ok)!.json(),[{shot:1,flag:'brief'}]);
  await analyze(token,409);
  assert.deepEqual(await call(),unchanged);
});

test('expired, removed and disabled timing reviews stay revoked after restoration',async t=>{
  let pick=await installAnalysis();
  const first=await analyzePreview(pick);
  await call({id:pick.id,action:'disable'});
  await analyzePreview(pick,409);
  await call({id:pick.id,action:'enable'});
  await analyze(first.token,409);
  const second=await analyzePreview(pick);
  await call({id:pick.id,action:'remove'});
  pick=await installAnalysis();
  await analyze(second.token,409);
  const {token}=await analyzePreview(pick);
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+6*60_000);
  await analyze(token,409);
});

test('revoking access during analysis stops the active worker and discards the result',{timeout:8000},async()=>{
  const pick=await installAnalysis('()=>{while(true){}}');
  const {token}=await analyzePreview(pick);
  const workers=channel('child_process');
  let ready:()=>void;
  const started=new Promise<void>(resolve=>{ready=resolve;});
  let stopped:Promise<NodeJS.Signals|null>|undefined;
  function watch(event:unknown) {
    const child=(event as {process:ChildProcess}).process;
    child.once('spawn',()=>{
      if (!child.spawnargs.some(arg=>arg.endsWith('/engineWorker.ts'))) return;
      stopped=new Promise(resolve=>child.once('exit',(_,signal)=>resolve(signal)));
      ready();
    });
  }
  workers.subscribe(watch);
  try {
    const running=analyze(token,409);
    await Promise.race([started,running.then(()=>assert.fail('The analyzer never started'))]);
    const [skill]=await call({id:pick.id,action:'disable'});
    assert.equal(skill.enabled,false);
    await running;
    const signal=await stopped;
    assert.ok(signal==='SIGTERM' || signal==='SIGKILL');
  } finally { workers.unsubscribe(watch); }
});

test('updates and rollback revoke timing approval without invalidating unrelated reviews',async()=>{
  const pick=await installAnalysis();
  const first=await analyzePreview(pick);
  await install(await preview('Other'));
  assert.deepEqual(await analyze(first.token),[{shot:1,flag:'brief'}]);
  const old=await analyzePreview(pick);
  const update=await reviewEngine(false,{...analyzer,version:'1.1.0',source:'()=>[]'});
  const engineDigest=update.skill.engine!.digest;
  await call({action:'install',token:update.token,replace:pick.id,engineDigest});
  await analyze(old.token,409);
  await analyzePreview(pick,409);
  const next=await analyzePreview({...pick,version:update.skill.version,engineDigest});
  await call({action:'rollback',id:pick.id});
  await analyze(next.token,409);
  assert.deepEqual(await analyze((await analyzePreview(pick)).token),[{shot:1,flag:'brief'}]);
});

test('failed analyzer output spends only the approval and leaves the library untouched',async()=>{
  const pick=await installAnalysis('()=>[{shot:1,flag:"brief",remove:true}]');
  const before=await fs.readFile(path.join(state,'skills.json'));
  const {token}=await analyzePreview(pick);
  await analyze(token,400);
  await analyze(token,409);
  assert.deepEqual(await fs.readFile(path.join(state,'skills.json')),before);
});
