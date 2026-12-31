import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, beforeEach, test} from 'node:test';
import express from 'express';
import type {InstalledSkill, SkillPackage} from '../shared/skillLibrary.ts';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-skills-'));
const state = path.join(root, 'state');
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: state});
const {installedSkills, registerSkillLibrary} = await import('../server/skillLibrary.ts');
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

type Review = {token: string; skill: SkillPackage};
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
