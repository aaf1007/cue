import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {AgentReply, AgentTarget} from '../shared/assistant.ts';
import type {DesktopVideo} from '../shared/desktopLibrary.ts';
import type {DesktopRequest} from '../shared/desktopAgent.ts';
import type {EditDoc} from '../shared/types.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {ChatBook, chatRequest, checkPreview, checkRestore, checkReview, checkWatch, mayApply, previewEdit, noSharing, opensMotionStudio} from '../src/desktop/agentChat.ts';

for (const [message, hasFootage, opens] of [
  ['How should I animate my logo?', false, false],
  ['Review my launch video', true, false],
  ['Make a first cut', false, false],
  ['Make a quick montage from my clips', true, false],
  ['Tighten the opening', true, false],
  ['A ribbon unfurls into a comet', false, true],
  ['Preview a logo reveal', true, true],
  ['Make a Cue launch film from this reference', false, true],
] as const) {
  test('Route the draft “' + message + '” to ' + (opens ? 'motion review' : 'chat'), () => {
    assert.equal(opensMotionStudio(message, {hasFootage}), opens);
  });
}

const video: DesktopVideo = {id:'v1', projectId:'p', mediaIds:[], brief:'First cut', createdAt:1, title:'Duplicate'};
const sibling = {...video, id:'v2', brief:'Other story'};
const selection = {kind:'clip', id:'same'} as const;
const input = {model:'gpt-6-luna', selection, base:'first', range:{from:5, to:45},
  allowFrames:true, allowTranscript:true, sharing:noSharing, guidance:'Style notes'} as const;
const replyFor = (req: DesktopRequest): AgentReply => ({
  type:'studio_reply', role:'Director', text:'A tighter cut',
  suggestion:{project:req.project, turn:req.turn, title:'Trim clip', changes:['Trim'], automatic:true,
    posters:[{src:'raw/never.jpg', at:1}], target:selection},
});
function memory() {
  const data = new Map<string, string>();
  return {data, getItem:(key: string) => data.get(key) ?? null, setItem:(key: string, value: string) => data.set(key, value)};
}

test('motion turns stay in their chat without replaying a brief, assets or reference data as history', () => {
  const store = memory();
  const book = new ChatBook(store);
  const first = book.forVideo(video).chats[0];
  const note = {project:video.id, conversation:first.id, model:input.model, base:input.base,
    message:first.draft, answer:'27 shots with a quick opening', motion:'local' as const, previewId:'private-token'};
  book.recordMotion(note, first.draft);
  assert.equal(book.forVideo(video).chats[0].draft, '');
  book.change(video.id,first.id,{draft:'Unsent follow-up'});
  book.open(video.id);
  book.recordMotion({...note, message:'Why that opening?', motion:'agent'}, first.draft);
  const [active, earlier] = new ChatBook(store).forVideo(video).chats;
  assert.deepEqual(active.turns, []);
  assert.equal(earlier.draft, 'Unsent follow-up');
  assert.deepEqual(earlier.turns.map(t=>t.motion), ['local','agent']);
  assert.doesNotMatch(JSON.stringify(earlier), /private-token/);
  const request = chatRequest({...input, video, chat:earlier, range:undefined,
    sharing:{frames:true,details:true,transcript:true,notes:true,history:true}});
  assert.equal(request.sharing.history,false);
  assert.deepEqual(request.history, []);
});

test('a local motion note between regular turns never expands their model context', () => {
  const book = new ChatBook(memory());
  const chat = book.forVideo(video).chats[0];
  const request = chatRequest({...input, video, chat});
  book.receive(request, {type:'studio_reply',role:'Director',text:'Original answer'});
  book.recordMotion({...request,message:'Draft notes',answer:'Local observations',motion:'kept'});
  const next = chatRequest({...input, video, chat:book.forVideo(video).chats[0], range:undefined,
    sharing:{frames:true,details:true,transcript:true,notes:true,history:true}});
  assert.deepEqual(next.history.map(row=>row.text), [chat.draft, 'Original answer']);
});

test('an idea is seeded once, including when all text was deliberately cleared', () => {
  const storage = memory();
  const book = new ChatBook(storage);
  const first = book.forVideo(video).chats[0];
  assert.equal(first.draft, 'First cut');
  book.change(video.id, first.id, {draft:''});
  const reopened = new ChatBook(storage);
  assert.equal(reopened.forVideo(video).chats[0].draft, '');
  reopened.open(video.id);
  const [next, earlier] = reopened.forVideo(video).chats;
  assert.notEqual(next.id, first.id);
  assert.equal(earlier.id, first.id);
  assert.equal(next.draft, '');
});

test('first chat and its original brief survive a restart before the first keystroke', () => {
  const storage = memory();
  const original = new ChatBook(storage).forVideo(video).chats[0];
  const restored = new ChatBook(storage).forVideo({...video, brief:'Replaced'}).chats[0];
  assert.deepEqual(restored, original);
});

test('late replies survive reopening and stay with the originating video and chat, without their attachments', () => {
  const storage = memory();
  const book = new ChatBook(storage);
  const first = book.forVideo(video).chats[0];
  const request = chatRequest({...input, video, chat:first});
  book.open(video.id);
  const other = book.forVideo(video).chats[0];
  book.change(video.id, other.id, {draft:'Later'});
  book.forVideo(sibling);
  book.receive(request, replyFor(request));
  const reopened = new ChatBook(storage);
  assert.equal(reopened.forVideo(sibling).chats[0].draft, 'Other story');
  assert.deepEqual(reopened.forVideo(sibling).chats[0].turns, []);
  const [active, previous] = reopened.forVideo(video).chats;
  assert.equal(active.draft, 'Later');
  assert.deepEqual(active.turns, []);
  assert.equal(previous.draft, '');
  assert.equal(previous.turns[0].answer, 'A tighter cut');
  assert.equal(previous.turns[0].status, 'proposed');
  assert.equal(previous.turns[0].model, request.model);
  assert.equal(previous.turns[0].policy, request.policy);
  assert.doesNotMatch([...storage.data.values()].join(''), /never.jpg|Style notes|sharing|automatic/);
  reopened.open(video.id, first.id);
  assert.equal(reopened.forVideo(video).chats[0].id, first.id);
});

test('a regenerate reply saves only its safe text and explanation in the original chat', () => {
  const storage = memory();
  const local = new ChatBook(storage);
  const original = local.forVideo(video).chats[0];
  const sent = chatRequest({...input, video, chat:original});
  local.change(video.id, original.id, {draft:'Keep this newer draft'});
  local.open(video.id);
  local.forVideo(sibling);
  const late = {...replyFor(sent), target:selection, regenerate:'Your cut changed while waiting.'};
  local.receive(sent, late);
  const reopened = new ChatBook(storage);
  const [active, previous] = reopened.forVideo(video).chats;
  assert.deepEqual(active.turns, []);
  assert.deepEqual(reopened.forVideo(sibling).chats[0].turns, []);
  assert.equal(previous.draft, 'Keep this newer draft');
  const [item] = previous.turns;
  assert.equal(item.answer, late.text);
  assert.equal(item.message, sent.message);
  assert.equal(item.regenerate, late.regenerate);
  assert.equal(item.status, undefined);
  assert.equal(item.plan, undefined);
  assert.equal(item.target, undefined);
  assert.equal(mayApply(sent, late), false);
});

test('storage failure keeps new work available locally and retry can save it', () => {
  const storage = memory();
  let full = true;
  const book = new ChatBook({...storage, setItem(key, text) {
    if (full) throw new Error('quota');
    storage.setItem(key, text);
  }});
  const {id} = book.forVideo(video).chats[0];
  book.change(video.id, id, {draft:'Keep me'});
  assert.ok(book.forVideo(video).warning);
  assert.equal(book.forVideo(video).chats[0].draft, 'Keep me');
  full = false;
  book.change(video.id, id, {});
  assert.ok(!book.forVideo(video).warning);
  assert.equal(new ChatBook(storage).forVideo(video).chats[0].draft, 'Keep me');
});

test('unreadable chat data is never overwritten with a new draft', () => {
  const storage = memory();
  const first = new ChatBook(storage);
  first.change(video.id, first.forVideo(video).chats[0].id, {draft:'One'});
  const [key] = storage.data.keys();
  storage.data.set(key, '{damaged');
  const reopened = new ChatBook(storage);
  const loaded = reopened.forVideo(video);
  assert.ok(loaded.warning);
  reopened.change(video.id, loaded.chats[0].id, {draft:'New'});
  assert.equal(storage.getItem(key), '{damaged');
});

test('an unreadable timestamp cannot crash the conversation on reopen', () => {
  const storage = memory();
  const first = new ChatBook(storage);
  const req = chatRequest({...input, video, chat:first.forVideo(video).chats[0]});
  first.receive(req, replyFor(req));
  const [key] = storage.data.keys();
  const chats = JSON.parse(storage.getItem(key)!);
  chats[0].turns[0].date = 1e27;
  storage.data.set(key, JSON.stringify(chats));
  assert.ok(new ChatBook(storage).forVideo(video).warning);
});

test('history and guidance require an explicit choice', () => {
  const book = new ChatBook(memory());
  const req = chatRequest({...input, video, chat:book.forVideo(video).chats[0]});
  book.receive(req, replyFor(req));
  const chat = {...book.forVideo(video).chats[0], draft:'Another'};
  const next = chatRequest({...input, video, chat});
  assert.deepEqual(next.sharing, {details:false, transcript:false, frames:false, notes:false, history:false});
  assert.equal(next.guidance, undefined);
  assert.deepEqual(next.history, []);
  assert.notEqual(next.turn, req.turn);
  assert.equal(next.conversation, req.conversation);
  assert.deepEqual(next.range, {from:5,to:45});
  const shared = chatRequest({...input, video, chat, range:undefined,
    sharing:{details:true, frames:true, transcript:true, notes:true, history:true}});
  assert.equal(shared.sharing.frames, true);
  assert.equal(shared.sharing.transcript, true);
  assert.equal(shared.guidance, 'Style notes');
  assert.deepEqual(shared.history, [{role:'user', text:'First cut'}, {role:'assistant', text:'A tighter cut'}]);
});

test('turning off frame sharing also withholds replies that may describe stills', () => {
  const local = new ChatBook(memory());
  const sent = chatRequest({...input, video, chat:local.forVideo(video).chats[0]});
  local.receive(sent, replyFor(sent));
  const next = chatRequest({...input, video, chat:local.forVideo(video).chats[0], range:undefined, allowFrames:false,
    sharing:{details:true, frames:true, transcript:true, notes:true, history:true}});
  assert.equal(next.sharing.frames, false);
  assert.equal(next.sharing.history, false);
  assert.deepEqual(next.history, []);
  assert.equal(next.guidance, 'Style notes');
});

for (const [reason, overrides] of Object.entries({
  'selected range':{range:input.range}, 'disabled transcript':{allowTranscript:false},
  'unchecked transcript':{transcript:false}, 'unchecked details':{details:false}, 'unchecked notes':{notes:false},
})) {
  test('no editor guidance or conversation history for ' + reason, () => {
    const local = new ChatBook(memory());
    const sent = chatRequest({...input, video, chat:local.forVideo(video).chats[0]});
    local.receive(sent, replyFor(sent));
    const {range, allowTranscript = true, ...choices} = {range:undefined, allowTranscript:true, ...overrides};
    const next = chatRequest({...input, video, chat:local.forVideo(video).chats[0], range, allowTranscript,
      sharing:{details:true, frames:true, transcript:true, notes:true, history:true, ...choices}});
    assert.equal(next.guidance, undefined);
    assert.deepEqual(next.history, []);
    assert.equal(next.sharing.notes, false);
    assert.equal(next.sharing.history, false);
    if (!allowTranscript) assert.equal(next.sharing.transcript, false);
  });
}

const book = new ChatBook(memory());
const request = chatRequest({...input, video, chat:book.forVideo(video).chats[0]});
const reply = replyFor(request);
const preview = {model:request.model, id:crypto.randomUUID(), prompt:'Actual text', expiresAt:Date.now()+60000, frames:[]};
test('the normal composer always edits even after a previous advice-only reply', () => {
  const store = memory();
  const local = new ChatBook(store);
  const chat = local.forVideo(video).chats[0];
  const old = {...request,policy:'Ask' as const,conversation:chat.id};
  local.receive(old,replyFor(old));
  const reopened = new ChatBook(store);
  const previous = reopened.forVideo(video).chats[0];
  assert.equal(previous.turns[0].policy,'Ask');
  const fresh = chatRequest({...input, video, chat:{...previous,draft:'Can u make me a diml video'}, selection:null,
    range:undefined, sharing:{...noSharing,details:true}});
  assert.equal(fresh.policy,'Edit');
  const answer = replyFor(fresh);
  assert.equal(mayApply(fresh,answer), true);
  assert.equal(mayApply(fresh,{...answer,suggestion:{...answer.suggestion!,automatic:false}}), false);
  reopened.receive(fresh,answer);
  assert.equal(new ChatBook(store).forVideo(video).chats[0].turns.at(-1)?.status,'proposed');
});
test('a current preview and eligible small edit are accepted', () => {
  checkPreview(request, preview);
  assert.ok(mayApply(request, reply));
});
for (const [name, change] of Object.entries({
  'effort mismatch': {effort:'high' as const}, 'provider mismatch': {model:'claude-opus-5-5' as const}, expired:{expiresAt:0},
  'unreadable omission': {omitted:[{kind:'Transcript', reason:''}]},
  'unrequested stills': {frames:[{description:'Take 1', url:'data:image/jpeg;base64,AAAA'}]},
})) {
  test('do not present or send a preview with ' + name, () => {
    assert.throws(() => checkPreview(request, {...preview, ...change}));
  });
}
test('frame opt-in cannot authorize arbitrary URLs', () => {
  assert.throws(() => checkPreview({...request, sharing:{...noSharing, frames:true}},
    {...preview, frames:[{description:'Bad', url:'https://other.invalid/frame.jpg'}]}));
});
test('file and footage permissions stay independent and matching cannot use automatic apply', () => {
  const local = new ChatBook(memory());
  const chat = local.forVideo(video).chats[0];
  const reference = {kind:'file', id:'ref', frames:true} as const;
  const options = {...input, video, chat, reference, sharing:{...noSharing, details:true}};
  const approved = chatRequest(options);
  const footage = {description:'Take 1', url:'data:image/jpeg;base64,AAAA'};
  const example = {...footage, reference:true as const};
  checkPreview(approved, {...preview, frames:[example]});
  const sheet = {...example, cells:9};
  assert.throws(() => checkPreview(approved, {...preview, frames:[sheet]}));
  assert.throws(() => checkPreview(approved, {...preview, frames:Array(7).fill(example)}));
  const detailed = {...options, reference:{...reference, frames:'detail' as const}};
  const request = chatRequest(detailed);
  checkPreview(request, {...preview, frames:[sheet, {...sheet,cells:1}]});
  assert.throws(() => checkPreview(request, {...preview, frames:Array(15).fill(sheet)}));
  assert.throws(() => checkPreview(request, {...preview, frames:[{...sheet,cells:-1}]}));
  assert.deepEqual(chatRequest({...detailed,allowFrames:false}).reference, {...reference, frames:false});
  assert.throws(() => checkPreview(approved, {...preview, frames:[footage]}));
  const noImages = chatRequest({...options, allowFrames:false});
  assert.deepEqual(noImages.reference, {...reference, frames:false});
  assert.throws(() => checkPreview(noImages, {...preview, frames:[example]}));
  const footageOnly = chatRequest({...options, sharing:{...noSharing, frames:true}});
  assert.equal(footageOnly.reference, undefined);
  assert.throws(() => checkPreview(footageOnly, {...preview, frames:[example]}));
  assert.equal(mayApply(approved, replyFor(approved)), false);
  local.receive(approved, replyFor(approved));
  assert.equal(chatRequest({...input, video, chat:local.forVideo(video).chats[0]}).reference, undefined);
});
for (const [name, change] of Object.entries({
  'other video':{project:sibling.id}, 'other turn':{turn:crypto.randomUUID()},
  'legacy small edit without selection':{policy:'Hybrid' as const,selection:null},
  'legacy small edit with different target':{policy:'Hybrid' as const,selection:{...selection,id:'else'}},
  'review required':{policy:'Review' as const}, 'advice only':{policy:'Ask' as const},
})) {
  test('no automatic apply for ' + name, () => assert.equal(mayApply({...request, ...change}, reply), false));
}
test('advice only or a reply naming a sibling cannot leave an actionable proposal', () => {
  for (const change of [{policy:'Ask' as const}, {project:sibling.id}, {turn:crypto.randomUUID()}]) {
    const local = new ChatBook(memory());
    const message = chatRequest({...input, video, chat:local.forVideo(video).chats[0]});
    const other = {...message, ...change};
    local.receive({...message, policy:other.policy}, replyFor(other));
    assert.equal(local.forVideo(video).chats[0].turns[0].status, undefined);
  }
});

const clip = {id:'same', src:'raw/A.mp4', in:0, out:4};
const before: EditDoc = {version:2, fps:30, width:1080, height:1920, clips:[clip], texts:[]};
const after: EditDoc = {...before, clips:[{...clip, out:3.5}]};
const masked = {...before, clips:[{...clip, blur:[{x:0,y:0,w:.5,h:.5}]}]};
const protectedRules = sourceRulesForEdit(masked);
const review = {request, project:video.id, conversation:request.conversation, base:'first', selection, range:input.range, before, after,
  edit:before, disk:before, hash:'first', sources:[clip.src], localRules:[], savedRules:[]};
test('verified current and proposed edits can be compared', () => {
  checkReview(review);
  checkReview({...review, before:masked, after:masked, disk:masked, edit:masked, savedRules:protectedRules});
});
for (const [name, change] of Object.entries({
  'wrong video':{project:sibling.id}, 'wrong chat':{conversation:'elsewhere'}, 'new selection':{selection:null}, 'range moved':{range:{from:2,to:45}},
  'new saved revision':{hash:'new'}, 'new editor revision':{base:'new'}, 'trim on screen':{edit:after},
  'disk changed':{disk:after}, 'missing proposal':{after:null}, 'unavailable recording':{sources:[]},
  'missing ledger':{savedRules:undefined}, 'editor unverified':{localRules:undefined},
  'local mask':{localRules:protectedRules}, 'new protection on disk':{savedRules:protectedRules},
  'uncovered proposal':{before:masked, edit:masked, disk:masked, savedRules:protectedRules},
  'new proposal protects the current cut':{after:masked},
})) {
  test('block unsafe comparison and application for ' + name, () => assert.throws(() => checkReview({...review, ...change})));
}

for (const [side, change] of [
  ['Current', {after:masked}],
  ['Proposed', {before:masked, edit:masked, disk:masked}],
] as const) {
  test(side + ' privacy conflict identifies the affected side and gives a local repair path', () => {
    assert.throws(() => checkReview({...review, ...change}), new RegExp(side + ' cut.*protected footage.*timeline', 'i'));
  });
}

const proposal = book.receive(request, reply);
const restoring = {...review, request:proposal, selection:null, range:undefined};
test('restore can return to the reviewed selection without authorizing an edit', () => {
  assert.equal(checkRestore(restoring), undefined);
  assert.throws(() => checkReview(restoring), /selection changed/);
});
for (const [name, change] of Object.entries({
  'another video':{project:sibling.id}, 'another conversation':{conversation:'other'},
  'saved trim':{base:'later', hash:'later', edit:after, disk:after}, 'unsaved trim':{edit:after},
  'deleted target':{request:{...proposal, selection:{...selection,id:'gone'}}},
  'invalid range':{request:{...proposal, range:{from:1,to:121}}},
  'dismissal':{request:{...proposal, status:'dismissed' as const}},
  'missing footage':{sources:[]}, 'new protection':{savedRules:protectedRules},
})) {
  test('cannot restore a selection after ' + name, () => assert.throws(() => checkRestore({...restoring, ...change})));
}

const watching = {...review, request:{...proposal,status:'applied' as const}, edit:after, disk:after,
  base:'later', hash:'later', selection:null, range:undefined};
test('an applied change can cue its surviving target without authorizing Undo on a later revision', () => {
  assert.deepEqual(checkWatch(watching), selection);
  assert.throws(() => checkReview(watching), /cut changed/);
});
for (const [name, change] of Object.entries({
  'unapplied suggestion':{request:proposal}, 'sibling':{project:sibling.id}, 'other chat':{conversation:'else'},
  'missing target':{request:{...watching.request, target:{...selection,id:'gone'}}},
  'missing source':{sources:[]}, 'unverified rules':{savedRules:undefined}, 'protected cut':{localRules:protectedRules},
  'save in progress':{hash:'older'}, 'unsaved change':{edit:before},
})) {
  test('Watch refuses ' + name, () => assert.throws(() => checkWatch({...watching, ...change})));
}

for (const [name, target, changes] of [
  ['caption', {kind:'text',id:'title'}, {texts:[{kind:'caption',id:'title',text:'Intro',clip:'same',start:1}]}],
  ['sound', {kind:'sound',id:'ding'}, {sounds:[{id:'ding',src:'ding',clip:'same',start:1}]}],
] satisfies [string, AgentTarget, Partial<EditDoc>][]) {
  test('Watch follows a moved ' + name + ' on the current cut', () => {
    const edit: EditDoc = {...after, ...changes, clips:[{...clip,id:'inserted'}, ...after.clips]};
    assert.deepEqual(checkWatch({...watching, request:{...watching.request,target}, edit, disk:edit}), target);
  });
}

for (const start of [-3, 5]) {
  test('Watch refuses a sound outside the cut at ' + start + ' seconds', () => {
    const edit = {...after, sounds:[{id:'ding',src:'ding',start}]};
    const request = {...watching.request,target:{kind:'sound',id:'ding'} as const};
    assert.throws(() => checkWatch({...watching, request, edit, disk:edit}));
  });
}

test('asking from a pin sends no previous draft or images, and cannot follow another selection', () => {
  const storage = memory();
  const book = new ChatBook(storage);
  const older = book.forVideo(video).chats[0];
  const pinned = book.pin(video,'Let the train breathe',selection.id);
  assert.notEqual(older.id,pinned.id);
  assert.equal(new ChatBook(storage).forVideo(video).chats[1].draft,video.brief);
  const draft = {...input,chat:pinned,video,range:undefined,sharing:{...noSharing,details:true}};
  assert.throws(() => chatRequest({...draft,selection:null}),/pinned shot/);
  assert.throws(() => chatRequest({...draft,range:input.range}),/pinned shot/);
  const request = chatRequest(draft);
  assert.equal(request.message,pinned.draft);
  assert.deepEqual(request.history,[]);
  assert.equal(request.sharing.frames,false);
  assert.equal(request.direction?.only,selection.id);
  book.receive(request,replyFor(request));
  const [latest, previous] = new ChatBook(storage).forVideo(video).chats;
  assert.equal(latest.pinClip,undefined);
  assert.equal(previous.draft,video.brief);
  assert.equal(book.pin(video,'At 0.1 seconds',selection.id).id,latest.id);
});

test('editing the message recomputes roles while the reviewed versions stay exact and guidance stays out of chat storage', () => {
  const installed = {name:'Travel',id:'travel',description:'A travel film',version:'one',source:'Private path',
    instructions:'Private guidance',enabled:true,files:[],access:[],tools:[],omitted:['tool'],canRollback:false};
  const routing = {library:[installed],choice:{}};
  const storage = memory();
  const book = new ChatBook(storage);
  const chat = book.forVideo(video).chats[0];
  const base = {...input,video,chat,routing};
  assert.deepEqual(chatRequest(base).skills?.versions,[]);
  assert.equal(chatRequest({...base,routing:{library:[],choice:{}}}).skills,undefined);
  const chosen = chatRequest({...base,chat:{...chat,draft:'My travel reel'}});
  assert.deepEqual(chosen.skills?.versions,[{id:'travel',version:'one'}]);
  assert.doesNotMatch(JSON.stringify(chosen),/Private/);
  const skills = [{...installed,role:'lead' as const,reason:'Matches travel'}];
  checkPreview(chosen,{...preview,skills});
  assert.throws(()=>checkPreview(chosen,preview),/skills changed/);
  assert.throws(()=>checkPreview(chosen,{...preview,skills:[{...skills[0],version:'two'}]}),/skills changed/);
  const coverage = {takes:[{alias:'source1',evidence:{status:'visual' as const,samples:[{at:0,labels:['Private subject']}]}}],
    protected:1,unavailable:0};
  const saved = book.receive(chosen,replyFor(chosen),{preview:{skills,coverage}});
  assert.deepEqual(saved.coverage,{visual:1,timing:0,protected:1,unavailable:0});
  assert.equal(saved.roles?.[0].name,'Travel');
  assert.doesNotMatch(JSON.stringify([...storage.data.values()]),/Private/);
});

test('scene labels remain a one-request choice and cannot grant follow-up history or images', () => {
  const book = new ChatBook(memory());
  const chat = book.forVideo(video).chats[0];
  const base = {...input,chat,video,range:undefined,sceneLabels:true,direction:{mode:'direct' as const,locks:[]}};
  assert.equal(chatRequest(base).sceneLabels,undefined);
  const request = chatRequest({...base,sharing:{...noSharing,details:true}});
  assert.equal(request.sceneLabels,true);
  assert.equal(request.sharing.frames,false);
  assert.equal(book.receive(request,{...replyFor(request),recentTurns:1}).recentTurns,undefined);
});

test('a storyboard selection limits a revision until cleared or deliberately handed back',()=>{
  const book = new ChatBook(memory());
  const chat = book.forVideo(video).chats[0];
  const direction = {mode:'direct' as const,locks:['intro']};
  const revise = {turn:'previous',shot:'middle',holds:['ending']};
  const draft = {...input,video,chat:{...chat,draft:'Let this breathe'},range:undefined,
    selection:null,revise,direction,sharing:{...noSharing,details:true}};
  assert.equal(chatRequest(draft).direction?.only,'middle');
  assert.equal(chatRequest({...draft,revise:{...revise,shot:undefined}}).direction?.only,undefined);
  for (const message of ['You decide','Handle the rest']) {
    const next = {...draft,chat:{...chat,draft:message}};
    const handoff = chatRequest(next);
    assert.deepEqual(handoff.direction,direction);
    assert.equal(handoff.revise?.shot,undefined);
    assert.deepEqual(handoff.revise?.holds,['ending']);
    assert.equal(chatRequest({...next,chat:{...next.chat,pinClip:'middle'}}).direction?.only,'middle');
    assert.equal(chatRequest({...next,direction:{...direction,only:'middle'}}).direction?.only,'middle');
  }
});

test('an unaccepted opening and its pins follow the draft without being sent as extra context',()=>{
  const storage = memory();
  const book = new ChatBook(storage);
  const chat = book.forVideo(video).chats[0];
  const request = chatRequest({...input,video,chat,selection:null,range:undefined,direction:{mode:'direct',locks:[]}});
  const item = book.receive(request,replyFor(request));
  const pin = {id:'pin1',clip:'shot1',start:.5,x:.3,y:.2,text:'Private note'};
  const chosen = book.updatePreview(item,{opening:'B',pins:[pin],holds:['shot2']});
  const edit:EditDoc = {version:2,width:640,height:360,fps:30,clips:[{id:'shot1',src:'raw/shot.mp4',in:0,out:2}],texts:[]};
  const shown = previewEdit(edit,chosen);
  assert.deepEqual(shown.comments,[pin]);
  assert.equal(shown.clips[0].visuals?.[0].kind,'punch');
  const reloaded = new ChatBook(storage).forVideo(video).chats[0];
  assert.deepEqual(previewEdit(edit,reloaded.turns[0]),shown);
  const revision = {...input,video,chat:{...reloaded,draft:'Slower',pinClip:'shot1'},range:undefined,
    selection:null,revise:{turn:item.turn,opening:'B' as const,shot:'shot1',holds:reloaded.turns[0].holds},direction:request.direction};
  assert.throws(()=>chatRequest(revision),/draft timeline/);
  const ask = chatRequest({...revision,sharing:{...noSharing,details:true}});
  assert.equal(ask.direction?.only,'shot1');
  assert.equal(ask.revise?.opening,'B');
  assert.equal(mayApply(ask,replyFor(ask)),false);
  assert.doesNotMatch(JSON.stringify(ask),/Private note/);
  const result = book.receive(ask,replyFor(ask));
  assert.deepEqual(result.pins,[pin]);
  assert.deepEqual(result.holds,['shot2']);
  assert.equal(result.opening,undefined);
  assert.equal(previewEdit({...edit,clips:[]},result).comments,undefined);
});

test('hook notes keep the unsent draft and pin, survive reopening, and never join outgoing chat history',()=>{
  const store=memory();
  const book=new ChatBook(store);
  const chat=book.forVideo(video).chats[0];
  book.change(video.id,chat.id,{draft:'Unsent note',pinClip:'same'});
  const request:DesktopRequest={...input,project:video.id,conversation:chat.id,turn:'check1',policy:'Ask',history:[],
    reviewOpening:true,selection:null,range:{from:0,to:45},message:'Review opening'};
  const hook={frame:23,alternative:'Try the end first.',tokens:185};
  book.recordHook(request,{type:'studio_reply',role:'Director',text:'Private feedback',hook},'provider');
  const [saved]=new ChatBook(store).forVideo(video).chats;
  assert.equal(saved.draft,'Unsent note');
  assert.equal(saved.pinClip,'same');
  assert.deepEqual(saved.turns[0].hook,{...hook,origin:'provider'});
  const full={...noSharing,frames:true,transcript:true,details:true,notes:true,history:true};
  const next=chatRequest({...input,range:undefined,video,chat:saved,sharing:full});
  assert.deepEqual(next.history,[]);
  assert.equal(next.sharing.history,false);
  for(const result of [{...hook,frame:45},{...hook,frame:-1},undefined]){
    assert.throws(()=>book.recordHook({...request,turn:'new'},{type:'studio_reply',role:'Director',text:'Review',hook:result},'provider'));
  }
  assert.equal(book.forVideo(video).chats[0].turns.length,1);
});
