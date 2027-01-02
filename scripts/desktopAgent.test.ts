import type {EngineReview} from '../shared/engineReview.ts';
import {selectSkills} from '../shared/skillRouting.ts';
import type {InstalledSkill} from '../shared/skillLibrary.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {request} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, beforeEach, test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import express from 'express';
import {MODELS, type AgentReply} from '../shared/assistant.ts';
import type {DesktopReply, DesktopRequest, RequestPreview} from '../shared/desktopAgent.ts';
import type {DesktopProject, DesktopVideo} from '../shared/desktopLibrary.ts';
import {STARTER_STYLES} from '../shared/desktopStyle.ts';
import {defaultMotion, type MotionProposal, type MotionRequest} from '../shared/motionBrief.ts';
import type {EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue-agent-')));
after(() => fs.rm(root, {recursive: true, force: true}));
Object.assign(process.env, {
  CUE_TEST_ROOT: root, CUE_DESKTOP_ROOT: root, STUDIO_REPO: root,
  HOME: root, TMPDIR: root, STUDIO_STATE: path.join(root, 'state'),
});
const {runProvider} = await import('../server/assistantProvider.ts');

const bin = path.join(root, '.local/bin');
const log = path.join(root, 'calls');
type Call = {args: string[]; input: string; cwd: string; images: string[]};
async function calls(): Promise<Call[]> {
  return (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function install({provider = 'codex', status, send, reply = {text: 'Advice'}}: {
  provider?: 'codex' | 'claude'; status?: string; send?: string; reply?: object;
} = {}): Promise<void> {
  const claude = provider === 'claude';
  const ready = claude ? 'console.log(JSON.stringify({loggedIn:true}))' : 'console.error("Logged in using ChatGPT")';
  const output = claude ? {result: JSON.stringify(reply)} : {type: 'item.completed', item: {type: 'agent_message', text: JSON.stringify(reply)}};
  await fs.writeFile(path.join(bin, provider), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const cwd = process.cwd();
const input = fs.readFileSync(0, 'utf8');
const images = fs.readdirSync(cwd).sort().map(name => fs.readFileSync(name, 'base64'));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, cwd, input, images}) + '\\n');
if (args[1] === 'status') { ${status ?? ready} }
else { ${send ?? 'console.log(JSON.stringify(' + JSON.stringify(output) + '))'} }
`, {mode: 0o755});
}

beforeEach(async () => {
  await fs.rm(bin, {recursive: true, force: true});
  await fs.mkdir(bin, {recursive: true});
  await fs.writeFile(log, '');
  assert.deepEqual(await api('sharing', enabled), {ok: true});
});

const {registerDesktopLibrary, importDesktopMedia} = await import('../server/desktopLibrary.ts');
const {projectPath} = await import('../server/paths.ts');
const {editHash, turnFile} = await import('../server/chat.ts');
const {registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');
const {registerDesktopAgent} = await import('../server/desktopAgent.ts');
const {registerMaskCorrections} = await import('../server/maskCorrections.ts');
const app = express();
app.use(express.json());
await registerDesktopLibrary(app);
registerDesktopAgent(app);
const {registerSkillLibrary} = await import('../server/skillLibrary.ts');
app.use('/api/desktop/skills', (_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
registerSkillLibrary(app);
app.use('/api/desktop/videos/:id/mask-corrections', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
registerMaskCorrections(app);
const socket = path.join(root, 'agent.sock');
const server = app.listen(socket);
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
// Exercise the actual HTTP routes without opening a network port.
function post(route: string, body?: unknown, method = 'POST', socketPath = socket): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request({socketPath, path: '/api/desktop/' + route, method, headers: {'Content-Type': 'application/json'}}, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {status: res.statusCode, headers: res.headers as HeadersInit})));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function api<T>(route: string, body?: unknown): Promise<T> {
  const response = await post(route, body);
  if (response.status !== 200) assert.fail(route + ' returned ' + response.status + ' ' + await response.text());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

const preview = (body: DesktopRequest): Promise<RequestPreview> => api('requests', body);
const dispatch = (id: string): string => 'requests/' + id + '/send';
const cancel = (id: string): Promise<Response> => post('requests/' + id, undefined, 'DELETE');
const all = {details: true, transcript: true, frames: true, notes: true, history: true};
const none = {details: false, transcript: false, frames: false, notes: false, history: false};
const enabled = {allowFrames: true, allowTranscript: true};
const disabled = {allowFrames: false, allowTranscript: false};
const video = (projectId: string, mediaIds: string[] = []): Promise<DesktopVideo> =>
  api('videos', {title: 'TitleSecret', projectId, mediaIds});
const project = (): Promise<DesktopProject> => api('projects', {title: 'ProjectSecret'});

async function draft(id: string): Promise<DesktopRequest> {
  return {
    project: id, conversation: randomUUID(), turn: randomUUID(),
    message: '  Make a tighter cut.\nKeep "this" part.  ', selection: null,
    base: editHash(await fs.readFile(projectPath(id, 'edit.json'), 'utf8')),
    model: 'gpt-6-luna', policy: 'Review', sharing: none, history: [],
  };
}

test('dispatch can be revoked after CLI login and before any prompt reaches the process', async () => {
  await install();
  await assert.rejects(runProvider({
    model: MODELS.find(m => m.provider === 'Codex')!, prompt: 'Do not send', samples: [],
    signal: new AbortController().signal, beforeDispatch: async () => { throw new Error('revoked'); },
  }), /revoked/);
  assert.deepEqual((await calls()).map(call => call.input), ['']);
});

test('preview is local, sending uses the exact preview once and no project or conversation identifiers', async () => {
  const body = await draft((await video((await project()).id)).id);
  await install();
  const result = await preview(body);
  assert.deepEqual(await calls(), []);
  assert.deepEqual(result.frames, []);
  assert.equal(result.model, body.model);
  assert.ok(result.expiresAt > Date.now());
  assert.ok(result.prompt.includes(JSON.stringify(body.message)));
  for (const secret of [body.project, body.turn, body.conversation, body.base, root, 'TitleSecret', 'ProjectSecret']) {
    assert.ok(!result.prompt.includes(secret), secret);
  }
  const results = await Promise.all([post(dispatch(result.id)), post(dispatch(result.id))]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 410]);
  const [status, sent] = await calls();
  assert.deepEqual(status.args, ['login', 'status']);
  assert.equal(status.input, '');
  assert.deepEqual(status.images, []);
  assert.equal(sent.input, result.prompt);
  assert.deepEqual(sent.images, []);
  assert.equal((await calls()).length, 2);
});

test('send rejects overrides and cancellation revokes the preview before login', async () => {
  await install();
  const body = await draft((await video((await project()).id)).id);
  const {id} = await preview(body);
  assert.equal((await post(dispatch(id), {message: 'changed'})).status, 400);
  assert.equal((await cancel(id)).status, 200);
  assert.equal((await post(dispatch(id))).status, 410);
  assert.deepEqual(await calls(), []);
});

test('signed-out status has no draft, no fallback, no private diagnostics and consumes the token', async () => {
  await install({provider: 'claude'});
  await install({status: 'console.error("Not logged in: private@example.org"); process.exitCode = 1;'});
  const {id} = await preview(await draft((await video((await project()).id)).id));
  const response = await post(dispatch(id));
  assert.equal(response.ok, false);
  const error = await response.text();
  assert.match(error, /sign in.*Codex/i);
  assert.doesNotMatch(error, /private|@example|tighter/);
  assert.equal((await post(dispatch(id))).status, 410);
  assert.deepEqual((await calls()).map(call => call.input), ['']);
});

test('a conversation stays with its original video across a fresh router and identical sibling cuts', async () => {
  const owner = await project();
  const source = await draft((await video(owner.id)).id);
  const sibling = await draft((await video(owner.id)).id);
  assert.equal(source.base, sibling.base);
  await install();
  const {id} = await preview(source);
  await api(dispatch(id), {});
  const reopened = express();
  reopened.use(express.json());
  registerDesktopAgent(reopened);
  const otherSocket = path.join(root, 'reopened.sock');
  const other = reopened.listen(otherSocket);
  await once(other, 'listening');
  try {
    const response = await post('requests', {...sibling, conversation: source.conversation}, 'POST', otherSocket);
    assert.equal(response.status, 409);
  } finally {
    other.close();
    other.closeAllConnections();
  }
});

test('preview expires without starting either tool', async t => {
  await install();
  const request = await draft((await video((await project()).id)).id);
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const {id, expiresAt} = await preview(request);
  t.mock.timers.setTime(expiresAt);
  assert.equal((await post(dispatch(id))).status, 410);
  assert.deepEqual(await calls(), []);
});

function recordingSample(color: string, seconds = 2): Buffer {
  return execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=64x96:d=${seconds}:r=30`,
    '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
}
const sample = recordingSample('black');
const otherSample = recordingSample('blue');

async function footage() {
  const owner = await project();
  const source = await importDesktopMedia(owner.id, 'FileSecret.mp4', Readable.from([sample]));
  const videoId = (await video(owner.id, [source.mediaId])).id;
  const file = projectPath(videoId, 'edit.json');
  const edit: EditDoc = {
    version: 2, fps: 30, width: 1080, height: 1920, notes: 'NoteSecret',
    clips: [{id: 'ClipSecret', src: source.src, in: 0, out: 1.8, note: 'ClipNoteSecret'}],
    texts: [{kind: 'caption', id: 'TextSecret', text: 'SpokenSecret again', clip: 'ClipSecret', note: 'TextNoteSecret',
      follow: {type: 'highlight', at: [0.05, 0.5]}}],
    comments: [{id: 'CommentIdSecret', text: 'CommentSecret', clip: 'ClipSecret'}],
  };
  await fs.writeFile(file, JSON.stringify({...edit, unknown: 'UnknownSecret'}));
  const info = await fs.stat(projectPath(videoId, source.src));
  const speech = {
    key: 'raw:' + info.size + ':' + info.mtimeMs,
    words: [{text: 'CachedSecret', from: 0.1, to: 0.2}, {text: 'LaterSecret', from: 1.2, to: 1.3}],
  };
  await fs.writeFile(projectPath(videoId, '.studio/speech.json'), JSON.stringify({[source.src]: speech}));
  const body: DesktopRequest = {
    ...await draft(videoId), selection: {kind: 'clip', id: 'ClipSecret'},
    guidance: 'GuidanceSecret', history: [{role: 'assistant', text: 'ForeignSecret'}],
  };
  const protect = async (): Promise<void> => {
    const sibling = await video(owner.id, [source.mediaId]);
    const masked = {...edit, clips: [{...edit.clips[0], blur: [{x: 0, y: 0, w: 1, h: 1}]}]};
    await fs.writeFile(projectPath(sibling.id, 'edit.json'), JSON.stringify(masked));
    await registerSourcePrivacy(sibling.id, masked);
  };
  return {body, owner, edit, file, source, protect};
}

test('a confirmed correction to the original mask state still invalidates a prepared request', async () => {
  const {body, edit} = await footage();
  await install();
  const pending = await preview(body);
  await registerSourcePrivacy(body.project, {...edit, clips: [{...edit.clips[0], blur: [{x: 0, y: 0, w: 1, h: 1}]}]});
  const path = 'videos/' + body.project + '/mask-corrections/';
  const {choices} = await api<{choices: {token: string}[]}>(path + 'review', {base: body.base});
  await api(path + 'confirm', {base: body.base, token: choices[0].token, confirm: true});
  assert.equal((await post(dispatch(pending.id))).status, 409);
  assert.deepEqual(await calls(), []);
  await preview(body);
});

test('details disclose only safe aliases and typed fields despite word echoes in every free-form field', async () => {
  const {body} = await footage();
  const off = await preview(body);
  assert.doesNotMatch(off.prompt, /Secret|source1|clip1|text1/);
  const result = await preview({...body, sharing: {...all, transcript: false, frames: false}});
  assert.deepEqual(result.frames, []);
  assert.doesNotMatch(result.prompt, /Secret/);
  assert.match(result.prompt, /"wordCount":2/);
  assert.match(result.prompt, /"selection":\{"kind":"clip","id":"clip1"\}/);
  assert.match(result.prompt, /"src":"source1"/);
  assert.match(result.prompt, /"op":"draw"/);
  assert.deepEqual(await calls(), []);
});

const contextOf = ({prompt}: RequestPreview) => JSON.parse(prompt.trim().split('\n').at(-1)!);

const sketch = (input:MotionRequest):Promise<MotionProposal> => api('motion/draft',input);

function motionRequest({project,base,brief,conversation,motionPreview,reference}:MotionRequest):DesktopRequest {
  assert.ok(conversation);
  return {project,base,conversation,motionPreview,turn:randomUUID(),message:brief.message,motion:brief,
    model:'gpt-6-luna',policy:'Review',selection:null,history:[],sharing:{...none,details:true},
    ...(reference && {reference:{kind:'file',id:reference,frames:!!brief.stills.length}})};
}

function revision(input:MotionRequest, prior:MotionProposal, message:string, index=0, layer?:string):MotionRequest {
  assert.ok(prior.previewId);
  return {...input,motionPreview:prior.previewId,brief:{...input.brief,mode:'revise',message,stills:[],
    target:{scene:prior.after.scenes![index].id,layer}}};
}

test('motion previews support successive reviewed and local changes, retries and exact apply checks',async()=>{
  const {project:id,conversation,base} = await draft((await video((await project()).id)).id);
  const file = projectPath(id,'edit.json');
  const original = await fs.readFile(file,'utf8');
  const input = {project:id,base,conversation,brief:defaultMotion('Make a two second launch film for Cue.')};
  const first = await sketch(input);
  const request = revision(input,first,'Change the background to #aa55ee.');
  await install({reply:{background:'#aa55ee'}});
  const prepared = await preview(motionRequest(request));
  assert.equal(contextOf(prepared).selection.background,first.after.scenes![0].background);
  assert.deepEqual(await calls(),[]);
  for (const token of [id,conversation,first.previewId!,base]) assert.ok(!prepared.prompt.includes(token));
  const {motion:second} = await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(second?.previewId);
  assert.equal(second.after.scenes![0].background,'#aa55ee');
  assert.deepEqual(second.after.scenes!.slice(1),first.after.scenes!.slice(1));
  assert.deepEqual(await api('motion/draft',{...request,check:second.scope}),{ok:true});
  assert.equal((await sketch(request)).scope,second.scope);
  const followup = revision(input,second,'Make the background #00abab.',1);
  const third = await sketch(followup);
  assert.ok(third.previewId);
  assert.equal(new Set([first.previewId,second.previewId,third.previewId]).size,3);
  assert.deepEqual(third.after.scenes![0],second.after.scenes![0]);
  assert.equal(third.after.scenes![1].background,'#00abab');
  assert.deepEqual(await api('motion/draft',{...followup,check:third.scope}),{ok:true});
  for (const motionPreview of [undefined,first.previewId,third.previewId]) {
    assert.equal((await post('motion/draft',{...followup,motionPreview,check:third.scope})).status,409);
  }
  const branch = await sketch(revision(input,first,'Make the background #112233.',1));
  assert.deepEqual(branch.after.scenes![0],first.after.scenes![0]);
  assert.equal(branch.after.scenes![1].background,'#112233');
  assert.equal(await fs.readFile(file,'utf8'),original);
  assert.equal((await calls()).length,2);
});

test('a reviewed suggestion is context for one request and cannot retarget a revision',async()=>{
  const {project:id,conversation,base} = await draft((await video((await project()).id)).id);
  const input = {project:id,base,conversation,brief:defaultMotion('Make a launch film for Cue.')};
  const first = await sketch(input);
  const request = motionRequest(revision(input,first,'Use your suggested background.',2));
  const motionSuggestion = 'Shot 1 sets the pace. Keep it. Change the background to blue here.';
  for (const invalid of [true,'','A'.repeat(30001),{scene:1}]) {
    assert.equal((await post('requests',{...request,motionSuggestion:invalid})).status,400);
  }
  for (const invalid of [{policy:'Edit'},{motion:undefined,motionPreview:undefined}]) {
    assert.equal((await post('requests',{...request,motionSuggestion,...invalid})).status,400);
  }
  await install({reply:{background:'#1122ff'}});
  const prepared = await preview({...request,motionSuggestion});
  const context = contextOf(prepared);
  assert.equal(context.suggestion,motionSuggestion);
  assert.equal(context.request,request.message);
  assert.equal(context.selection.name,first.after.scenes![2].name);
  const {motion} = await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(motion?.after.scenes);
  assert.deepEqual(motion.after.scenes[0],first.after.scenes![0]);
  assert.equal(motion.after.scenes[2].background,'#1122ff');
  assert.equal(contextOf(await preview({...request,turn:randomUUID()})).suggestion,undefined);
});

test('motion questions use the pending shot and cannot produce an edit, even if the model tries',async()=>{
  const {project:id,conversation,base} = await draft((await video((await project()).id)).id);
  const file = projectPath(id,'edit.json');
  const saved = await fs.readFile(file,'utf8');
  const input = {project:id,base,conversation,brief:defaultMotion('Make a launch film for Cue.')};
  const first = await sketch(input);
  const question = motionRequest(revision(input,first,'Why this background?'));
  const text = 'The cooler background gives the logo contrast.';
  await install({reply:{text,background:'#aa55ee',operations:[{op:'remove'}]}});
  const prepared = await preview({...question,policy:'Ask',direction:{mode:'direct',locks:[]}});
  assert.equal(contextOf(prepared).selection.background,first.after.scenes![0].background);
  assert.doesNotMatch(prepared.prompt,/Make each shot|Design an original animation/);
  assert.deepEqual(prepared.frames,[]);
  assert.deepEqual(await api(dispatch(prepared.id)),{type:'studio_reply',role:'Director',text});
  const followUp = {...motionRequest(revision(input,first,'How would that help?')),policy:'Ask' as const};
  const quoted = await preview({...followUp,motionSuggestion:text});
  assert.equal(contextOf(quoted).suggestion,text);
  assert.deepEqual(contextOf(quoted).selection,contextOf(prepared).selection);
  assert.deepEqual(quoted.frames,[]);
  assert.deepEqual(await api(dispatch(quoted.id)),{type:'studio_reply',role:'Director',text});
  assert.equal(contextOf(await preview({...followUp,turn:randomUUID()})).suggestion,undefined);
  const second = await sketch(revision(input,first,'Make the background #e4b844.',1));
  assert.deepEqual(second.after.scenes![0],first.after.scenes![0]);
  assert.equal(second.after.scenes![1].background,'#e4b844');
  assert.equal(await fs.readFile(file,'utf8'),saved);
  assert.equal((await post('requests',{...question,policy:'Edit'})).status,400);
});

test('motion previews reject a provider document replacement and preserve the original layer for retry',async()=>{
  const {project:id,conversation,base} = await draft((await video((await project()).id)).id);
  const input = {project:id,conversation,base,brief:defaultMotion('Animate the mark.')};
  const first = await sketch(input);
  const request = revision(input,first,'Make the mark teal.',0,'mark');
  const body = motionRequest(request);
  await install({reply:{layer:{fill:'#0d9488'},after:{scenes:[]}}});
  const prepared = await preview(body);
  assert.equal((await post(dispatch(prepared.id))).status,422);
  const retry = await sketch(request);
  assert.equal(retry.after.scenes![0].layers[0].fill,'#0d9488');
  const invalid = {...request,brief:{...request.brief,target:{scene:'missing'}}};
  assert.equal((await post('motion/draft',invalid)).status,422);
  assert.equal((await post('requests',motionRequest(invalid))).status,422);
});

test('motion previews reject crossed conversations, arbitrary documents and stale sends before login',async()=>{
  const owner = await project();
  const {project:id,conversation,base} = await draft((await video(owner.id)).id);
  const sibling = await draft((await video(owner.id)).id);
  assert.equal(base,sibling.base);
  const input = {project:id,base,conversation,brief:defaultMotion('Animate the mark.')};
  const first = await sketch(input);
  assert.equal((await post('motion/draft',{...input,conversation:randomUUID(),check:first.scope})).status,409);
  const request = revision(input,first,'Make the mark #bb33dd.',0,'mark');
  const body = motionRequest(request);
  for (const replaced of [{conversation:randomUUID()},{project:sibling.project},{motionPreview:randomUUID()},
    {base:'0123456789ab'}]) {
    assert.equal((await post('motion/draft',{...request,...replaced})).status,409);
    assert.equal((await post('requests',{...body,...replaced})).status,409);
  }
  for (const invalid of [{conversation:undefined},{motionPreview:first.after},{after:first.after},
    {brief:input.brief},{brief:{...request.brief,target:undefined}}]) {
    assert.equal((await post('motion/draft',{...request,...invalid})).status,400);
  }
  for (const invalid of [{motion:undefined},{motion:input.brief},{motion:{...request.brief,target:undefined}},
    {motionPreview:first.after},{draft:first.after},{sharing:all}]) {
    assert.equal((await post('requests',{...body,...invalid})).status,400);
  }
  const edited = await sketch(request);
  const prepared = await preview(body);
  const file = projectPath(id,'edit.json');
  await fs.appendFile(file,' ');
  assert.equal((await post(dispatch(prepared.id))).status,409);
  assert.equal((await post('motion/draft',{...request,check:edited.scope})).status,409);
  assert.equal((await post('motion/draft',{...request,base:editHash(await fs.readFile(file,'utf8'))})).status,409);
  assert.deepEqual(await calls(),[]);
});

test('motion previews expire and evict older drafts without reverting to the saved cut',async t=>{
  const {project:id,base,conversation} = await draft((await video((await project()).id)).id);
  const input = {project:id,base,conversation,brief:defaultMotion('Animate the mark.')};
  const first = await sketch(input);
  const earlier = revision(input,first,'Make the background teal.');
  const unused = await sketch(input);
  for (let index=0;index<30;index++) await sketch(input);
  const latest = await sketch(earlier);
  assert.deepEqual(await api('motion/draft',{...earlier,check:latest.scope}),{ok:true});
  assert.equal((await post('motion/draft',revision(input,unused,'Make the background red.'))).status,409);
  const request = revision(input,latest,'Make the background pink.');
  const {id:ticket} = await preview(motionRequest(request));
  await cancel(ticket);
  t.mock.timers.enable({apis:['Date'],now:Date.now()+31*60_000});
  assert.equal((await post('motion/draft',request)).status,409);
  assert.equal((await post('requests',motionRequest(request))).status,409);
});

for (const speech of [false,true]) test('a finished revision can still be kept after the parent expires · speech '+speech,async t=>{
  const {body:{project,base,conversation}} = await footage();
  const input:MotionRequest = {project,base,conversation,brief:{...defaultMotion('Animate the mark.'),mode:'overlay',
    word:speech?'CachedSecret':undefined}};
  const first = await sketch(input);
  const next = revision(input,first,'Make the mark blue.',0,'mark');
  delete next.brief.word;
  const result = await sketch(next);
  const keep = {...next,check:result.scope};
  t.mock.timers.enable({apis:['Date'],now:Date.now()+31*60_000});
  assert.equal((await post('motion/draft',next)).status,409);
  assert.deepEqual(await api('motion/draft',keep),{ok:true});
  for (const changed of [{conversation:randomUUID()},{motionPreview:randomUUID()},
    {brief:{...next.brief,message:'Make the mark orange.'}},{check:first.scope}]) {
    assert.equal((await post('motion/draft',{...keep,...changed})).status,409);
  }
  assert.equal((await post('requests',motionRequest(next))).status,409);
  await fs.appendFile(projectPath(project,speech?'.studio/speech.json':'edit.json'),' ');
  assert.equal((await post('motion/draft',keep)).status,409);
  assert.deepEqual(await calls(),[]);
});

test('motion previews retain speech timing without sharing the anchor phrase and reject late source changes',async()=>{
  const {body:{project,base,conversation},file} = await footage();
  const original = await fs.readFile(file,'utf8');
  const input:MotionRequest = {project,base,conversation,brief:{...defaultMotion('Animate the mark.'),mode:'overlay',word:'CachedSecret'}};
  const first = await sketch(input);
  assert.equal(first.after.scenes![0].from,3);
  const next = revision(input,first,'Make the mark blue.',0,'mark');
  delete next.brief.word;
  const second = await sketch(next);
  assert.equal(second.after.scenes![0].from,3);
  const request = revision(next,second,'Move the mark up.',0,'mark');
  const prepared = await preview(motionRequest(request));
  assert.doesNotMatch(prepared.prompt,/Secret/);
  const released = path.join(root,randomUUID());
  const event = {type:'item.completed',item:{type:'agent_message',text:JSON.stringify({layer:{y:200}})}};
  await install({send:untilReleased(released,'console.log(JSON.stringify('+JSON.stringify(event)+'))')});
  const sending = post(dispatch(prepared.id));
  await waitForCalls(2);
  try {
    await fs.appendFile(projectPath(project,'.studio/speech.json'),' ');
  } finally {
    await fs.writeFile(released,'');
  }
  assert.equal((await sending).status,409);
  assert.equal((await post('motion/draft',{...next,check:second.scope})).status,409);
  assert.equal(await fs.readFile(file,'utf8'),original);
});

test('motion previews preserve clip locks when a local revision follows a reviewed draft',async()=>{
  const {body:{project,base,conversation},file} = await footage();
  const brief = defaultMotion('Animate the mark.');
  const {after} = await sketch({project,base,brief:{...brief,mode:'overlay'}});
  const raw = JSON.stringify(after);
  await fs.writeFile(file,raw);
  const input = {project,base:editHash(raw),conversation,brief};
  await install({reply:{scenes:[{name:'Closing',layers:[{type:'circle',id:'dot',r:20}]}]}});
  const prepared = await preview({...motionRequest(input),direction:{mode:'direct',locks:['ClipSecret']}});
  const {motion} = await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(motion?.previewId);
  const locked = revision(input,motion,'Make the mark blue.',0,'mark');
  const refused = await post('motion/draft',locked);
  assert.equal(refused.status,422);
  assert.match(await refused.text(),/locked shot/);
  const allowed = await sketch(revision(input,motion,'Make the dot blue.',1,'dot'));
  assert.deepEqual(allowed.after.scenes![0],after.scenes![0]);
  assert.equal(await fs.readFile(file,'utf8'),raw);
});

test('motion previews keep saved scene locks and reject asset changes, including a logo reassigned as a picture',async()=>{
  const {project:id,base,conversation} = await draft((await video((await project()).id)).id);
  const brief = defaultMotion('Animate the mark.');
  const legacy = await sketch({project:id,base,brief});
  assert.equal(legacy.previewId,undefined);
  assert.deepEqual(await api('motion/draft',{project:id,base,brief,check:legacy.scope}),{ok:true});
  legacy.after.scenes![0].locked = true;
  const raw = JSON.stringify(legacy.after);
  await fs.writeFile(projectPath(id,'edit.json'),raw);
  const logo = 'pictures/mark-a1b2c3d4.png';
  const file = projectPath(id,logo);
  await fs.mkdir(path.dirname(file),{recursive:true});
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=96x64','-frames:v','1',file]);
  const input = {project:id,base:editHash(raw),conversation,brief:{...brief,logo}};
  const first = await sketch(input);
  const locked = revision(input,first,'Make the background teal.');
  assert.equal((await post('motion/draft',locked)).status,422);
  assert.equal((await post('requests',motionRequest(locked))).status,422);
  const request = revision(input,first,'Make the background teal.',1);
  const reassigned = {...request,brief:{...request.brief,logo:undefined,pictures:[logo]}};
  assert.equal((await post('motion/draft',reassigned)).status,409);
  assert.equal((await post('requests',motionRequest(reassigned))).status,409);
  const result = await sketch(request);
  assert.deepEqual(result.after.scenes![0],legacy.after.scenes![0]);
  await fs.appendFile(file,' ');
  assert.equal((await post('motion/draft',{...request,check:result.scope})).status,409);
  assert.equal((await post('requests',motionRequest(request))).status,409);
});

test('edit details distinguish styled cuts without sharing words, preset identity or arbitrary nested data', async () => {
  const {body, edit, file} = await footage();
  const defaults = {...STARTER_STYLES[2], title: 'StyleSecret', instructions: 'DirectionsSecret'};
  const effects = {look: {type: 'film', amount: .4}, move: {type: 'push-in'}, over: [{type: 'grain', amount: .3}]};
  const transition = {type: 'dissolve', dur: .25};
  const caption = {font: 'Caveat', color: '#ba3210', highlight: '#abc000', scale: .8, align: 'left',
    x: .1, y: .55, w: .7, enter: 'rise', exit: 'fade', shake: true};
  const shot = edit.clips[0];
  const raw = JSON.stringify({...edit, preset: defaults, style: defaults.style, clips: [
    {...shot, speed: 2, fadeIn: .15, fadeOut: .2, zoom: {x: .35, y: .6, scale: 1.4, secret: 'ZoomSecret'}},
    {...shot, id:'NextSecret', effects: {...effects, extra: 'LookSecret', look: {...effects.look, note:'GradeSecret'},
      over: [{...effects.over[0], extra:'OverlaySecret'}]}, transition: {...transition, extra: 'TransitionSecret'}},
  ], texts: [{...edit.texts[0], ...caption},
    {...edit.texts[0], id: 'OtherSecret', font: 'FontSecret', color: 'ColorSecret', highlight: 'HighlightSecret'}]});
  await fs.writeFile(file, raw);
  const request = {...body, base: editHash(raw)};
  assert.deepEqual(contextOf(await preview(request)), {request: body.message});
  const result = await preview({...request, sharing: {...none, details:true}});
  assert.doesNotMatch(result.prompt, /Secret/);
  const {edit: details} = contextOf(result);
  for (const [key, value] of Object.entries(caption)) assert.equal(details.texts[0][key], value, key);
  assert.deepEqual(details.clips[0].zoom, {x: .35, y: .6, scale: 1.4});
  assert.deepEqual(details.clips[1].effects, effects);
  assert.deepEqual(details.clips[1].transition, transition);
  assert.deepEqual(details.clips.map((clip: {fromFrame: number; frames: number}) => [clip.fromFrame, clip.frames]), [[0,27], [27,54]]);
  assert.equal(details.clips[0].fadeIn, .15);
  assert.equal(details.clips[0].fadeOut, .2);
  assert.equal(details.preset.pacing, 'Relaxed');
  assert.equal(details.preset.grade, 'film');
  assert.equal(details.preset.font, defaults.font);
  assert.match(result.prompt, /"op":"copyStyle"/);
  assert.deepEqual(await calls(), []);
});

test('all-on includes scoped notes, guidance, captions and cached words but never an unverified assistant reply', async () => {
  const {body} = await footage();
  const {prompt} = await preview({...body, sharing: all});
  for (const expected of ['NoteSecret', 'ClipNoteSecret', 'TextNoteSecret', 'CommentSecret', 'GuidanceSecret', 'SpokenSecret', 'CachedSecret']) {
    assert.ok(prompt.includes(expected), expected);
  }
  assert.doesNotMatch(prompt, /UnknownSecret|FileSecret|CommentIdSecret|ClipSecret|TextSecret|ForeignSecret/);
});

test('a selected range restricts cached speech and frames independently of edit details', async () => {
  const {body} = await footage();
  const range = {from: 0, to: 15};
  const text = await preview({...body, range, sharing: {...none, transcript: true}});
  assert.match(text.prompt, /CachedSecret/);
  assert.doesNotMatch(text.prompt, /LaterSecret|FileSecret|SpokenSecret|NoteSecret/);
  assert.deepEqual(text.frames, []);
  const frames = await preview({...body, range, sharing: {...none, frames: true}});
  assert.equal(frames.frames.length, 1);
  assert.match(frames.frames[0].description, /0\.25s/);
  assert.doesNotMatch(frames.prompt + frames.frames[0].description, /Secret/);
});

for (const withFootage of [false, true]) {
  test('selecting only graphics excludes recording frames and speech with '+(withFootage ? 'earlier' : 'unused')+' footage', async () => {
    const {body, edit, file} = await footage();
    const raw = JSON.stringify({...edit, texts:[], comments:[], clips:withFootage ? edit.clips : [],
      scenes:[{version:1,id:'end',name:'End',from:54,frames:30,layers:[{type:'logo',id:'mark',size:100}]}]});
    await fs.writeFile(file, raw);
    const result = await preview({...body,base:editHash(raw),selection:null,range:{from:54,to:84},
      sharing:{...none,frames:true,transcript:true}});
    assert.deepEqual(result.frames,[]);
    assert.doesNotMatch(result.prompt,/CachedSecret|LaterSecret/);
  });
}

test('the editing instructions respect the selected sharing scope and approval mode', async () => {
  const {body} = await footage();
  const minimal = await preview(body);
  assert.match(minimal.prompt, /Timeline/);
  assert.doesNotMatch(minimal.prompt, /"op":"copyStyle"|"op":"order"/);
  const sharing = {...none, details:true};
  const scoped = await preview({...body, range:{from:0, to:15}, sharing});
  assert.doesNotMatch(scoped.prompt, /"to":"all"|raw\/file.mov|pictures\/\.\.\./);
  assert.match(scoped.prompt, /Bulk copying is unavailable/);
  const advice = await preview({...body, policy:'Ask', sharing});
  assert.doesNotMatch(advice.prompt, /"op":/);
  assert.ok(advice.prompt.length < scoped.prompt.length / 2);
  assert.ok(minimal.prompt.length < scoped.prompt.length / 2);
  assert.deepEqual(await calls(), []);
});

for (const provider of ['codex', 'claude'] as const) {
  test(provider + ' can copy the selected style to existing and newly added captions in one reviewed plan', async () => {
    const {body, edit, file} = await footage();
    const first = edit.texts[0];
    Object.assign(first, {font:'Caveat', enter:'fade'});
    edit.texts.push({...first, id:'SecondSecret', text:'DifferentSecret words', color:'#fedcba', font:'Inter'});
    const raw = JSON.stringify(edit);
    await fs.writeFile(file, raw);
    const request: DesktopRequest = {...body, model: provider === 'codex' ? 'gpt-6-luna' : 'claude-opus-5-5',
      base: editHash(raw), selection:{kind:'text', id:first.id}, policy:'Hybrid', sharing:{...none, details:true}};
    await install({provider, reply:{text:'Matched the type.', operations:[
      {op:'addText', id:'newLine', set:{kind:'caption', text:'Next sentence', clip:'clip1'}},
      {op:'copyStyle', kind:'text', from:'text1', to:['text2','newLine']},
    ]}});
    const result = await preview(request);
    assert.doesNotMatch(result.prompt, /Secret/);
    const reply = await api<DesktopReply>(dispatch(result.id));
    assert.equal(reply.suggestion?.automatic, false);
    const saved: EditDoc = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
    assert.deepEqual(saved.texts.map(t => t.text), [first.text, 'DifferentSecret words', 'Next sentence']);
    assert.ok(saved.texts.every(t => t.font === first.font && t.enter === first.enter && !t.color));
    assert.equal(await fs.readFile(file, 'utf8'), raw);
    assert.equal((await calls()).at(-1)!.input, result.prompt);
  });

  test(provider + ' receives exactly the previewed prompt and JPEGs without metadata in frame labels', async () => {
    const {body} = await footage();
    await install({provider});
    const model = provider === 'codex' ? 'gpt-6-luna' : 'claude-opus-5-5';
    const result = await preview({...body, model, sharing: {...none, frames: true}});
    assert.equal(result.frames.length, 1);
    const [{url, description}] = result.frames;
    assert.match(url, /^data:image\/jpeg;base64,\/9j\//);
    assert.doesNotMatch(description + result.prompt, /Secret/);
    const jpeg = url.split(',')[1];
    const reply = await api<AgentReply>(dispatch(result.id));
    assert.equal(reply.text, 'Advice');
    const [probe, sent] = await calls();
    assert.deepEqual(probe.images, []);
    assert.equal(probe.input, '');
    if (provider === 'codex') {
      assert.deepEqual(sent.images, [jpeg]);
      assert.equal(sent.input, result.prompt);
      assert.ok(sent.input.includes(description));
    } else {
      assert.deepEqual(JSON.parse(sent.input).message.content, [
        {type: 'text', text: result.prompt}, {type: 'text', text: description},
        {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: jpeg}},
      ]);
    }
    assert.doesNotMatch(sent.args.join(' '), /Secret|tighter/);
    await assert.rejects(fs.stat(sent.cwd), {code: 'ENOENT'});
  });
}

test('an uncovered sibling mask blocks preparation before billing and explains how to repair locally', async () => {
  const {body, file, protect} = await footage();
  await install();
  await protect();
  for (const sharing of [none, all]) {
    const response = await post('requests', {...body, sharing});
    assert.equal(response.status, 409);
    const {error} = await response.json();
    assert.match(error, /protected footage/i);
    assert.match(error, /editor|edit timeline/i);
    assert.match(error, /mask|blur/i);
    assert.doesNotMatch(error, /Secret/);
  }
  assert.equal(editHash(await fs.readFile(file, 'utf8')), body.base);
  assert.deepEqual(await calls(), []);
});

function checkOmission(preview: RequestPreview, kind: RegExp, reason: RegExp): void {
  assert.doesNotMatch(JSON.stringify(preview.omitted ?? []), /Secret/);
  assert.ok(preview.omitted?.some(item => kind.test(item.kind) && reason.test(item.reason)),
    JSON.stringify({kind: String(kind), reason: String(reason), omitted: preview.omitted}));
}

test('preview explains sharing dependencies and unverified, out-of-range or unavailable context', async () => {
  const {body} = await footage();
  const limited = await preview({...body, sharing: {...all, transcript: false, frames: false}});
  for (const kind of [/notes/i, /guidance/i, /caption/i, /history/i]) checkOmission(limited, kind, /transcript/i);
  const noFrames = await preview({...body, sharing: {...all, frames: false}});
  checkOmission(noFrames, /history/i, /frames/i);
  const unverified = await preview({...body, sharing: all});
  checkOmission(unverified, /history/i, /verif/i);
  const range = await preview({...body, sharing: all, range: {from: 15, to: 20}});
  for (const kind of [/notes/i, /guidance/i, /caption/i, /history/i]) checkOmission(range, kind, /range/i);
  checkOmission(range, /transcript/i, /words/i);
  assert.doesNotMatch(range.prompt, /Secret/);
  const empty = await preview({...await draft((await video((await project()).id)).id), sharing: all});
  for (const kind of [/frames/i, /transcript/i]) checkOmission(empty, kind, /footage|recording/i);
  assert.deepEqual(await calls(), []);
});

test('a mask in a sibling suppresses the recording and all free-form derived context even after history was authorized', async () => {
  const {body, protect, file, edit} = await footage();
  await install({reply: {text: 'HistorySecret'}});
  const first = await preview({...body, sharing: all});
  await api(dispatch(first.id));
  const follow: DesktopRequest = {...body, turn: randomUUID(), sharing: all, history: [{role: 'assistant', text: 'HistorySecret'}]};
  const before = await preview(follow);
  assert.match(before.prompt, /HistorySecret/);
  await protect();
  assert.equal((await post(dispatch(before.id))).status, 409);
  edit.clips[0].blur = [{x: 0, y: 0, w: 1, h: 1}];
  await fs.writeFile(file, JSON.stringify(edit));
  const protectedPreview = await preview({...follow, base: editHash(JSON.stringify(edit))});
  for (const kind of [/notes/i, /guidance/i, /history/i, /caption/i, /transcript/i, /frames/i]) {
    checkOmission(protectedPreview, kind, /protect|mask/i);
  }
  assert.deepEqual(protectedPreview.frames, []);
  assert.doesNotMatch(protectedPreview.prompt, /Secret/);
  await api(dispatch(protectedPreview.id));
  assert.doesNotMatch((await calls()).at(-1)!.input, /Secret/);
});

for (const policy of ['Review', 'Hybrid', 'Ask'] as const) {
  test(policy + ' uses the approved selection and never writes to the current edit', async () => {
    const {body, file} = await footage();
    const initial = await fs.readFile(file, 'utf8');
    await install({reply: {text: 'Muted', operations: [{op: 'clip', id: 'clip1', set: {muted: true}}]}});
    const {id} = await preview({...body, policy, sharing: {...none, details: true}});
    const reply = await api<AgentReply>(dispatch(id));
    assert.equal(await fs.readFile(file, 'utf8'), initial);
    if (policy === 'Ask') {
      assert.equal(reply.suggestion, undefined);
      await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code: 'ENOENT'});
      return;
    }
    assert.equal(reply.suggestion?.project, body.project);
    assert.equal(reply.suggestion?.turn, body.turn);
    assert.equal(reply.suggestion?.automatic, policy === 'Hybrid');
    assert.deepEqual(reply.target, body.selection);
    const saved = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
    assert.equal(saved.clips[0].muted, true);
    assert.equal(saved.clips[0].id, 'ClipSecret');
  });
}

test('a conversational DIML request creates one undoable cut with no selection, frames or transcript', async () => {
  const owner = await project();
  const source = await importDesktopMedia(owner.id, 'Morning.mp4', Readable.from([sample]));
  const second = await importDesktopMedia(owner.id, 'Afternoon.mp4', Readable.from([otherSample]));
  const cut = await video(owner.id, [second.mediaId, source.mediaId]);
  const body: DesktopRequest = {...await draft(cut.id), model:'claude-opus-5-6', policy:'Edit',
    message:'Can u make me a diml video', sharing:{...none,details:true}};
  await install({provider:'claude', reply:{text:'Two short shots.', operations:[
    {op:'addClip', id:'a', src:'source1', in:0.2, out:1.9},
    {op:'addClip', id:'b', src:'source2', in:0.4, out:1.6},
    {op:'addText', id:'headline', set:{kind:'title',text:'A day in my life',clip:'a',dur:1.5}},
  ]}});
  const local = await preview(body);
  assert.match(local.prompt, /polite.*request/i);
  assert.match(local.prompt, /addClip/);
  assert.doesNotMatch(local.prompt, /Questions get an empty|Advice only|Ask first|Morning.mp4|Afternoon.mp4/);
  assert.equal(local.sourceCount, 2);
  assert.deepEqual(local.frames, []);
  const reply = await api<DesktopReply>(dispatch(local.id));
  assert.equal(reply.suggestion?.automatic, true);
  const before = JSON.parse(await fs.readFile(turnFile(cut.id, body.turn), 'utf8'));
  const after: EditDoc = JSON.parse(await fs.readFile(turnFile(cut.id, body.turn, true), 'utf8'));
  assert.deepEqual(before.clips, []);
  assert.deepEqual(after.clips.map(c => [c.src,c.in,c.out]), [[second.src,0.2,1.9],[source.src,0.4,1.6]]);
  assert.equal(after.texts[0].clip, after.clips[0].id);
  assert.equal((await calls()).filter(call => call.input).length, 1);
});

test('a generic first cut still gets a local rough cut if the provider returns only tips', async () => {
  const {owner, source, protect} = await footage();
  const second = await importDesktopMedia(owner.id, 'Second.mp4', Readable.from([otherSample]));
  await importDesktopMedia(owner.id, 'Other video.mp4', Readable.from([sample]));
  const cut = await video(owner.id, [source.mediaId, second.mediaId]);
  await protect();
  const request: DesktopRequest = {...await draft(cut.id), policy:'Edit', message:'Can u make me a diml video?',
    sharing:{...none,details:true}};
  await install({reply:{text:'Try importing more clips.',operations:[]}});
  const reply = await api<DesktopReply>(dispatch((await preview(request)).id));
  assert.equal(reply.suggestion?.automatic, true);
  assert.match(reply.text, /rough cut/i);
  assert.doesNotMatch(reply.text, /importing/);
  const after: EditDoc = JSON.parse(await fs.readFile(turnFile(cut.id, request.turn, true), 'utf8'));
  assert.deepEqual(after.clips.map(c => c.src), [second.src]);
  assert.equal((await calls()).filter(call => call.input).length, 1);
  const privateRequest = {...request, turn:randomUUID(), sharing:none};
  assert.equal((await api<DesktopReply>(dispatch((await preview(privateRequest)).id))).suggestion, undefined);
});

test('questions and requests for feedback reject edits even if the provider tries to change the cut', async () => {
  const {body} = await footage();
  await install({reply:{text:'I would shorten the opening.',operations:[{op:'clip',id:'clip1',set:{out:1}}]}});
  for (const message of ['What would make a strong opening?', 'Can you tell me how to make a day in my life video?',
    'Give me feedback only. Do not change the video.', 'Where should I trim?']) {
    const request: DesktopRequest = {...body,turn:randomUUID(),message,policy:'Edit',sharing:{...none,details:true}};
    const prepared = await preview(request);
    const reply = await api<DesktopReply>(dispatch(prepared.id));
    assert.equal(reply.suggestion, undefined, message);
    assert.equal(reply.text, 'I would shorten the opening.');
    await assert.rejects(fs.access(turnFile(body.project, request.turn, true)), {code:'ENOENT'});
  }
});

test('a follow-up can repeat the exact last three text exchanges only for this chat, model and footage', async () => {
  const {body, protect, owner, source} = await footage();
  const details = {...none, details:true};
  const history: DesktopRequest['history'] = [];
  for (let i = 1; i <= 4; ++i) {
    const message = 'What would you suggest for shot ' + i + '?';
    const text = 'Leave ' + i + ' beats.';
    await install({reply:{text, operations:[]}});
    const request: DesktopRequest = {...body, message, policy:'Edit', turn:randomUUID(), history,
      sharing:{...details, history:!!history.length}};
    const outgoing = await preview(request);
    assert.deepEqual(contextOf(outgoing).history ?? [],history);
    assert.doesNotMatch(outgoing.prompt, /Secret/);
    assert.deepEqual(outgoing.frames,[]);
    const reply = await api<DesktopReply>(dispatch(outgoing.id));
    assert.equal(reply.recentTurns, Math.min(i,3));
    history.push({role:'user', text:message}, {role:'assistant', text});
    if (history.length > 6) history.splice(0,2);
  }
  const follow: DesktopRequest = {...body, policy:'Edit', message:'Do that.', turn:randomUUID(), history,
    sharing:{...details,history:true}};
  assert.deepEqual(contextOf(await preview(follow)).history,history);
  for (const override of [
    {model:'claude-opus-5-6' as const}, {conversation:randomUUID()}, {range:{from:2,to:15}}, {sharing:details},
    {history:history.slice(-2)}, {history:[...history].reverse()}, {history:[...history, {role:'assistant' as const,text:'Other'}]},
  ]) {
    const outgoing = await preview({...follow,...override});
    assert.doesNotMatch(outgoing.prompt,/Leave \d beats|Other|Secret/);
  }
  const extra = await importDesktopMedia(owner.id, 'Extra.mp4', Readable.from([otherSample]));
  assert.ok((await post('videos/' + body.project, {mediaIds:[source.mediaId,extra.mediaId]}, 'PATCH')).ok);
  assert.doesNotMatch((await preview(follow)).prompt,/Leave \d beats|Secret/);
  await protect();
  assert.equal((await post('requests',follow)).status,409);
});

test('an exchange with a transcript does not become ordinary chat history', async () => {
  const {body} = await footage();
  await install({reply:{text:'SpeechSecret',operations:[]}});
  const sent = await preview({...body, sharing:{...none, details:true, transcript:true}});
  const reply = await api<DesktopReply>(dispatch(sent.id));
  assert.equal(reply.recentTurns,undefined);
  const follow = await preview({...body, turn:randomUUID(), message:'Use that.',
    history:[{role:'user',text:body.message},{role:'assistant',text:reply.text}], sharing:{...none, details:true, history:true}});
  assert.doesNotMatch(follow.prompt,/SpeechSecret|CachedSecret|Make a tighter cut/);
});

test('a follow-up works without selecting a clip and an explicit preview stays unapplied', async () => {
  const {body} = await footage();
  await install({reply:{text:'A shorter opening.',operations:[{op:'clip',id:'clip1',set:{out:1.5}}]}});
  for (const [message, automatic] of [['Could you trim this video?', true], ['Preview a shorter opening', false]] as const) {
    const request: DesktopRequest = {...body,selection:null,turn:randomUUID(),message,policy:'Edit',sharing:{...none,details:true}};
    const reply = await api<DesktopReply>(dispatch((await preview(request)).id));
    assert.equal(reply.suggestion?.automatic, automatic, message);
  }
});

test('first-cut advice distinguishes attached recordings from the empty timeline and respects opting out', async () => {
  const {owner, source, protect} = await footage();
  const second = await importDesktopMedia(owner.id, 'OtherSecret.mp4', Readable.from([otherSample]));
  await importDesktopMedia(owner.id, 'SiblingSecret.mp4', Readable.from([sample]));
  const cut = await video(owner.id, [source.mediaId, second.mediaId]);
  const body: DesktopRequest = {...await draft(cut.id), policy:'Ask', model:'claude-opus-5-6', message:'Make a day-in-my-life video.'};
  const privateRequest = await preview(body);
  assert.deepEqual(contextOf(privateRequest), {request:body.message});
  assert.equal(privateRequest.sourceCount, undefined);
  assert.match(privateRequest.prompt, /do not assume.*import/i);
  assert.doesNotMatch(privateRequest.prompt, /Secret|source1/);

  const request = {...body, sharing:{...none, details:true}};
  const shared = await preview(request);
  assert.equal(shared.sourceCount, 2);
  assert.deepEqual(contextOf(shared).edit.clips, []);
  assert.deepEqual(contextOf(shared).edit.sources, [{src:'source1', duration:2}, {src:'source2', duration:2}]);
  assert.match(shared.prompt, /2 recordings.*empty timeline/i);
  assert.doesNotMatch(shared.prompt, /Ask first|switch from/i);
  assert.deepEqual(shared.frames, []);
  assert.doesNotMatch(shared.prompt, /Secret|source3|"op":/);
  await protect();
  const restricted = await preview(request);
  assert.equal(restricted.sourceCount, 1);
  assert.equal(contextOf(restricted).edit.sources.length, 1);
  assert.doesNotMatch(restricted.prompt, /Secret|source2/);
});

test('plain first cut can use the selected recording only and must remain under review', async () => {
  const {owner, source} = await footage();
  await importDesktopMedia(owner.id, 'SiblingOnly.mp4', Readable.from([sample]));
  const body = await draft((await video(owner.id, [source.mediaId])).id);
  await install({reply: {text: 'A first cut', operations: [
    {op: 'addClip', id: 'first', src: 'source1', in: 0.1, out: 1.6},
    {op: 'addText', id: 'caption', set: {kind: 'caption', text: 'One', clip: 'first'}},
  ]}});
  const {id, prompt} = await preview({...body, message: 'Make a first cut', policy: 'Hybrid', sharing: {...none, details: true}});
  assert.match(prompt, /"sources":\[\{"src":"source1","duration":2\}\]/);
  assert.doesNotMatch(prompt, /SiblingOnly|FileSecret|source2/);
  const reply = await api<AgentReply>(dispatch(id));
  assert.equal(reply.suggestion?.automatic, false);
  const saved: EditDoc = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
  assert.equal(saved.clips[0].src, source.src);
  assert.equal(saved.texts[0].clip, saved.clips[0].id);
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath(body.project, 'edit.json'), 'utf8')).clips, []);
});

test('a drawing can use a selected word by index and the next preview can refine it without sending the words', async () => {
  const {body, file} = await footage();
  const design = {
    version: 1, timing: {relativeTo: 'caption', offset: 0, duration: 1},
    layers: [{color: '#DEADBE', width: 5, path: [['M', 0, 0], ['L', 1, 1]], keys: [{at: 0, draw: 0}, {at: 1, draw: 1}]}],
  };
  await install({reply: {text: 'Drew a line', operations: [{op: 'draw', id: 'text1', first: 1, count: 1, design}]}});
  const request: DesktopRequest = {...body, selection: {kind: 'text', id: 'TextSecret'}, policy: 'Hybrid', sharing: {...none, details: true}};
  const {id} = await preview(request);
  const reply = await api<AgentReply>(dispatch(id));
  assert.equal(reply.suggestion?.automatic, false);
  assert.deepEqual(reply.target, request.selection);
  const saved = await fs.readFile(turnFile(body.project, body.turn, true), 'utf8');
  assert.deepEqual(JSON.parse(saved).texts[0].originalMotion.design, design);
  await fs.writeFile(file, saved);
  const next = await preview({...request, base: editHash(saved), turn: randomUUID()});
  assert.match(next.prompt, /"anchor":\{"first":1,"count":1\}/);
  assert.match(next.prompt, /#DEADBE/);
  assert.doesNotMatch(next.prompt, /fingerprint|SpokenSecret|CachedSecret|TextSecret/);
});

test('details and speech reveal only the selected visible caption inside the range, without unrelated notes or caption text', async () => {
  const {edit, file, body} = await footage();
  edit.texts[0].dur = 0.5;
  edit.texts.push({...edit.texts[0], id: 'elsewhere', text: 'OtherSecret'});
  const raw = JSON.stringify(edit);
  await fs.writeFile(file, raw);
  const req: DesktopRequest = {...body, base: editHash(raw), selection: {kind: 'text', id: 'TextSecret'}, sharing: {...none, details: true, transcript: true}};
  const full = await preview(req);
  const contained = await preview({...req, range: {from: 0, to: 15}});
  for (const result of [full, contained]) {
    assert.match(result.prompt, /SpokenSecret again/);
    assert.doesNotMatch(result.prompt, /OtherSecret|NoteSecret|ForeignSecret|GuidanceSecret/);
  }
  const partial = await preview({...req, range: {from: 1, to: 15}});
  assert.doesNotMatch(partial.prompt, /SpokenSecret|OtherSecret/);
});

test('raw paths, guessed IDs, unselected references and injected motion commands never reach turn storage', async () => {
  const {body, file, source} = await footage();
  const initial = await fs.readFile(file, 'utf8');
  for (const operation of [
    {op: 'addClip', id: 'new', src: source.src, in: 0, out: 1},
    {op: 'addClip', id: 'new', src: 'source2', in: 0, out: 1},
    {op: 'clip', id: 'ClipSecret', set: {muted: true}},
    {op: 'copyStyle', kind:'text', from:'TextSecret', to:'all'},
    {op: 'copyStyle', kind:'clip', from:'clip1', to:['source1']},
    {op: 'copyStyle', kind:'text', from:'text1', to:['TextSecret']},
    {op: 'addText', id: 'new', set: {kind: 'picture', src: 'pictures/secret.png'}},
    {op: 'draw', id: 'text1', first: 0, count: 1, design: {script: 'file:///private'}},
    {op: 'run', id: 'clip1', url: 'https://invalid.example'},
  ]) {
    await install({reply: {text: 'Invalid', operations: [operation]}});
    const {id} = await preview({...body, sharing: {...none, details: true}});
    const response = await post(dispatch(id));
    assert.equal(response.status, 422, JSON.stringify(operation));
    assert.doesNotMatch(await response.text(), /Secret|private|https:/);
    await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code: 'ENOENT'});
  }
  assert.equal(await fs.readFile(file, 'utf8'), initial);
});

test('rejects stale, malformed, unsupported or overbroad preview data before probing', async () => {
  const {body, owner} = await footage();
  await install();
  for (const invalid of [
    {project: owner.id}, {base: '000000000000'}, {base: ''}, {turn: '../turn'}, {conversation: ''}, {context: 'raw'},
    {selection: {kind: 'clip', id: 'other'}}, {selection: {...body.selection, leaked: 'secret'}},
    {model: 'custom'}, {policy: 'apply'}, {range: {from: 5, to: 1}}, {range: {from: 0, to: 80}},
    {range: {from: 1.5, to: 2}}, {sharing: {details: 'true'}}, {sharing: {frames: true, secret: 'leak'}},
    {history: [{role: 'assistant', text: 'bad', hidden: 'secret'}]},
  ]) {
    const response = await post('requests', {...body, ...invalid});
    assert.ok([400, 409].includes(response.status), JSON.stringify(invalid));
  }
  assert.deepEqual(await calls(), []);
});

async function waitForCalls(count: number): Promise<Call[]> {
  for (let i = 0; i < 300; i++) {
    const attempts = await calls();
    if (attempts.length >= count) return attempts;
    await delay(20);
  }
  assert.fail('Synthetic provider did not reach the expected stage.');
}

function untilReleased(file: string, action: string): string {
  return `const timer = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(file)})) { clearInterval(timer); ${action} }
  }, 10); setTimeout(() => process.exit(1), 10000).unref();`;
}

test('sharing grants start off on each desktop server and never opt a message in', async t => {
  const {body} = await footage();
  const local = await preview(body);
  assert.deepEqual(local.frames, []);
  assert.doesNotMatch(local.prompt, /Secret/);
  const second = express();
  second.use(express.json());
  registerDesktopAgent(second);
  const otherSocket = path.join(root, 'sharing.sock');
  const other = second.listen(otherSocket);
  t.after(() => { other.close(); other.closeAllConnections(); });
  await once(other, 'listening');
  for (const category of ['frames', 'transcript']) {
    const req = {...body, sharing: {...none, [category]: true}};
    const response = await post('requests', req, 'POST', otherSocket);
    assert.equal(response.status, 403);
    const {error} = await response.json();
    assert.match(error, new RegExp(category, 'i'));
    assert.match(error, /settings/i);
    assert.doesNotMatch(error, /Secret|tighter/);
    await preview(req);
  }
  assert.deepEqual(await calls(), []);
});

test('sharing settings require exactly two booleans and fail atomically', async () => {
  const body = await draft((await video((await project()).id)).id);
  await api('sharing', disabled);
  for (const invalid of [undefined, [], {}, {allowFrames: true}, {allowTranscript: true},
    {...enabled, allowFrames: 1}, {...enabled, allowTranscript: 'true'}, {...enabled, extra: 'Secret'}]) {
    const response = await post('sharing', invalid);
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /Secret/);
  }
  assert.equal((await post('sharing?extra=true', enabled)).status, 400);
  for (const category of ['frames', 'transcript']) {
    assert.equal((await post('requests', {...body, sharing: {...none, [category]: true}})).status, 403);
  }
});

for (const [category, grant, other] of [
  ['frames', 'allowFrames', 'transcript'], ['transcript', 'allowTranscript', 'frames'],
] as const) {
  test('revoking ' + category + ' consumes all matching previews and stops login without a retry', async () => {
    const {body} = await footage();
    const released = path.join(root, randomUUID());
    await install({status: untilReleased(released, 'console.error("Logged in using ChatGPT")')});
    const first = await preview({...body, sharing: all});
    const second = await preview({...await draft(body.project), sharing: {...none, [category]: true}});
    const unrelated = await preview({...await draft(body.project), sharing: {...none, [other]: true}});
    const sending = post(dispatch(first.id));
    await waitForCalls(1);
    await api('sharing', {...enabled, [grant]: false});
    const denied = await post('requests', {...await draft(body.project), sharing: {...none, [category]: true}});
    await api('sharing', enabled);
    await fs.writeFile(released, '');
    assert.equal((await sending).status, 409);
    assert.equal(denied.status, 403);
    for (const {id} of [first, second]) assert.equal((await post(dispatch(id))).status, 410);
    assert.deepEqual((await calls()).map(({input, images}) => ({input, images})), [{input: '', images: []}]);
    await api(dispatch(unrelated.id));
    assert.equal((await calls()).at(-1)?.input, unrelated.prompt);
  });
}

test('revoking sharing during preparation prevents a preview even after re-enabling', async t => {
  const {body, file} = await footage();
  const read = fs.readFile;
  let revoked = false;
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof read>) => {
    if (args[0] === file && !revoked) {
      revoked = true;
      await api('sharing', disabled);
      await api('sharing', enabled);
    }
    return read(...args);
  });
  const response = await post('requests', {...body, sharing: all});
  assert.ok(revoked);
  assert.equal(response.status, 409);
  assert.doesNotMatch(await response.text(), /Secret|base64|tighter/);
});

for (const change of ['mask', 'trim', 'detach', 'sibling', 'cancel'] as const) {
  test(change + ' during status prevents any dispatch, including a stale retry', async () => {
    const {body, file, owner, source, protect} = await footage();
    const released = path.join(root, randomUUID());
    await install({status: untilReleased(released, 'console.error("Logged in using ChatGPT")')});
    const req = change === 'detach' ? await draft((await video(owner.id, [source.mediaId])).id) : body;
    const {id} = await preview({...req, sharing: all});
    const sending = post(dispatch(id));
    await waitForCalls(1);
    if (change === 'cancel') assert.ok((await cancel(id)).ok);
    if (change === 'mask') await protect();
    if (change === 'sibling') await video(owner.id);
    if (change === 'trim') await fs.appendFile(file, ' ');
    if (change === 'detach') assert.ok((await post('videos/' + req.project, {mediaIds: []}, 'PATCH')).ok);
    await fs.writeFile(released, '');
    assert.equal((await sending).status, 409);
    assert.equal((await post(dispatch(id))).status, 410);
    assert.deepEqual((await calls()).map(call => call.input), ['']);
    await assert.rejects(fs.stat(turnFile(req.project, req.turn)), {code: 'ENOENT'});
  });
}

for (const action of ['timeout', 'cancel', 'revoke sharing'] as const) {
  test(action + ' after dispatch never saves a proposal for a stale or stopped turn', async t => {
    const {body} = await footage();
    const released = path.join(root, randomUUID());
    const answer = {text: 'Muted', operations: [{op: 'clip', id: 'clip1', set: {muted: true}}]};
    const event = {type: 'item.completed', item: {type: 'agent_message', text: JSON.stringify(answer)}};
    await install({send: untilReleased(released, 'console.log(JSON.stringify(' + JSON.stringify(event) + '))')});
    const {id} = await preview({...body, sharing: all});
    if (action === 'timeout') t.mock.timers.enable({apis: ['setTimeout']});
    const sending = post(dispatch(id));
    const [, sent] = await waitForCalls(2);
    if (action === 'timeout') t.mock.timers.tick(241_000);
    if (action === 'cancel') assert.ok((await cancel(id)).ok);
    if (action === 'revoke sharing') {
      await api('sharing', disabled);
      await api('sharing', enabled);
      await fs.writeFile(released, '');
    }
    const response = await sending;
    assert.equal(response.ok, false);
    if (action === 'timeout') assert.match(await response.text(), /took too long/i);
    await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code: 'ENOENT'});
    await assert.rejects(fs.stat(sent.cwd), {code: 'ENOENT'});
    assert.equal((await calls()).length, 2);
  });
}

test('an old reply loses its authorization when the originating media is detached', async () => {
  const {owner, source} = await footage();
  const body = await draft((await video(owner.id, [source.mediaId])).id);
  await install({reply: {text: 'ObservationFromDetachedSource'}});
  const first = await preview({...body, sharing: all});
  await api(dispatch(first.id));
  assert.ok((await post('videos/' + body.project, {mediaIds: []}, 'PATCH')).ok);
  const next = await preview({...body, turn: randomUUID(), sharing: all, history: [{role: 'assistant', text: 'ObservationFromDetachedSource'}]});
  assert.doesNotMatch(next.prompt, /ObservationFromDetachedSource/);
  assert.deepEqual(next.frames, []);
});

test('a replacement preview withdraws consent during login, with no staged attachments', async () => {
  const {body} = await footage();
  const released = path.join(root, randomUUID());
  await install({status: untilReleased(released, 'console.error("Logged in using ChatGPT")')});
  const {id} = await preview({...body, sharing: all});
  const sending = post(dispatch(id));
  await waitForCalls(1);
  for (const name of await fs.readdir(root)) {
    if (name.startsWith('studio-agent-')) assert.deepEqual(await fs.readdir(path.join(root, name)), []);
  }
  const fresh = await preview({...body, turn: randomUUID(), sharing: none});
  assert.doesNotMatch(fresh.prompt, /Secret/);
  await fs.writeFile(released, '');
  assert.equal((await sending).status, 409);
  assert.deepEqual((await calls()).map(call => call.input), ['']);
});

test('absent choices default to no sharing and review, never automatic', async () => {
  const {body} = await footage();
  const off = await api<RequestPreview>('requests', {...body, sharing: undefined, policy: undefined});
  assert.deepEqual(off.frames, []);
  assert.doesNotMatch(off.prompt, /Secret/);
  await install({reply: {text: 'Muted', operations: [{op: 'clip', id: 'clip1', set: {muted: true}}]}});
  const {id} = await api<RequestPreview>('requests', {...body, sharing: {details: true}, policy: undefined});
  const reply = await api<AgentReply>(dispatch(id));
  assert.equal(reply.suggestion?.automatic, false);
});

test('a missing tool or non-JSON diagnostic cannot expose accounts, launch the other tool or persist a turn', async () => {
  const body = await draft((await video((await project()).id)).id);
  await install({provider: 'claude'});
  const unavailable = await preview(body);
  const missing = await post(dispatch(unavailable.id));
  assert.equal(missing.status, 502);
  assert.match(await missing.text(), /install/i);
  assert.deepEqual(await calls(), []);
  await install({send: 'console.log(JSON.stringify({type:"item.completed", item:{type:"agent_message", text:"PRIVATE_RAW_DIAGNOSTIC"}}))'});
  const invalid = await preview(body);
  const failure = await post(dispatch(invalid.id));
  assert.equal(failure.status, 422);
  assert.doesNotMatch(await failure.text(), /PRIVATE_RAW/);
  await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code: 'ENOENT'});
});

test('cancelling while the local proposal finishes leaves neither turn file behind', async t => {
  const {body} = await footage();
  await install({reply: {text: 'Muted', operations: [{op: 'clip', id: 'clip1', set: {muted: true}}]}});
  const {id} = await preview({...body, sharing: {...none, details: true}});
  const write = fs.writeFile;
  t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
    await write(...args);
    if (String(args[0]).includes('/agent-conversations/') && !String(args[0]).endsWith('.json')) {
      assert.ok((await cancel(id)).ok);
    }
  });
  const response = await post(dispatch(id));
  assert.equal(response.status, 409);
  const fresh = await preview({...body, turn: randomUUID(), sharing: all, history: [{role: 'assistant', text: 'Muted'}]});
  assert.doesNotMatch(fresh.prompt, /Muted/);
  for (const after of [true, false]) await assert.rejects(fs.stat(turnFile(body.project, body.turn, after)), {code: 'ENOENT'});
});

test('a comment accompanying a small selected change must still be reviewed on desktop', async () => {
  const {body} = await footage();
  await install({reply: {text: 'Edited', operations: [
    {op: 'clip', id: 'clip1', set: {muted: true}}, {op: 'addComment', id: 'marker', set: {clip: 'clip1', text: 'Here'}},
  ]}});
  const {id} = await preview({...body, sharing: {...none, details: true}, policy: 'Hybrid'});
  assert.equal((await api<AgentReply>(dispatch(id))).suggestion?.automatic, false);
});

const muted = {
  text: 'Paid response', focus: {kind: 'clip', id: 'clip1'},
  operations: [{op: 'clip', id: 'clip1', set: {muted: true}}],
};

async function whileWaiting(body: DesktopRequest, change: () => Promise<void>, answer: object = muted): Promise<DesktopReply> {
  const released = path.join(root, randomUUID());
  const event = {type: 'item.completed', item: {type: 'agent_message', text: JSON.stringify(answer)}};
  await install({send: untilReleased(released, 'console.log(JSON.stringify(' + JSON.stringify(event) + '))')});
  const {id} = await preview({...body, sharing: all, policy: 'Hybrid'});
  const sending = post(dispatch(id));
  await waitForCalls(2);
  try {
    await change();
  } finally {
    await fs.writeFile(released, '');
  }
  const response = await sending;
  const reply = await response.json();
  assert.equal(response.status, 200, JSON.stringify(reply));
  assert.equal((await calls()).length, 2);
  assert.equal((await post(dispatch(id))).status, 410);
  return reply;
}

async function assertStale(body: DesktopRequest, reply: DesktopReply): Promise<void> {
  assert.equal(reply.text, muted.text);
  assert.equal(reply.target, undefined);
  assert.equal(reply.suggestion, undefined);
  assert.match(reply.regenerate ?? '', /changed|verify/i);
  assert.match(reply.regenerate ?? '', /regenerate/i);
  for (const after of [true, false]) await assert.rejects(fs.stat(turnFile(body.project, body.turn, after)), {code: 'ENOENT'});
}

test('replacing a preview used for scene labels invalidates the reviewed request before login', {
  skip:process.platform!=='darwin' && 'Vision needs a Mac',
}, async t=>{
  const {makeProxies,listMedia} = await import('../server/media.ts');
  const {owner,source} = await footage();
  // Simulate an original that only Vision fails to decode.
  const tool = path.join(root,'tools/mac/caption-layout');
  await fs.mkdir(path.dirname(tool),{recursive:true});
  await fs.writeFile(tool, `#!${process.execPath}
console.log(JSON.stringify(process.argv[2].includes('/proxies/') ? [{at:0.5,labels:['bridge']}] : []));`, {mode:0o755});
  t.after(()=>fs.rm(tool));
  const cut = await video(owner.id,[source.mediaId]);
  await makeProxies(owner.id,()=>{},source.src);
  const copy = (await listMedia(owner.id))[0].proxy!;
  assert.ok(copy);
  const body: DesktopRequest = {...await draft(cut.id),direction:{mode:'direct',locks:[]},
    sceneLabels:true,sharing:{...none,details:true}};
  await install();
  const first = await preview(body);
  assert.match(first.prompt,/bridge/);
  const cached = await preview(body);
  assert.deepEqual(cached.coverage,first.coverage);
  assert.doesNotMatch(JSON.stringify(cached),/FileSecret|proxies|mp4/);
  await fs.writeFile(projectPath(owner.id,copy),otherSample);
  assert.equal((await post(dispatch(cached.id))).status,409);
  assert.deepEqual(await calls(),[]);
});

test('finishing the selected original’s preview during a turn preserves the paid proposal', async () => {
  const {makeProxies, listMedia} = await import('../server/media.ts');
  const {body, owner, source} = await footage();
  assert.equal((await listMedia(owner.id))[0].proxy, null);
  const reply = await whileWaiting(body, async () => {
    await makeProxies(owner.id, () => {}, source.src);
    assert.ok((await listMedia(owner.id))[0].proxy);
  });
  assert.equal(reply.regenerate, undefined);
  assert.equal(reply.suggestion?.project, body.project);
  assert.equal(reply.suggestion?.turn, body.turn);
});

for (const change of ['create', 'rename', 'import', 'unrelated mask', 'manifest timestamp'] as const) {
  test(change + ' elsewhere after dispatch keeps the proposal on the originating cut', async () => {
    const {body, file, owner, edit} = await footage();
    const sibling = await video(owner.id);
    const reply = await whileWaiting(body, async () => {
      if (change === 'create') await video(owner.id);
      if (change === 'rename') assert.ok((await post('videos/' + sibling.id, {title: 'Renamed'}, 'PATCH')).ok);
      if (change === 'manifest timestamp') await fs.utimes(projectPath(owner.id, '.studio/library.json'), 1, 1);
      if (change === 'import') await importDesktopMedia(owner.id, 'Unrelated.mp4', Readable.from([otherSample]));
      if (change === 'unrelated mask') {
        const source = await importDesktopMedia(sibling.id, 'Other.mp4', Readable.from([otherSample]));
        const clips = [{...edit.clips[0], src: source.src, blur: [{x: 0, y: 0, w: 1, h: 1}]}];
        await registerSourcePrivacy(sibling.id, {...edit, clips});
      }
    });
    assert.equal(reply.text, muted.text);
    assert.equal(reply.regenerate, undefined);
    assert.deepEqual(reply.target, body.selection);
    assert.equal(reply.suggestion?.project, body.project);
    assert.equal(reply.suggestion?.turn, body.turn);
    assert.equal(editHash(await fs.readFile(file, 'utf8')), body.base);
    await assert.rejects(fs.stat(turnFile(sibling.id, body.turn)), {code: 'ENOENT'});
  });
}

for (const change of ['trim', 'mask', 'detach in-use recording', 'source timestamp', 'missing source', 'revision'] as const) {
  test(change + ' after dispatch retains only the answer without authorizing it as future history', async () => {
    const {body, edit, file, protect, source} = await footage();
    const original = await fs.readFile(file, 'utf8');
    const recording = projectPath(body.project, source.src);
    const reply = await whileWaiting(body, async () => {
      if (change === 'trim') {
        edit.clips[0].out = 1;
        await fs.writeFile(file, JSON.stringify(edit));
      }
      if (change === 'revision') await fs.appendFile(file, ' ');
      if (change === 'mask') await protect();
      if (change === 'source timestamp') await fs.utimes(recording, 1, 1);
      if (change === 'missing source') await fs.unlink(recording);
      if (change === 'detach in-use recording') assert.ok((await post('videos/' + body.project, {mediaIds: []}, 'PATCH')).ok);
    });
    await assertStale(body, reply);
    if (change === 'trim') assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).clips[0].out, 1);
    if (change === 'trim' || change === 'revision') {
      await fs.writeFile(file, original);
      const fresh = await preview({...body, turn: randomUUID(), sharing: all, history: [{role: 'assistant', text: reply.text}]});
      assert.doesNotMatch(fresh.prompt, /Paid response/);
    }
  });
}

test('advice with a focus loses its target when the cut changes', async () => {
  const {body, file} = await footage();
  const reply = await whileWaiting(body, () => fs.appendFile(file, ' '), {...muted, operations: []});
  await assertStale(body, reply);
});

test('a trim during local proposal storage also withdraws both snapshots and the focus', async t => {
  const {body, file} = await footage();
  await install({reply: muted});
  const {id} = await preview({...body, sharing: all, policy: 'Hybrid'});
  const open = fs.open;
  t.mock.method(fs, 'open', async (name: string, flags: string) => {
    if (name === turnFile(body.project, body.turn, true)) await fs.appendFile(file, ' ');
    return open(name, flags);
  });
  await assertStale(body, await api<DesktopReply>(dispatch(id)));
});

test('masked clips make order unavailable in instructions and reject a partial reorder', async () => {
  const {body, edit, file} = await footage();
  const other = await importDesktopMedia(body.project, 'Other.mp4', Readable.from([otherSample]));
  edit.clips.push({id: 'private', src: other.src, in: 0, out: 1, blur: [{x: 0, y: 0, w: 1, h: 1}]});
  await fs.writeFile(file, JSON.stringify(edit));
  await install({reply: {text: 'Reordered', operations: [{op: 'order', ids: ['clip1']}]}});
  const result = await preview({...body, sharing: all, base: editHash(JSON.stringify(edit))});
  assert.doesNotMatch(result.prompt, /"op":"order"|NoteSecret|GuidanceSecret|SpokenSecret|clip2/);
  assert.match(result.prompt, /order.*unavailable/i);
  assert.equal(result.frames.length, 1);
  for (const kind of [/transcript/i, /frames/i]) checkOmission(result, kind, /protect|mask/i);
  assert.equal((await post(dispatch(result.id))).status, 422);
  await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code: 'ENOENT'});
});

test('a mask on the same recording outside the cut revokes the plan and any future history', async () => {
  const {body, owner, edit, source} = await footage();
  const sibling = await video(owner.id, [source.mediaId]);
  const reply = await whileWaiting(body, async () => {
    const clips = [{...edit.clips[0], in: 1.9, out: 2, blur: [{x: 0, y: 0, w: 1, h: 1}]}];
    await registerSourcePrivacy(sibling.id, {...edit, clips});
  });
  await assertStale(body, reply);
  const fresh = await preview({...body, turn: randomUUID(), sharing: all, history: [{role: 'assistant', text: reply.text}]});
  assert.doesNotMatch(fresh.prompt, /Paid response|Secret/);
  assert.deepEqual(fresh.frames, []);
  checkOmission(fresh, /history/i, /protect/i);
});

test('a complete clip list still permits reordering under review', async () => {
  const {body, edit, file} = await footage();
  edit.clips.push({...edit.clips[0], id: 'second'});
  await fs.writeFile(file, JSON.stringify(edit));
  await install({reply: {text: 'Reordered', operations: [{op: 'order', ids: ['clip2', 'clip1']}]}});
  const result = await preview({...body, sharing: all, policy: 'Hybrid', base: editHash(JSON.stringify(edit))});
  assert.match(result.prompt, /"op":"order"/);
  const reply = await api<DesktopReply>(dispatch(result.id));
  assert.equal(reply.suggestion?.automatic, false);
  const saved: EditDoc = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
  assert.deepEqual(saved.clips.map(clip => clip.id), ['second', 'ClipSecret']);
});

test('the preview explains partial transcript coverage and a truncated history', async () => {
  const {body, edit, file} = await footage();
  const other = await importDesktopMedia(body.project, 'Silent.mp4', Readable.from([otherSample]));
  edit.clips.push({id: 'silent', src: other.src, in: 0, out: 1});
  await fs.writeFile(file, JSON.stringify(edit));
  const result = await preview({...body, sharing: all, base: editHash(JSON.stringify(edit)),
    history: Array.from({length: 16}, () => ({role: 'assistant', text: 'UnverifiedSecret'}))});
  assert.match(result.prompt, /CachedSecret/);
  assert.doesNotMatch(result.prompt, /UnverifiedSecret/);
  checkOmission(result, /transcript/i, /words/i);
  checkOmission(result, /history/i, /14/);
  checkOmission(result, /history/i, /verif/i);
});

async function styleExample() {
  const reference = await footage();
  const shot = reference.edit.clips[0];
  const caption = reference.edit.texts[0];
  const raw = JSON.stringify({...reference.edit, fps:24, style:'pixel',
    clips: [
      {...shot, in:.25, out:1.25, speed:2, effects:{look:{type:'warm', amount:.7, secret:'NestedSecret'}}},
      {...shot, id:'OtherSecret', in:.5, out:2, transition:{type:'dissolve', dur:.4}, effects:{move:{type:'pan-right'}}},
    ],
    texts: [
      {...caption, id:'LaterSecret', clip:'OtherSecret', enter:'fade', color:'#223344'},
      {...caption, font:'Silkscreen', scale:1.2, y:.64, enter:'pop', color:'#ffcc33'},
      {...caption, id:'HiddenSecret', hidden:true, color:'#abc999'},
    ],
    sounds: [{id:'PrivateSecret', src:'boom'}],
  });
  await fs.writeFile(reference.file, raw);
  return {...reference, raw};
}

test('an opted-in reference guides a reviewed cut across projects without sharing its words or assets', async () => {
  const target = await footage();
  const reference = await styleExample();
  const {body, edit, file} = target;
  edit.texts[0].follow = {type:'highlight', at:[.02,.22]};
  edit.texts[0].dur = .5;
  const raw = JSON.stringify({...edit,
    clips:[...edit.clips, {...edit.clips[0], id:'SecondShot', in:.3, out:1.3, muted:true}],
    texts:[...edit.texts, {...edit.texts[0], id:'SecondLine', clip:'SecondShot', text:'This stays', y:.4}],
  });
  await fs.writeFile(file, raw);
  const request: DesktopRequest = {...body, base: editHash(raw), policy:'Hybrid', reference:{kind:'cut', id:reference.body.project},
    message:'Match the look and rhythm of the reference.', sharing:{...none, details:true}};
  await install({reply:{text:'Matched the style.', operations:[{op:'matchReference', parts:['shots','text','pacing']}]}});
  const result = await preview(request);
  const style = contextOf(result).reference;
  assert.equal(style.style, 'pixel');
  assert.deepEqual(style.shots.map((s: {frames:number}) => s.frames), [12,36]);
  assert.deepEqual(style.texts.map((t: {color:string}) => t.color), ['#ffcc33','#223344']);
  assert.doesNotMatch(result.prompt, /Secret|#abc999/);
  assert.ok(!result.prompt.includes(reference.body.project));
  assert.doesNotMatch(JSON.stringify(style), /raw|source|\.mp4|boom|follow|note|id"|src"/i);
  assert.deepEqual(result.frames, []);
  assert.match(result.prompt, /"op":"matchReference"/);
  const reply = await api<DesktopReply>(dispatch(result.id));
  assert.equal(reply.suggestion?.automatic, false);
  const saved: EditDoc = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
  assert.equal(saved.style, 'pixel');
  assert.deepEqual(saved.clips[0], {...edit.clips[0], out:.5, effects:{look:{type:'warm',amount:.7}}});
  assert.deepEqual(saved.clips[1], {...JSON.parse(raw).clips[1], effects:{move:{type:'pan-right'}}, transition:{type:'dissolve',dur:.4}});
  assert.deepEqual(saved.texts[0], {...edit.texts[0], font:'Silkscreen', scale:1.2, y:.64, enter:'pop', color:'#ffcc33'});
  assert.equal(saved.texts[1].text, 'This stays');
  assert.equal(saved.texts[1].color, '#223344');
  assert.equal(saved.texts[1].y, undefined);
  assert.equal(saved.sounds, undefined);
  assert.equal(await fs.readFile(file, 'utf8'), raw);
  assert.equal(await fs.readFile(reference.file, 'utf8'), reference.raw);
  assert.equal((await calls()).at(-1)!.input, result.prompt);
});

test('style references require a separate valid video and explicit edit details on each request', async () => {
  const {body} = await footage();
  const reference = await styleExample();
  const sharing = {...none, details:true};
  for (const invalid of [
    {...body, reference:{kind:'cut', id:reference.body.project}}, {...body, sharing, reference:{kind:'cut', id:body.project}},
    {...body, sharing, reference:{kind:'cut', id:'../edit.json'}}, {...body, sharing, reference:{kind:'cut', id:reference.owner.id}},
    {...body, sharing, reference:{style:'bold'}},
  ]) assert.equal((await post('requests', invalid)).status, 400);
  const result = await preview({...body, sharing});
  assert.doesNotMatch(result.prompt, /"op":"matchReference"|#ffcc33/);
  await install({reply:{text:'Attempt', operations:[{op:'matchReference'}]}});
  assert.equal((await post(dispatch(result.id))).status, 422);
  await assert.rejects(fs.stat(turnFile(body.project, body.turn)), {code:'ENOENT'});
});

for (const change of ['edit', 'protection'] as const) {
  test('a reference ' + change + ' change withdraws an unsent preview before login', async () => {
    const {body} = await footage();
    const reference = await styleExample();
    const request: DesktopRequest = {...body, sharing:{...none, details:true}, reference:{kind:'cut', id:reference.body.project}};
    await install();
    const result = await preview(request);
    if (change === 'edit') await fs.appendFile(reference.file, ' ');
    else await reference.protect();
    assert.equal((await post(dispatch(result.id))).status, 409);
    if (change === 'protection') {
      const blocked = await post('requests', request);
      assert.equal(blocked.status, 409);
      assert.doesNotMatch(await blocked.text(), /Secret|#ffcc33/);
    }
    assert.deepEqual(await calls(), []);
  });
}

for (const detail of [false,true]) test('a long cut keeps the selected shot and explains its still budget ' +
  (detail ? 'with 128 reference stills' : 'without a reference'), async () => {
  const {body, edit, file, owner} = await footage();
  if (detail) {
    const imported = await importDesktopMedia(owner.id, 'ReferenceSecret.mp4', Readable.from([recordingSample('blue',5)]));
    body.reference = {kind:'file', id:imported.mediaId, frames:'detail'};
  }
  const shot = edit.clips[0];
  edit.clips = Array.from({length:25}, (_,i) => ({...shot, id:'ShotSecret' + i, in:i * .07, out:i * .07 + .06}));
  edit.texts[0].clip = edit.clips[2].id;
  delete edit.comments;
  const raw = JSON.stringify(edit);
  await fs.writeFile(file, raw);
  const result = await preview({...body, base: editHash(raw), selection:{kind:'text',id:edit.texts[0].id},
    sharing:{...none, frames:true, details:true}});
  assert.equal(result.frames.length, 18);
  const times = result.frames.filter(frame => !frame.reference).map(frame => frame.description);
  assert.equal(times.length, detail ? 3 : 18);
  const notice = result.omitted?.find(item => item.kind === 'Frames');
  assert.match(notice?.reason ?? '', detail ? /15 of 18 slots.*3 footage stills/ : /18 stills/);
  if (detail) assert.deepEqual(result.frames.slice(3).map(frame => frame.cells), [...Array(14).fill(9),2]);
  assert.ok(times.includes('source1 at 0.17s in source'), times.join(', '));
  assert.equal(times[0], 'source1 at 0.03s in source');
  assert.equal(times.at(-1), 'source1 at 1.71s in source');
  assert.doesNotMatch(result.prompt, /Secret/);
  assert.deepEqual(await calls(), []);
});

test('the selected caption gets a still within its visible interval, respecting clip speed and the shared range', async () => {
  const {body, edit, file} = await footage();
  edit.clips[0].speed = 2;
  edit.texts[0].start = .1;
  edit.texts[0].dur = .2;
  delete edit.texts[0].follow;
  const raw = JSON.stringify(edit);
  await fs.writeFile(file, raw);
  const request: DesktopRequest = {...body, base:editHash(raw), selection:{kind:'text', id:edit.texts[0].id},
    sharing:{...none, frames:true, details:true}};
  for (const [range, expected] of [
    [undefined, '0.40'], [{from:0,to:5}, '0.27'], [{from:12,to:24}, '1.20'],
  ] as const) {
    const result = await preview({...request, range});
    assert.deepEqual(result.frames.map(frame => frame.description), ['source1 at ' + expected + 's in source']);
  }
  const noDetails = await preview({...request, sharing:{...none, frames:true}});
  assert.equal(noDetails.frames[0].description, 'source1 at 0.90s in source');
});

async function finishedExample() {
  const target = await footage();
  const imported = await importDesktopMedia(target.owner.id, 'ReferenceSecret.mp4', Readable.from([otherSample]));
  const body: DesktopRequest = {...target.body, policy:'Hybrid', sharing:{...none, details:true},
    reference:{kind:'file', id:imported.mediaId, frames:false}};
  async function protectReference() {
    const sibling = await video(target.owner.id, [imported.mediaId]);
    const masked = {...target.edit, clips:[{...target.edit.clips[0], src:imported.src, blur:[{x:0, y:0, w:1, h:1}]}]};
    await fs.writeFile(projectPath(sibling.id, 'edit.json'), JSON.stringify(masked));
    await registerSourcePrivacy(sibling.id, masked);
  }
  return {...target, body, imported, protectReference};
}

test('a reference question may point at a measured shot without authorizing its still or changing the draft',async()=>{
  const {body:{project,base,conversation},imported} = await finishedExample();
  const reference = imported.mediaId;
  const {sourceRevision} = await api<{sourceRevision:string}>('motion/storyboard',{project,base,reference});
  const brief = {...defaultMotion('Why does this shot work?'),referenceRevision:sourceRevision,starts:[0]};
  const request = motionRequest({project,base,conversation,reference,brief});
  const question = {...request,policy:'Ask' as const,referenceShot:1};
  for (const invalid of [{policy:'Review'},{reference:undefined},{motion:undefined},
    ...[0,-1,1.2,'1',true,null].map(referenceShot=>({referenceShot}))]) {
    assert.equal((await post('requests',{...question,...invalid})).status,400);
  }
  assert.equal((await post('requests',{...question,referenceShot:2})).status,422);
  await install({reply:{text:'The cut gives the eye a pause.'}});
  const prepared = await preview(question);
  assert.equal(contextOf(prepared).referenceShot,1);
  assert.deepEqual(prepared.frames,[]);
  assert.equal((await api<DesktopReply>(dispatch(prepared.id))).text,'The cut gives the eye a pause.');
  assert.equal((await calls()).at(-1)!.images.length,0);
});

test('motion previews from a reviewed reference bind its cuts and protections without carrying stills into a revision',async()=>{
  const {body:{project,base,conversation},imported,protectReference} = await finishedExample();
  const reference = imported.mediaId;
  const {sourceRevision} = await api<{sourceRevision:string}>('motion/storyboard',{project,base,reference});
  const brief = {...defaultMotion('Animate a small disc.'),referenceRevision:sourceRevision,starts:[0],stills:[0]};
  const input = {project,base,conversation,reference,brief};
  await install({reply:{scenes:[{name:'Orbit',background:'#223344',layers:[
    {type:'circle',id:'disc',r:44,x:320,y:210,fill:'#fbaa21'},
  ]}]}});
  const prepared = await preview(motionRequest(input));
  assert.equal(prepared.frames.length,1);
  const {motion:first} = await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(first?.previewId);
  assert.deepEqual((await calls()).at(-1)!.images,prepared.frames.map(item=>item.url.split(',')[1]));
  await api('sharing',disabled);
  // Studio's original apply path does not pass a conversation.
  assert.deepEqual(await api('motion/draft',{...input,conversation:undefined,check:first.scope}),{ok:true});
  const request = revision(input,first,'Make the disc #00aaee.',0,'disc');
  for (const invalid of [
    {...request,brief:{...request.brief,starts:[0,15]}},
    {...request,brief:{...request.brief,referenceRevision:'old'}},
    {...request,reference:undefined,brief:{...request.brief,referenceRevision:undefined,starts:undefined}},
  ]) assert.equal((await post('motion/draft',invalid)).status,409);
  const second = await sketch(request);
  assert.equal(second.after.scenes![0].layers[0].fill,'#00aaee');
  const next = revision(input,second,'Move the disc to the right.',0,'disc');
  const turn = motionRequest(next);
  assert.equal((await post('requests',{...turn,reference:{kind:'file',id:reference,frames:true}})).status,400);
  const withStill = motionRequest({...next,brief:{...next.brief,stills:[0]}});
  assert.equal((await post('requests',withStill)).status,403);
  await api('sharing',enabled);
  const optedIn = await preview(withStill);
  assert.equal(optedIn.frames.length,1);
  await api('sharing',disabled);
  assert.equal((await post(dispatch(optedIn.id))).status,410);
  await install({reply:{layer:{x:500}}});
  const clean = await preview(turn);
  assert.deepEqual(clean.frames,[]);
  assert.equal(contextOf(clean).selection.layer.fill,'#00aaee');
  assert.doesNotMatch(clean.prompt,/Secret|\.mp4/);
  const {motion:third} = await api<DesktopReply>(dispatch(clean.id));
  assert.ok(third?.previewId);
  assert.equal(third.after.scenes![0].layers[0].x,500);
  assert.deepEqual((await calls()).at(-1)!.images,[]);
  assert.deepEqual(await api('motion/draft',{...next,check:third.scope}),{ok:true});
  const repeat = await preview(motionRequest(next));
  await protectReference();
  assert.equal((await post(dispatch(repeat.id))).status,409);
  assert.equal((await post('motion/draft',{...next,check:third.scope})).status,409);
  assert.equal((await post('requests',motionRequest(next))).status,409);
  assert.equal((await calls()).length,4);
});

test('the first cut can style new shots while a selected reference stays off the timeline', async () => {
  const {owner, source, imported, body} = await finishedExample();
  const first = await video(owner.id, [imported.mediaId, source.mediaId]);
  const request: DesktopRequest = {...await draft(first.id), sharing:body.sharing, policy:'Hybrid',
    message:'Match my reference with this recording.', reference:body.reference};
  const add = {op:'addClip', id:'first', src:'source1', in:0, out:1.5};
  await install({reply:{text:'Invalid source', operations:[{...add, src:'source2'}]}});
  const invalid = await preview(request);
  assert.equal((await post(dispatch(invalid.id))).status, 422);
  await assert.rejects(fs.stat(turnFile(first.id, request.turn, true)), {code:'ENOENT'});
  await install({reply:{text:'Styled first cut', operations:[add,
    {op:'addText', id:'words', set:{kind:'caption', text:'My words', clip:'first'}},
    {op:'matchReference', parts:['shots']},
  ]}});
  const result = await preview(request);
  assert.doesNotMatch(result.prompt, /Secret|source2/);
  assert.equal(contextOf(result).edit.sources.length, 1);
  const reply = await api<DesktopReply>(dispatch(result.id));
  assert.equal(reply.suggestion?.automatic, false);
  const after: EditDoc = JSON.parse(await fs.readFile(turnFile(first.id, request.turn, true), 'utf8'));
  assert.deepEqual(after.clips.map(clip => clip.src), [source.src]);
  assert.equal(after.clips[0].effects?.look?.type, 'cool');
  assert.ok(after.texts.some(text => text.text === 'My words' && text.clip === after.clips[0].id));
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath(first.id, 'edit.json'), 'utf8')).clips, []);
});

for (const op of [{op:'matchReference'}, {op:'copyStyle', kind:'text', from:'text1', to:'all'}]) {
  test('a selected range cannot authorize a whole-cut ' + op.op, async () => {
    const {body} = await finishedExample();
    await install({reply:{text:'Changed all', operations:[op]}});
    const result = await preview({...body, range:{from:0, to:15}});
    assert.doesNotMatch(result.prompt, /"op":"matchReference"|"to":"all"/);
    assert.equal((await post(dispatch(result.id))).status, 422);
    await assert.rejects(fs.stat(turnFile(body.project, body.turn, true)), {code:'ENOENT'});
  });
}

test('a finished video modified after analysis withdraws the preview before login', async () => {
  const {body, owner, imported} = await finishedExample();
  await install();
  const {id} = await preview(body);
  await fs.appendFile(projectPath(owner.id, imported.src), 'changed');
  assert.equal((await post(dispatch(id))).status, 409);
  assert.deepEqual(await calls(), []);
});

test('a finished import supplies measurements, never an editable source, name, transcript or unapproved image', async () => {
  const {body, file, edit, imported, owner, source} = await finishedExample();
  const first = await video(owner.id, [imported.mediaId, source.mediaId]);
  await api('sharing', disabled);
  const firstCut = await preview({...await draft(first.id), sharing:body.sharing, reference:body.reference});
  assert.equal(firstCut.sourceCount, 1);
  assert.equal(contextOf(firstCut).edit.sources.length, 1);
  const result = await preview(body);
  assert.deepEqual(result.frames, []);
  // This isolated desktop root has no native text detector. Surface the incomplete measurement.
  assert.deepEqual(result.analysis, {shots:1, seconds:2, medianSeconds:2, looks:['cool'], textUnavailable:true});
  const {reference} = contextOf(result);
  assert.equal(reference.kind, 'file');
  assert.equal(reference.shotCount, 1);
  assert.equal(reference.shots[0].effects.look.type, 'cool');
  assert.doesNotMatch(result.prompt, /Secret|source2/);
  assert.ok(!result.prompt.includes(imported.mediaId));
  assert.deepEqual(await calls(), []);
  const raw = await fs.readFile(file, 'utf8');
  await install({reply:{text:'Cooler grade.', operations:[{op:'matchReference',parts:['shots']}]}});
  const reply = await api<DesktopReply>(dispatch(result.id));
  assert.equal(reply.suggestion?.automatic, false);
  const after = JSON.parse(await fs.readFile(turnFile(body.project, body.turn, true), 'utf8'));
  assert.deepEqual(after.clips, [{...edit.clips[0], effects:reference.shots[0].effects}]);
  assert.deepEqual(after.texts, edit.texts);
  assert.equal(await fs.readFile(file, 'utf8'), raw);
  assert.deepEqual((await calls()).at(-1)!.images, []);
  assert.deepEqual(await fs.readFile(projectPath(owner.id, imported.src)), otherSample);
});

async function verifyImageDispatch(provider:'claude'|'codex', result:RequestPreview):Promise<void> {
  assert.deepEqual(await calls(), []);
  await api(dispatch(result.id));
  const call = (await calls()).at(-1)!;
  const images = provider === 'codex' ? call.images : JSON.parse(call.input).message.content
    .filter((entry: {type:string}) => entry.type === 'image').map((entry: {source:{data:string}}) => entry.source.data);
  assert.deepEqual(images, result.frames.map(frame => frame.url.split(',')[1]));
  assert.doesNotMatch(call.input, /ReferenceSecret|FileSecret/);
}

for (const provider of ['claude','codex'] as const) test(provider + ' receives only the approved reference JPEGs when footage stills are off', async () => {
  const {body, imported} = await finishedExample();
  await install({provider});
  const request: DesktopRequest = {...body, model:provider === 'claude' ? 'claude-opus-5-5' : body.model,
    reference:{kind:'file', id:imported.mediaId, frames:true}};
  const result = await preview(request);
  assert.ok(result.frames.length >= 2 && result.frames.length <= 6);
  for (const frame of result.frames) {
    assert.equal(frame.reference, true);
    assert.match(frame.description, /^Style reference at [0-9.]+s$/);
  }
  await verifyImageDispatch(provider, result);
});

for (const provider of ['claude','codex'] as const) test(provider + ' receives the reviewed reference sheets after the footage sample', async () => {
  const {body, imported} = await finishedExample();
  await install({provider});
  const request: DesktopRequest = {...body, model:provider === 'claude' ? 'claude-opus-5-5' : body.model,
    sharing:{...body.sharing, frames:true}, reference:{kind:'file', id:imported.mediaId, frames:'detail'}};
  const result = await preview(request);
  const [footage,...sheets] = result.frames;
  assert.match(footage.description, /^source1/);
  assert.ok(!footage.reference);
  assert.deepEqual(sheets.map(sheet => sheet.cells), [9,9,9,9,9,9,6]);
  assert.ok(sheets.every(frame => frame.reference));
  assert.match(result.prompt, /Sheet 1 · shot 1 at 0\.000s/);
  assert.match(result.prompt, /shot 1 at 1\.967s/);
  await verifyImageDispatch(provider, result);
});

test('chat reference detail is opt-in, revoked on a switch and unavailable for protected files', async () => {
  const {body, imported, protectReference} = await finishedExample();
  const reference = {kind:'file', id:imported.mediaId, frames:'detail'} as const;
  assert.equal((await post('requests', {...body,reference:{...reference,frames:'all'}})).status, 400);
  const large = await preview({...body,reference});
  assert.ok(large.frames.every(frame => frame.reference));
  const small = await preview({...body,reference:{...reference,frames:true}});
  assert.equal(small.frames.length,6);
  assert.ok(small.frames.every(frame => !frame.cells));
  assert.equal((await post(dispatch(large.id))).status,410);
  const pending = await preview({...body,reference});
  await api('sharing', disabled);
  assert.equal((await post(dispatch(pending.id))).status,410);
  assert.equal((await post('requests', {...body,reference})).status,403);
  await api('sharing', enabled);
  await protectReference();
  assert.equal((await post('requests', {...body,reference})).status,409);
  assert.deepEqual(await calls(),[]);
});

test('finished file stills require their own consent and respect revocation even with destination frames off', async () => {
  const {body, imported} = await finishedExample();
  const request: DesktopRequest = {...body, reference:{kind:'file', id:imported.mediaId, frames:true}};
  const result = await preview(request);
  await api('sharing', disabled);
  assert.equal((await post(dispatch(result.id))).status, 410);
  assert.equal((await post('requests', request)).status, 403);
  await api('sharing', enabled);
  const currentOnly = await preview({...body, sharing:{...body.sharing, frames:true}});
  assert.equal(currentOnly.frames.length, 1);
  assert.match(currentOnly.frames[0].description, /^source1/);
  assert.deepEqual(await calls(), []);
});

test('reference files are scoped to the project, excluded from the cut and checked for protection', async () => {
  const {body, imported, source, protectReference} = await finishedExample();
  const other = await footage();
  for (const id of [other.source.mediaId, source.mediaId, '../file', imported.src]) {
    const response = await post('requests', {...body, reference:{kind:'file', id, frames:true}});
    assert.ok([400,409].includes(response.status));
    assert.doesNotMatch(await response.text(), /Secret/);
  }
  for (const reference of [{kind:'file', id:imported.mediaId, frames:1}, {kind:'file', id:imported.mediaId, frames:false, src:'x'}]) {
    assert.equal((await post('requests', {...body, reference})).status, 400);
  }
  assert.equal((await post('requests', {...body, sharing:none})).status, 400);
  const {id} = await preview(body);
  await protectReference();
  assert.equal((await post(dispatch(id))).status, 409);
  const blocked = await post('requests', body);
  assert.equal(blocked.status, 409);
  assert.doesNotMatch(await blocked.text(), /Secret|cool/);
  assert.deepEqual(await calls(), []);
});

test('adding a mask to a finished reference during dispatch invalidates the answer and proposal', async () => {
  const {body, protectReference} = await finishedExample();
  await assertStale(body, await whileWaiting(body, protectReference));
});

test('a saved reference changing during dispatch also invalidates the answer and proposal', async () => {
  const {body} = await footage();
  const other = await styleExample();
  const request: DesktopRequest = {...body, reference:{kind:'cut', id:other.body.project}};
  await assertStale(request, await whileWaiting(request, () => fs.appendFile(other.file,' ')));
});

test('a renamed example stays out of a montage and a duplicate take keeps its first selected name',async () => {
  const {owner,body,source} = await finishedExample();
  const copy = await importDesktopMedia(owner.id,'example-copy.mp4',Readable.from([otherSample]));
  const take = await importDesktopMedia(owner.id,'take-copy.mp4',Readable.from([sample]));
  const first = await video(owner.id,[copy.mediaId,take.mediaId,source.mediaId]);
  const match = {keepCuts:false,montage:true,preserveOrder:true,parts:['shots']};
  const input = {project:first.id,base:(await draft(first.id)).base,reference:body.reference,match};
  const result = await api<import('../shared/referenceMatch.ts').MatchPreview>('match',input);
  assert.deepEqual(result.after.clips.map(c => c.src),[take.src]);
  const reference = {kind:'file',id:take.mediaId,frames:false};
  assert.equal((await post('match',{project:body.project,base:body.base,reference,
    match:{keepCuts:true,parts:['shots']}})).status,409);
});

test('a local montage approval is bound to the video, order, effects and chosen inputs',async () => {
  const {owner,body,source} = await finishedExample();
  const first = await video(owner.id,[source.mediaId]);
  const sibling = await video(owner.id,[source.mediaId]);
  const match = {keepCuts:false,montage:true,preserveOrder:true,ticks:true,parts:['shots']};
  const input = {project:first.id,base:(await draft(first.id)).base,reference:body.reference,match};
  const {scope:check} = await api<import('../shared/referenceMatch.ts').MatchPreview>('match',input);
  assert.equal((await post('match',{...input,check})).status,200);
  for (const options of [{ticks:false},{preserveOrder:false},{parts:[]}]) {
    assert.equal((await post('match',{...input,check,match:{...match,...options}})).status,409);
  }
  assert.equal((await post('match',{...input,check,project:sibling.id,base:(await draft(sibling.id)).base})).status,409);
});

test('local preview keeps the example off the timeline and rejects a changed or protected reference before apply',async () => {
  const {owner,body,source,protectReference} = await finishedExample();
  const first = await video(owner.id,[source.mediaId]);
  const {base} = await draft(first.id);
  const input = {project:first.id,base,reference:body.reference,match:{keepCuts:true,parts:['shots','rhythm']}};
  const result = await api<import('../shared/referenceMatch.ts').MatchPreview>('match',input);
  assert.deepEqual(result.after.clips.map(c => c.src),[source.src]);
  assert.equal(result.after.clips[0].effects?.look?.type,'cool');
  assert.ok(result.pattern);
  assert.doesNotMatch(JSON.stringify(result.pattern),/Secret|raw\//);
  assert.equal((await draft(first.id)).base,base);
  assert.equal((await post('match',{...input,check:result.scope})).status,200);
  assert.equal((await post('match',{...input,check:'old'})).status,409);
  assert.equal((await post('match',{...input,reference:{...body.reference,frames:true}})).status,400);
  await protectReference();
  assert.equal((await post('match',{...input,check:result.scope})).status,409);
});

test('insert timing uses aliases and a reviewed removal leaves both recordings untouched', async () => {
  const {body,edit,file,imported} = await finishedExample();
  const visual = {kind:'screen',from:12,frames:20,in:.25,src:imported.src};
  const modified = {...edit,clips:[{...edit.clips[0],visuals:[visual]}]};
  const raw = JSON.stringify(modified);
  await fs.writeFile(file,raw);
  const request = {...await draft(body.project),sharing:{...none,details:true}};
  const result = await preview(request);
  assert.deepEqual(contextOf(result).edit.clips[0].visuals,[{...visual,src:'source2'}]);
  assert.doesNotMatch(result.prompt,/Secret|raw\//);
  assert.match(result.prompt,/removeVisual/);
  await install({reply:{text:'Removed insert.', operations:[{op:'removeVisual',id:'clip1',from:12}]}});
  const response = await api<DesktopReply>(dispatch(result.id));
  assert.equal(response.suggestion?.automatic,false);
  const after = JSON.parse(await fs.readFile(turnFile(request.project,request.turn,true),'utf8'));
  assert.deepEqual(after.clips,edit.clips);
  assert.equal(await fs.readFile(file,'utf8'),raw);
});

test('cover ranking requires the saved hash and rejects an unmasked reuse of protected footage', async () => {
  const {body,protect} = await footage();
  const input = {project:body.project,base:body.base};
  const frames = await api<{frame:number;face:boolean}[]>('cover-frames',input);
  assert.equal(frames.length,4);
  assert.ok(frames.every(({frame,face}) => frame >= 0 && frame < 54 && !face));
  assert.equal((await post('cover-frames',{...input,base:'000000000000'})).status,409);
  await protect();
  assert.equal((await post('cover-frames',input)).status,409);
});

test('missing or protected footage cannot silently promote the next recording to main take',async () => {
  const {owner,source,imported,protect} = await finishedExample();
  const other = await importDesktopMedia(owner.id,'Another.mp4', Readable.from([recordingSample('red')]));
  const first = await video(owner.id,[source.mediaId,other.mediaId]);
  const {base} = await draft(first.id);
  const input = {project:first.id,base,reference:{kind:'file',id:imported.mediaId,frames:false},match:{keepCuts:true,parts:['shots']}};
  await protect();
  assert.equal((await post('match',input)).status,409);
  await fs.rm(projectPath(owner.id,source.src));
  assert.equal((await post('match',input)).status,409);
});

test('a locked shot blocks a provider edit before a preview is persisted, without leaking its ID', async () => {
  const {body, file} = await footage();
  const original = await fs.readFile(file, 'utf8');
  const request: DesktopRequest = {...body, direction:{mode:'quick',locks:['ClipSecret']}, sharing:{...none,details:true}};
  await install({reply:{text:'Muted',operations:[{op:'clip',id:'clip1',set:{muted:true}}]}});
  const result = await preview(request);
  assert.match(result.prompt,/Preserve these shots exactly.*clip1/);
  assert.doesNotMatch(result.prompt,/Secret/);
  const refused = await post(dispatch(result.id));
  assert.equal(refused.status,422);
  assert.match(await refused.text(), /locked shot/);
  await assert.rejects(fs.stat(turnFile(body.project,body.turn)),{code:'ENOENT'});
  assert.equal(await fs.readFile(file,'utf8'), original);
  const early = await post('requests',{...request,direction:{...request.direction,only:'ClipSecret'}});
  assert.equal(early.status,422);
  assert.equal((await calls()).filter(call=>call.input).length,1);
});

for (const [message, automatic] of [
  ['This feels rushed',false], ['Trim the last two seconds',true], ['You decide',true],
] as const) test('Direct with me follows existing approvals for '+message, async () => {
  const {body} = await footage();
  await install({reply:{text:'Try it quietly.',question:'Keep the silence?',assumptions:['Quiet train',42],
    operations:[{op:'clip',id:'clip1',set:{muted:true}}]}});
  const result = await preview({...body,message,policy:'Edit',sharing:{...none,details:true},
    direction:{mode:'direct',locks:[],only:'ClipSecret'}});
  assert.match(result.prompt,/Edit only clip1/);
  const reply = await api<DesktopReply>(dispatch(result.id));
  assert.equal(reply.suggestion?.automatic,automatic);
  assert.equal(reply.directionNotes?.question,automatic ? undefined : 'Keep the silence?');
  assert.deepEqual(reply.directionNotes?.assumptions,['Quiet train']);
  assert.equal(reply.text.includes('Keep the silence?'), !automatic);
});

test('first-cut coverage separates eligible, missing and protected recordings before dispatch', async () => {
  const {owner, source, protect} = await footage();
  const second = await importDesktopMedia(owner.id,'SeaSecret.mp4',Readable.from([otherSample]));
  const missing = await importDesktopMedia(owner.id,'GoneSecret.mp4',Readable.from([recordingSample('purple')]));
  const cut = await video(owner.id,[source.mediaId,second.mediaId,missing.mediaId]);
  await fs.rm(projectPath(owner.id,missing.src));
  await protect();
  const body: DesktopRequest = {...await draft(cut.id),direction:{mode:'direct',locks:[]},
    policy:'Edit',message:'Make a first cut',sharing:{...none,details:true}};
  const local = await preview(body);
  assert.equal(local.coverage?.unavailable,1);
  assert.equal(local.coverage?.protected,1);
  assert.deepEqual(local.coverage?.takes.map(take => [take.alias,take.evidence.status]),[['source1','timing']]);
  assert.doesNotMatch(local.prompt,/"observations":|Secret|source2/);
  assert.deepEqual(local.frames,[]);
  assert.deepEqual(await calls(),[]);
  assert.equal((await post('requests',{...body,sceneLabels:true,sharing:none})).status,400);
  const shared = await preview({...body,sceneLabels:true});
  assert.match(shared.prompt,/uncertain scene labels/);
  assert.deepEqual(shared.frames,[]);
  assert.doesNotMatch(shared.prompt,/Secret|source2/);
});

async function addSkill(name: string, advice: string): Promise<InstalledSkill[]> {
  const text = '---\nname: ' + name + '\ndescription: Shape the creative direction.\nallowed-tools: Read Bash\naccess: transcript\n---\n' + advice;
  const {token} = await api<{token:string}>('skills/preview',{folder:'PrivateFolder',files:[{path:'SKILL.md',text},{path:'ignore.js'}]});
  return api('skills',{action:'install',token});
}

test('only reviewed guidance reaches a single planner, with one lead and no extra context or tools', async () => {
  const {body} = await footage();
  await addSkill('Cinematic','Hold the last scene.');
  const library = await addSkill('Pacing','Vary the beats.');
  const message = 'Cinematic pacing';
  const skills = selectSkills(library,message,{lead:'cinematic'});
  const req = {...body, message, skills, sharing:none};
  const local = await preview(req);
  assert.deepEqual(local.skills?.map(({role,id}) => [role,id]), [['lead','cinematic'],['specialist','pacing']]);
  assert.match(local.prompt,/Hold the last scene/);
  assert.match(local.prompt,/Vary the beats/);
  assert.doesNotMatch(local.prompt,/Secret|PrivateFolder|ignore\.js|Read Bash/);
  assert.deepEqual(contextOf(local), {request:message});
  assert.deepEqual(local.frames,[]);
  assert.equal((await post('requests',{...req,skills:{...skills,instructions:'unsafe'}})).status,400);
  await install();
  await api(dispatch(local.id));
  assert.deepEqual((await calls()).map(item=>item.input),['',local.prompt]);
  await api('skills',{action:'remove',id:'cinematic'});
  const updated = await api<InstalledSkill[]>('skills',{action:'disable',id:'pacing'});
  const cleared = await preview({...req,turn:randomUUID(),skills:selectSkills(updated,message,{})});
  assert.doesNotMatch(cleared.prompt,/Vary the beats|Hold the last scene/);
  assert.equal(cleared.skills,undefined);
});

test('a skill disabled during login revokes its preview before the prompt is sent', async () => {
  const {body} = await footage();
  const library = await addSkill('Whisper','Try a quieter ending.');
  const skills = selectSkills(library,body.message,{lead:'whisper'});
  const release = path.join(root,randomUUID());
  await install({status:untilReleased(release,'console.error("Logged in using ChatGPT")')});
  const {id} = await preview({...body,skills});
  const sending = post(dispatch(id));
  await waitForCalls(1);
  try {
    await api('skills',{action:'disable',id:'whisper'});
  } finally {
    await fs.writeFile(release,'');
  }
  const result = await sending;
  assert.equal(result.status,409);
  assert.match(await result.text(),/skills changed/);
  assert.deepEqual((await calls()).map(call => call.input),['']);
});

test('removing the active lead during generation disqualifies the proposed edit and receipt', async () => {
  const {body} = await footage();
  const library = await addSkill('Travel','Start with the destination.');
  const req = {...body,skills:selectSkills(library,body.message,{lead:'travel'})};
  const reply = await whileWaiting(req, () => api('skills',{action:'remove',id:'travel'}));
  await assertStale(req,reply);
});

test('turning a specialist back on requires a new review, even with identical instructions', async () => {
  const {body} = await footage();
  const library = await addSkill('Rhythm','Cut to the beat.');
  const req = {...body,skills:selectSkills(library,body.message,{lead:null,include:['rhythm']})};
  await install();
  const reviewed = await preview(req);
  assert.equal(reviewed.skills?.[0].role,'specialist');
  await api('skills',{action:'disable',id:'rhythm'});
  await api('skills',{action:'enable',id:'rhythm'});
  assert.equal((await post(dispatch(reviewed.id))).status,409);
  assert.deepEqual(await calls(),[]);
  const fresh = await preview(req);
  await addSkill('Unrelated','End on black.');
  await api(dispatch(fresh.id));
  assert.deepEqual((await calls()).map(call=>call.input),['',fresh.prompt]);
});

test('reinstalling a removed lead cannot revive a proposal already in flight', async () => {
  const {body} = await footage();
  const add = () => addSkill('Portrait','Start on a face.');
  const library = await add();
  const req = {...body,skills:selectSkills(library,body.message,{lead:'portrait'})};
  const reply = await whileWaiting(req, async () => {
    await api('skills',{action:'remove',id:'portrait'});
    await add();
  });
  await assertStale(req,reply);
});

for (const [provider,model] of [['codex','gpt-6.3-astra'],['claude','claude-opus-5-6']] as const)
test('desktop effort is bound to the '+provider+' request and cannot override provider flags', async () => {
  const body = await draft((await video((await project()).id)).id);
  const req: DesktopRequest = {...body,model,effort:'xhigh'};
  assert.equal((await post('requests',{...req,effort:'--dangerously-skip-permissions'})).status,400);
  assert.equal((await post('requests',{...req,effort:'unrecognized'})).status,400);
  await install({provider});
  const local = await preview(req);
  assert.equal(local.effort,'xhigh');
  await api(dispatch(local.id));
  const [,sent] = await calls();
  assert.equal(sent.args[sent.args.indexOf('--effort')+1],'xhigh');
});

async function pairedDraft() {
  const {owner,source,protect} = await footage();
  const other = await importDesktopMedia(owner.id,'PrivateTeaser.mp4',Readable.from([otherSample]));
  const id = (await video(owner.id,[source.mediaId,other.mediaId])).id;
  const request:DesktopRequest = {...await draft(id),direction:{mode:'direct',locks:[]},policy:'Edit',
    message:'Make a first cut',sharing:{...none,details:true}};
  await install({reply:{text:'Start slowly.',teaserShot:2,operations:[
    {op:'addClip',id:'first',src:'source1',in:0,out:1.75},
    {op:'addClip',id:'end',src:'source2',in:.2,out:1.4},
  ]}});
  const reply = await api<DesktopReply>(dispatch((await preview(request)).id));
  assert.equal(reply.suggestion?.automatic,false);
  const afterFile = turnFile(id,request.turn,true);
  const proposed:EditDoc = JSON.parse(await fs.readFile(afterFile,'utf8'));
  const shot = proposed.clips[1].id;
  const revise:DesktopRequest = {...request,turn:randomUUID(),message:'Let this shot breathe',
    direction:{mode:'direct',locks:[],only:shot},revise:{turn:request.turn,shot,opening:'B',teaserShot:2}};
  return {request,revise,afterFile,protect,proposed};
}

test('revise the selected preview shot with a silent teaser, keeping one undo to the saved cut',async()=>{
  const {revise,proposed} = await pairedDraft();
  const original = await fs.readFile(projectPath(revise.project,'edit.json'),'utf8');
  await install({reply:{text:'Extended the ending.',operations:[{op:'clip',id:'clip2',set:{out:1.8}}]}});
  const step = await preview(revise);
  const context = contextOf(step);
  assert.equal(context.selection.id,'clip2');
  assert.equal(context.edit.clips[0].visuals[0].src,'source2');
  assert.ok(!step.prompt.includes(proposed.clips[0].id));
  assert.doesNotMatch(step.prompt,/PrivateTeaser|FileSecret/);
  const reply = await api<DesktopReply>(dispatch(step.id));
  assert.equal(reply.suggestion?.automatic,false);
  const stored = async (next:boolean)=>JSON.parse(await fs.readFile(turnFile(revise.project,revise.turn,next),'utf8'));
  assert.deepEqual((await stored(false)).clips,[]);
  const after = await stored(true);
  assert.equal(after.clips[0].visuals[0].src,proposed.clips[1].src);
  assert.equal(after.clips[1].out,1.8);
  assert.equal(await fs.readFile(projectPath(revise.project,'edit.json'),'utf8'),original);
  const again = await preview({...revise,turn:randomUUID(),revise:{turn:revise.turn,shot:revise.revise!.shot}});
  assert.equal(contextOf(again).edit.clips[1].out,1.8);
});

test('draft locks protect the chosen opening before Keep, independently of the saved edit',async()=>{
  const {revise,proposed} = await pairedDraft();
  const id = proposed.clips[0].id;
  const request:DesktopRequest = {...revise,revise:{...revise.revise!,holds:[id],shot:undefined},
    direction:{mode:'direct',locks:[]}};
  const invalid = (holds:string[])=>post('requests',{...request,revise:{...request.revise,holds}});
  assert.equal((await invalid(['missing'])).status,400);
  assert.equal((await invalid([id,id])).status,400);
  assert.equal((await post('requests',{...request,revise:{...request.revise,shot:id},
    direction:{mode:'direct',locks:[],only:id}})).status,422);
  await install({reply:{text:'Changed the opening.',operations:[{op:'clip',id:'clip1',set:{muted:true}}]}});
  const step = await preview(request);
  assert.match(step.prompt,/Preserve these shots exactly.*clip1/);
  assert.ok(!step.prompt.includes(id));
  const refused = await post(dispatch(step.id));
  assert.equal(refused.status,422);
  assert.match(await refused.text(),/locked shot/);
  await assert.rejects(fs.stat(turnFile(revise.project,revise.turn)),{code:'ENOENT'});
  await install({reply:{text:'Extended the ending.',operations:[{op:'clip',id:'clip2',set:{out:1.8}}]}});
  const reply = await api<DesktopReply>(dispatch((await preview({...request,turn:randomUUID()})).id));
  assert.equal(reply.suggestion?.automatic,false);
});

test('an altered, cross-chat, hidden or newly protected preview cannot be used for a revision',async()=>{
  const {revise,afterFile,proposed,protect} = await pairedDraft();
  assert.equal((await post('requests',{...revise,conversation:randomUUID()})).status,409);
  assert.equal((await post('requests',{...revise,sharing:none})).status,400);
  assert.equal((await post('requests',{...revise,revise:{turn:'../escape'}})).status,400);
  assert.equal((await post('requests',{...revise,revise:{turn:revise.revise!.turn,shot:'other'}})).status,400);
  const prepared = await preview(revise);
  await fs.writeFile(afterFile,JSON.stringify({...proposed,notes:'Tampered'}));
  assert.equal((await post(dispatch(prepared.id))).status,409);
  assert.equal((await post('requests',revise)).status,409);
  await fs.writeFile(afterFile,JSON.stringify(proposed));
  const valid = await preview(revise);
  await protect();
  assert.equal((await post(dispatch(valid.id))).status,409);
  assert.equal((await calls()).filter(c=>c.input).length,1);
});

test('an unconstrained cinematic request gets a playable pitch when the model provides only tips',async()=>{
  const {owner,source} = await footage();
  const other = await importDesktopMedia(owner.id,'Second.mp4',Readable.from([otherSample]));
  const cut = await video(owner.id,[source.mediaId,other.mediaId]);
  const req:DesktopRequest = {...await draft(cut.id),direction:{mode:'direct',locks:[]},policy:'Edit',
    message:'Make a cinematic reel with a strong opening',sharing:{...none,details:true}};
  await install({reply:{text:'What clips do you have? Import some clips.',operations:[]}});
  const reply = await api<DesktopReply>(dispatch((await preview(req)).id));
  assert.equal(reply.suggestion?.automatic,false);
  assert.match(reply.text,/first take.*last shot/);
  assert.match(reply.directionNotes?.question ?? '',/Shot 2 runs/);
  assert.equal(reply.text.match(/\?/g)?.length,1);
  assert.doesNotMatch(reply.text,/Import|tell me/);
  const limited = {...req,turn:randomUUID(),message:'Make a cinematic reel without the first recording'};
  assert.equal((await api<DesktopReply>(dispatch((await preview(limited)).id))).suggestion,undefined);
});

async function engineExample(id:string, source='({seed,brand}) => ({name:brand,layers:[{type:"circle",id:"dot",r:seed,fill:"#2244aa"}]})') {
  const engine={id,api:1,version:'1.0.0',permissions:['brand'],operation:'render-shot',source};
  const files=[{path:'cue-engine.json',text:JSON.stringify(engine)}];
  const {token,skill}=await api<{token:string;skill:InstalledSkill}>('skills/preview',{folder:'engine',files});
  await api('skills',{action:'install',token,engineDigest:skill.engine!.digest});
  const {project:videoId,conversation,base}=await draft((await video((await project()).id)).id);
  return {project:videoId,conversation,base,brief:defaultMotion('Make a '+id+' pattern'),seed:8};
}

const reviewEngine = (body:unknown) => api<EngineReview>('motion/engine-review',body);
const runEngine = (token:string) => api<MotionProposal>('motion/engine-run',{token,approve:true});

test('an engine-only lead cannot silently turn into a different planner for a limited footage edit',async()=>{
  await engineExample('mosaic');
  const library=await addSkill('Beatmap','Time the last beat.');
  const {body}=await footage();
  const message='Preview a mosaic over this shot.';
  const request={...body,message,direction:{mode:'quick' as const,locks:[],only:'ClipSecret'},
    selection:{kind:'clip' as const,id:'ClipSecret'},sharing:{...none,details:true}};
  for (const lead of ['mosaic',undefined]) {
    const skills=selectSkills(library,message,{lead,include:['beatmap']});
    const result=await post('requests',{...request,skills});
    assert.equal(result.status,409);
    assert.match(await result.text(),/motion.*Cue/i);
  }
  assert.deepEqual(await calls(),[]);
  const local=await preview({...request,skills:selectSkills(library,message,{lead:null,include:['beatmap']})});
  assert.equal(local.skills?.[0].id,'beatmap');
  assert.match(local.prompt,/Time the last beat/);
  assert.doesNotMatch(local.prompt,/cue-engine|ClipSecret/);
});

test('automatic and manual engines use the reviewed inputs, work in chat and leave the saved edit untouched',async()=>{
  const {seed,...body}=await engineExample('confetti');
  const file=projectPath(body.project,'edit.json');
  const saved=await fs.readFile(file,'utf8');
  const review=await reviewEngine({...body,seed});
  assert.equal(review.skill.id,'confetti');
  assert.equal(review.engine.id,'confetti');
  assert.doesNotMatch(JSON.stringify(review),/=>|Make a|ProjectSecret|TitleSecret/);
  assert.equal(review.inputs.length,1);
  const first=await runEngine(review.token);
  assert.ok(first.previewId);
  assert.equal((await post('motion/engine-run',{token:review.token,approve:true})).status,409);
  const request=revision(body,first,'Regenerate the selected shot');
  const manual=await reviewEngine({...request,seed:12,skill:'confetti'});
  const second=await runEngine(manual.token);
  assert.equal((second.after.scenes![0].layers[0] as {r:number}).r,12);
  assert.deepEqual(await api('motion/draft',{...request,check:second.scope}),{ok:true});
  await api('skills',{action:'remove',id:'confetti'});
  assert.equal((await post('motion/engine-review',{...request,seed:1,skill:'confetti'})).status,409);
  const local=await sketch(revision(body,second,'Change the background to blue'));
  assert.equal(local.after.scenes![0].background,'#2563eb');
  assert.equal(await fs.readFile(file,'utf8'),saved);
  assert.deepEqual(await calls(),[]);
});

test('engine approvals expire on decline, stale projects or disable even if the engine is immediately re-enabled',async()=>{
  const body=await engineExample('ribbon');
  const {token}=await reviewEngine(body);
  assert.deepEqual(await api('motion/engine-run',{token,approve:false}),{cancelled:true});
  assert.equal((await post('motion/engine-run',{token,approve:true})).status,409);
  const changed=await reviewEngine(body);
  await api('skills',{action:'disable',id:'ribbon'});
  await api('skills',{action:'enable',id:'ribbon'});
  assert.equal((await post('motion/engine-run',{token:changed.token,approve:true})).status,409);
  const stale=await reviewEngine(body);
  await fs.appendFile(projectPath(body.project,'edit.json'),' ');
  assert.equal((await post('motion/engine-run',{token:stale.token,approve:true})).status,409);
  assert.deepEqual(await calls(),[]);
});

test('declining never runs a failing engine and no request can supply its own program or replace the reviewed kit',async()=>{
  const body=await engineExample('unused','() => {throw Error("private")}');
  const {token}=await reviewEngine(body);
  assert.equal((await post('motion/engine-review',{...body,source:'() => 0'})).status,400);
  assert.equal((await post('motion/engine-run',{token,approve:true,brief:body.brief})).status,400);
  assert.equal((await post('motion/engine-run',{token,approve:true})).status,422);
  assert.deepEqual(await calls(),[]);
});

test('only one concurrent approval can spend a review, and expired reviews never run',async t=>{
  const body=await engineExample('stellar');
  assert.equal((await post('motion/engine-review',{...body,skill:'missing'})).status,409);
  assert.equal((await post('motion/engine-review',{...body,seed:2**32})).status,400);
  const {token}=await reviewEngine(body);
  const send=()=>post('motion/engine-run',{token,approve:true});
  const attempts=await Promise.all([send(),send()]);
  assert.deepEqual(attempts.map(res=>res.status).sort(),[200,409]);
  const expired=await reviewEngine(body);
  const future=Date.now()+300_001;
  t.mock.method(Date,'now',()=>future);
  assert.equal((await post('motion/engine-run',{token:expired.token,approve:true})).status,409);
  assert.deepEqual(await calls(),[]);
});

async function hybridExample(name='Orbit') {
  const source='input=>({name:"Engine side",layers:[{id:"local",type:"circle",r:40}]})';
  const files=[{path:'SKILL.md',text:'---\nname: '+name+'\ndescription: Orbit artwork\n---\nHold a quiet finish.'},
    {path:'cue-engine.json',text:JSON.stringify({id:'orbits',api:1,version:'1.0.0',permissions:[],operation:'render-shot',source})}];
  const {token,skill}=await api<{token:string;skill:InstalledSkill}>('skills/preview',{folder:name.toLowerCase(),files});
  const library=await api<InstalledSkill[]>('skills',{action:'install',token,engineDigest:skill.engine!.digest});
  const {project:id,conversation,base}=await draft((await video((await project()).id)).id);
  const body={project:id,conversation,base,brief:{...defaultMotion('Create an Orbit animation'),brand:'PrivateBrand'}};
  return {body,skill,library};
}

test('the same hybrid package can direct the planner or run locally without sending its code or model context',async()=>{
  const {body,skill,library}=await hybridExample();
  const req=motionRequest(body);
  const guide=await preview({...req,skills:selectSkills(library,req.message,{lead:skill.id})});
  assert.match(guide.prompt,/Hold a quiet finish/);
  assert.doesNotMatch(guide.prompt,/Engine side|input=>/);
  assert.equal((await cancel(guide.id)).status,200);
  const review=await reviewEngine({...body,seed:4});
  assert.doesNotMatch(JSON.stringify(review),/PrivateBrand|Hold a quiet finish|Engine side/);
  assert.equal(review.engine.id,'orbits');
  assert.equal((await runEngine(review.token)).after.scenes![0].name,'Engine side');
  assert.deepEqual(await calls(),[]);
});

test('mixed engine review binds the mode, schedule and one-shot override to the next approved run',async()=>{
  const body=await engineExample('sprinkles',`({shot})=>({name:'Tile '+shot,layers:[{type:'circle',id:'ink',r:10}]})`);
  const input={...body,brief:defaultMotion('Make a 2 second launch film for Cue'),skill:'sprinkles',mode:'auto'};
  const review=await reviewEngine(input);
  assert.ok(review.inputs.length>0);
  assert.equal((await post('motion/engine-run',{token:review.token,approve:true,mode:'prefer'})).status,400);
  const result=await runEngine(review.token);
  const last=result.after.scenes!.length-1;
  assert.equal(last,review.inputs.length);
  assert.equal(result.after.scenes![last].rendering!.by,'cue');
  const request=revision(input,result,'Regenerate this shot',last);
  const single=await reviewEngine({...request,mode:undefined,override:true});
  assert.equal(single.inputs.length,1);
  const changed=await runEngine(single.token);
  const version=changed.after.scenes![last].rendering!.preference;
  assert.ok(version && version!=='cue');
  assert.equal(version.skill,'sprinkles');
  assert.deepEqual(changed.after.scenes!.slice(0,last),result.after.scenes!.slice(0,last));
  await api('skills',{action:'remove',id:version.skill});
  const next=revision(input,changed,'Regenerate this shot',last);
  const payload={...next,skill:undefined,seed:undefined,mode:undefined};
  assert.equal((await post('motion/renderer',{...payload,action:'redraw'})).status,422);
  const once=await api<MotionProposal>('motion/renderer',{...payload,action:'cue-once'});
  assert.deepEqual(once.after.scenes![last].rendering!.preference,version);
  assert.deepEqual(await api('motion/draft',{...payload,check:once.scope}),{ok:true});
  const reset=await api<MotionProposal>('motion/renderer',{...payload,action:'auto'});
  assert.equal(reset.after.scenes![last].rendering!.preference,undefined);
  assert.deepEqual(reset.after.scenes![last].layers,changed.after.scenes![last].layers);
  assert.deepEqual(await calls(),[]);
});

test('request boundaries reject invented routing, blind overrides and crossed shot previews',async()=>{
  const {seed,...input}=await engineExample('ticker');
  for (const flags of [{mode:'guess'},{override:true},{override:'yes'},{mode:'prefer',override:true},
    {preference:'ticker'},{after:input}]) {
    assert.equal((await post('motion/engine-review',{...input,seed,...flags})).status,400);
  }
  const film=await runEngine((await reviewEngine({...input,seed})).token);
  const single=revision(input,film,'Regenerate this shot');
  assert.equal((await post('motion/engine-review',{...single,seed,override:true})).status,400);
  assert.equal((await post('motion/engine-review',{...single,seed,mode:'auto'})).status,400);
  for (const change of [{action:'danger'},{action:'pin',source:'x'},{action:'cue',conversation:undefined}]) {
    assert.equal((await post('motion/renderer',{...single,...change})).status,400);
  }
  assert.equal((await post('motion/renderer',{...single,action:'cue',conversation:randomUUID()})).status,409);
  assert.deepEqual(await calls(),[]);
});

test('a hybrid review reuses only its own approved plan, with exact timing, compliant fallback and no second send',async()=>{
  const {body,library,skill}=await hybridExample('OrbitPlan');
  const input={...body,brief:{...body.brief,seconds:2}};
  const req=motionRequest(input);
  const row={layers:[{type:'circle',id:'dot',r:10}]};
  await install({reply:{scenes:[{...row,name:'Opening',frames:17},{...row,name:'Closing',frames:43}]}});
  const prepared=await preview({...req,skills:selectSkills(library,req.message,{lead:skill.id})});
  const {motion}=await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(motion?.previewId);
  const paired={...input,seed:3,skill:skill.id,guided:motion.previewId,mode:'prefer'};
  for (const diff of [{guided:randomUUID()},{conversation:randomUUID()},{brief:{...input.brief,brand:'Another'}}]) {
    assert.equal((await post('motion/engine-review',{...paired,...diff})).status,409);
  }
  assert.equal((await post('motion/engine-review',{...paired,mode:undefined})).status,400);
  const auto=await reviewEngine({...paired,mode:'auto'});
  assert.deepEqual(auto.inputs,[]);
  const kept=await runEngine(auto.token);
  assert.deepEqual(kept.after.scenes!.map(s=>s.name),['Opening','Closing']);
  assert.deepEqual(kept.origins,motion.origins);
  const review=await reviewEngine(paired);
  assert.doesNotMatch(JSON.stringify(review),/Opening|Closing|PrivateBrand|Hold a quiet finish/);
  assert.deepEqual(review.inputs.map(item=>item.frames),[17,43]);
  const mixed=await runEngine(review.token);
  assert.deepEqual(mixed.after.scenes!.map(s=>s.name),['Engine side','Engine side']);
  assert.deepEqual(mixed.after.scenes!.map(s=>[s.from,s.frames]),[[0,17],[17,43]]);
  assert.deepEqual(mixed.after.sounds,motion.after.sounds);
  assert.equal((await calls()).filter(call=>call.input).length,1);
});

test('a local draft cannot stand in for a lead plan even with matching project, brief and conversation',async()=>{
  const {body,skill}=await hybridExample('OrbitLocal');
  const input={...body,brief:defaultMotion('Animate the Orbit logo')};
  const local=await api<MotionProposal>('motion/draft',input);
  const other={...input,guided:local.previewId,skill:skill.id,mode:'auto',seed:8};
  assert.equal((await post('motion/engine-review',other)).status,409);
  assert.deepEqual(await calls(),[]);
});

test('Auto keeps a planned launch opening and closing title and sends only unplanned beats to the matching engine',async()=>{
  const {body,skill,library}=await hybridExample('OrbitLaunch');
  const input={...body,brief:defaultMotion('Create a 2 second launch film for Cue')};
  const req=motionRequest(input);
  await install({reply:{scenes:[{shot:1,name:'Intro',layers:[{type:'circle',id:'moon',r:12}]}]}});
  const prepared=await preview({...req,skills:selectSkills(library,req.message,{lead:skill.id})});
  const {motion}=await api<DesktopReply>(dispatch(prepared.id));
  assert.ok(motion?.previewId);
  const paired={...input,seed:88,mode:'auto',skill:skill.id,guided:motion.previewId};
  const review=await reviewEngine(paired);
  const slots=motion.after.scenes!;
  assert.ok(review.inputs.length>0);
  assert.deepEqual(review.inputs.map(item=>item.shot),slots.slice(1,-1).map((_,i)=>i+2));
  const mixed=await runEngine(review.token);
  assert.deepEqual(mixed.after.sounds,motion.after.sounds);
  assert.deepEqual(mixed.after.scenes![0].layers,slots[0].layers);
  assert.deepEqual(mixed.after.scenes!.at(-1)!.layers,slots.at(-1)!.layers);
  assert.ok(mixed.after.scenes!.slice(1,-1).every(s=>s.name==='Engine side'));
  assert.deepEqual(await api('motion/draft',{...input,check:mixed.scope}),{ok:true});
  assert.equal((await calls()).filter(call=>call.input).length,1);
});

const openingRequest = (body:DesktopRequest):DesktopRequest => ({
  ...body, reviewOpening:true, message:'Does the opening make sense?', policy:'Ask',
  range:{from:0,to:15}, sharing:{...none,details:true}, history:[], selection:null, guidance:undefined,
});
const hookReply = {frame:8,observation:'The opening holds.',alternative:'Try a tighter opening.'};

test('hook review shares just opening evidence once, with the selected model and no editing power',async()=>{
  const {body,file,edit}=await footage();
  await install({reply:hookReply});
  const raw=JSON.stringify({...edit,clips:[...edit.clips,{...edit.clips[0],id:'later',in:1.34,out:1.74}]});
  await fs.writeFile(file,raw);
  const input=openingRequest({...body,base:editHash(raw)});
  const plain=await preview(input);
  assert.deepEqual(plain.frames,[]);
  assert.doesNotMatch(plain.prompt,/Secret|1\.34|1\.74|1\.8|history|source1|"duration"/);
  assert.match(plain.prompt,/"frames":15/);
  const reviewed=await preview({...input,sharing:{...input.sharing,frames:true,transcript:true}});
  assert.match(reviewed.prompt,/CachedSecret/);
  assert.doesNotMatch(reviewed.prompt,/LaterSecret|FileSecret|NoteSecret|SpokenSecret|ClipSecret|1\.74|1\.8/);
  assert.ok(reviewed.frames.length>0 && reviewed.frames.length<=4);
  assert.ok(reviewed.frames.every(frame=>!frame.description.includes('source')));
  assert.deepEqual(await calls(),[]);
  assert.equal((await post(dispatch(plain.id))).status,410);
  const result=await api<DesktopReply>(dispatch(reviewed.id));
  assert.equal(result.hook?.frame,8);
  assert.equal(result.hook?.alternative,hookReply.alternative);
  assert.equal(result.hook?.tokens,undefined);
  assert.equal(result.text,hookReply.observation);
  assert.equal(result.suggestion,undefined);
  assert.equal((await post(dispatch(reviewed.id))).status,410);
  const sent=(await calls()).filter(c=>c.input);
  assert.equal(sent.length,1);
  assert.ok(sent[0].args.includes(input.model));
  assert.ok(sent[0].input.includes(reviewed.prompt));
  assert.deepEqual(sent[0].images,reviewed.frames.map(f=>f.url.split(',')[1]));
  assert.equal(await fs.readFile(file,'utf8'),raw);
  await assert.rejects(fs.access(turnFile(input.project,input.turn,true)));
});

test('hook review prompt ignores later shots and counts cached input only once',async t=>{
  const {body,edit,file}=await footage();
  const input=openingRequest(body);
  const first=await preview(input);
  const later=Array.from({length:50},(_,i)=>({...edit.clips[0],id:'later'+i,note:'Private note '+i}));
  const raw=JSON.stringify({...edit,clips:[...edit.clips,...later]});
  await fs.writeFile(file,raw);
  const longer={...input,base:editHash(raw)};
  const ordinary=await preview({...longer,reviewOpening:undefined});
  const focused=await preview(longer);
  assert.equal(focused.prompt,first.prompt);
  assert.ok(Buffer.byteLength(focused.prompt)<Buffer.byteLength(ordinary.prompt));
  assert.deepEqual(focused.frames,[]);
  assert.deepEqual(await calls(),[]);
  t.diagnostic('Prompt bytes with 51 shots · ordinary '+Buffer.byteLength(ordinary.prompt)+' · opening '+Buffer.byteLength(focused.prompt));
  const answer={type:'item.completed',item:{type:'agent_message',text:JSON.stringify(hookReply)}};
  const usage={type:'turn.completed',usage:{input_tokens:120,cached_input_tokens:80,output_tokens:23}};
  await install({send:'console.log('+JSON.stringify(JSON.stringify(answer)+'\n'+JSON.stringify(usage))+')'});
  const result=await api<DesktopReply>(dispatch(focused.id));
  assert.equal(result.hook?.tokens,143);
  assert.equal((await calls()).filter(call=>call.input).length,1);
});

test('hook review refuses expanded authority and rechecks protected footage and revocation',async()=>{
  const {body,protect}=await footage();
  const input=openingRequest(body);
  for(const patch of [{reviewOpening:'yes'},{policy:'Edit'},{selection:body.selection},{guidance:'private'},
    {history:body.history},{range:undefined},{range:{from:1,to:5}},{sharing:all},{direction:{mode:'direct',locks:[]}}]){
    assert.equal((await post('requests',{...input,...patch})).status,400);
  }
  const images=await preview({...input,sharing:{...input.sharing,frames:true}});
  await api('sharing',{...enabled,allowFrames:false});
  assert.equal((await post(dispatch(images.id))).status,410);
  const pending=await preview(input);
  await protect();
  assert.equal((await post(dispatch(pending.id))).status,409);
  assert.equal((await post('requests',input)).status,409);
  assert.deepEqual(await calls(),[]);
});

test('hook review rejects edit operations, invalid observations and timestamps outside the window',async()=>{
  const {body}=await footage();
  const input=openingRequest(body);
  for (const patch of [{frame:-1},{frame:1.5},{frame:15},{observation:'  '},{alternative:3},{operations:[]}]){
    await install({reply:{...hookReply,...patch}});
    const review=await preview(input);
    assert.equal((await post(dispatch(review.id))).status,422);
  }
  await assert.rejects(fs.access(turnFile(input.project,input.turn,true)));
});

test('hook review withholds copied words when another recording has a privacy mask',async()=>{
  const {owner,source,protect,edit}=await footage();
  const other=await importDesktopMedia(owner.id,'Other.mp4',Readable.from([otherSample]));
  const cut=await video(owner.id,[other.mediaId,source.mediaId]);
  const file=projectPath(cut.id,'edit.json');
  await fs.writeFile(file,JSON.stringify({...edit,clips:[{...edit.clips[0],src:other.src}]}));
  const input=openingRequest(await draft(cut.id));
  input.sharing.transcript=true;
  input.range!.to=54;
  assert.match((await preview(input)).prompt,/SpokenSecret/);
  await protect();
  const after=await preview(input);
  assert.doesNotMatch(after.prompt,/SpokenSecret/);
  checkOmission(after,/Words/i,/protected/i);
});
