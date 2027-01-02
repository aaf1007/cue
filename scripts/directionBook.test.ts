import assert from 'node:assert/strict';
import {test} from 'node:test';
import {delegation, delegateMessage} from '../shared/direction.ts';
import {emptyEdit} from '../shared/types.ts';
import {activeDirection, answerPrompt, awaiting, DirectionBook} from '../src/desktop/directionBook.ts';
import type {DesktopVideo} from '../shared/desktopLibrary.ts';
import type {DesktopRequest} from '../shared/desktopAgent.ts';

const video:DesktopVideo = {id:'v1',projectId:'p',title:'Coffee',createdAt:1,mediaIds:[]};
const request:DesktopRequest = {project:video.id,model:'gpt-6.3-astra',conversation:'chat',turn:'one',message:'Pitch a reel',
  base:'base',policy:'Edit',selection:null,direction:{mode:'direct',locks:[]},history:[],
  sharing:{details:true,notes:false,frames:false,transcript:false,history:false}};
const reply = {type:'studio_reply',role:'Director',text:'Open on the train.',
  directionNotes:{question:'Hold this shot?',assumptions:['No dialogue']}} as const;
function store() {
  const data = new Map<string,string>();
  return {getItem:(key:string)=>data.get(key) ?? null,setItem:(key:string,value:string)=>data.set(key,value)};
}

test('only a deliberate project lead persists beyond the next request and only within its project', () => {
  const storage = store();
  const book = new DirectionBook(storage);
  const choice = {lead:'cinematic',include:['caption']};
  book.start(video,{mode:'direct',choice,pin:true,sceneLabels:true,review:true});
  book.toggleLock(video.id,'opening');
  const pending = book.next(video.id);
  assert.equal(pending?.sceneLabels,true);
  assert.equal(pending?.review,true);
  book.choose(video.id,{choice:{lead:'other'}});
  book.consume(video.id,pending);
  assert.equal(book.next(video.id)?.choice?.lead,'other');
  book.consume(video.id,book.next(video.id));
  assert.equal(book.next(video.id),undefined);
  const reload = new DirectionBook(storage);
  assert.equal(reload.projectLead('p'),'cinematic');
  assert.equal(reload.projectLead('sibling'),undefined);
  assert.equal(reload.next(video.id),undefined);
  assert.deepEqual(activeDirection(reload.read(video.id),['opening']),{mode:'direct',locks:['opening']});
  assert.deepEqual(activeDirection(reload.read(video.id),[]).locks,[]);
  assert.deepEqual(reload.read('v2'),{mode:'quick',locks:[],decisions:[],assumptions:[]});
});

test('an approved brand follows the kept title on this video, without borrowing another title',()=>{
  const storage = store();
  const book = new DirectionBook(storage);
  const brand = 'Northwind';
  const layer = {id:'title',name:'Brand',type:'text' as const,text:brand,size:50};
  const title = {...emptyEdit(),scenes:[{version:1 as const,id:'release',name:'End title',from:0,frames:30,width:1280,height:720,layers:[layer]}]};
  assert.equal(book.approvedBrand(video.id,title),undefined);
  book.update(video.id,{brand});
  const next = new DirectionBook(storage);
  assert.equal(next.approvedBrand(video.id,title),brand);
  assert.equal(next.approvedBrand('other',title),undefined);
  assert.equal(next.approvedBrand(video.id,emptyEdit()),undefined);
  layer.text = 'Unrelated';
  assert.equal(next.approvedBrand(video.id,title),undefined);
});

test('questions, delegated choices, mode and locks survive new conversations and a relaunch', () => {
  const storage = store();
  const book = new DirectionBook(storage);
  book.start(video,{mode:'direct'});
  const pitch = {...reply,directionNotes:{...reply.directionNotes,assumptions:['No dialogue']}};
  book.record(request,pitch);
  book.toggleLock(video.id,'opening');
  const next = new DirectionBook(storage);
  assert.equal(awaiting(next.read(video.id))?.question,'Hold this shot?');
  next.record({...request,conversation:'other',message:'You decide'}, {...pitch,regenerate:'Stale'});
  assert.ok(awaiting(next.read(video.id)));
  next.record({...request,message:'You decide'},pitch);
  assert.equal(awaiting(next.read(video.id)),undefined);
  assert.equal(next.read(video.id).mode,'direct');
  assert.equal(next.read(video.id).decisions[0].delegated,true);
  next.reopen(video.id,'one');
  assert.ok(awaiting(next.read(video.id)));
  next.record({...request,message:'Handle the rest'},pitch);
  const final = new DirectionBook(storage).read(video.id);
  assert.equal(final.mode,'quick');
  assert.deepEqual(final.locks,['opening']);
  assert.equal(final.decisions[0].answer,'Handle the rest');
});

test('a damaged direction cannot silently lose locks', () => {
  const storage = store();
  storage.setItem('cue.direction.v1','{');
  const book = new DirectionBook(storage);
  book.toggleLock('v1','opening');
  assert.equal(book.unreadable('v1'),true);
  assert.equal(storage.getItem('cue.direction.v1'),'{');
  assert.throws(()=>book.check('v1',emptyEdit(),emptyEdit()),/saved locks/);
  book.reset('v1');
  assert.equal(new DirectionBook(storage).unreadable('v1'),false);
});

test('a pinned revision and a committed opening leave the pending sound question alone', () => {
  const storage = store();
  const book = new DirectionBook(storage);
  book.start(video,{mode:'direct'});
  const pitch = {...reply,directionNotes:{question:'Keep the train sound?',assumptions:['No dialogue']}};
  book.record(request,pitch);
  const edit = {...reply,directionNotes:{assumptions:[]}};
  const follow:DesktopRequest = {...request,sharing:{...request.sharing,history:true},
    history:[{role:'assistant',text:pitch.directionNotes.question}]};
  book.record({...follow,turn:'pin',message:'More time',direction:{mode:'direct',locks:[],only:'clip2'}},edit);
  book.record({...request,turn:'other',message:'Change the title'},edit);
  book.keepOpening(video.id,'pin','B','first');
  const next = new DirectionBook(storage);
  assert.equal(awaiting(next.read(video.id))?.question,'Keep the train sound?');
  assert.equal(next.read(video.id).decisions.at(-1)?.answer,'Opening B');
  assert.deepEqual(next.read(video.id).locks,['first']);
  next.record({...follow,turn:'two',message:'Yes, keep it.'},edit);
  assert.equal(awaiting(next.read(video.id)),undefined);
  assert.equal(next.read(video.id).decisions[0].answer,'Yes, keep it.');
});

test('only a verified follow-up or a quoted answer resolves the question',()=>{
  const book = new DirectionBook(store());
  const pitch = {...reply,directionNotes:{question:'Hold the last note?',assumptions:[]}};
  const edit = {...reply,directionNotes:{assumptions:[]}};
  book.record(request,pitch);
  const follow:DesktopRequest = {...request,turn:'two',message:'Change the title',sharing:{...request.sharing,history:true},
    history:[{role:'assistant',text:pitch.directionNotes.question}]};
  book.record(follow,edit,{omitted:[{kind:'History',reason:'Footage changed.'}]});
  book.record({...follow,history:[...follow.history,{role:'assistant',text:'Title changed.'}]},edit);
  const prefix = answerPrompt(pitch.directionNotes.question);
  book.record({...request,turn:'three',message:prefix},edit);
  assert.equal(awaiting(book.read(video.id))?.turn,'one');
  book.record({...request,turn:'four',message:prefix+'Yes, let it fade.'},edit);
  book.discardQuestion(video.id,'one');
  assert.equal(book.read(video.id).decisions[0].answer,'Yes, let it fade.');
});

test('a multiline answer can mention an earlier concern without starting another prompt',()=>{
  const book = new DirectionBook(store());
  const question = 'Hold the "last" note?';
  book.record(request,{...reply,directionNotes:{question,assumptions:[]}});
  const answer = 'Yes.\nMy answer to your earlier concern is no.\nMy answer to "why" is simple.';
  book.record({...request,turn:'two',message:answerPrompt(question)+answer},{...reply,directionNotes:{assumptions:[]}});
  assert.equal(book.read(video.id).decisions[0].answer,answer);
});

test('a repeated open question becomes active under the latest turn',()=>{
  const book = new DirectionBook(store());
  for (const [turn,question] of [['one','Opening?'],['two','Music?'],['three','Opening?']]) {
    book.record({...request,turn},{...reply,directionNotes:{question,assumptions:[]}});
  }
  assert.deepEqual(book.read(video.id).decisions,[{turn:'two',question:'Music?'},{turn:'three',question:'Opening?'}]);
  book.record({...request,turn:'four',message:'Use the train.',sharing:{...request.sharing,history:true},
    history:[{role:'assistant',text:'Opening?'}]},{...reply,directionNotes:{assumptions:[]}});
  assert.equal(book.read(video.id).decisions[1].answer,'Use the train.');
  assert.equal(awaiting(book.read(video.id))?.turn,'two');
});

test('discarding a proposal retires just its open question, including after relaunch',()=>{
  const storage = store();
  const book = new DirectionBook(storage);
  book.record(request,{...reply,directionNotes:{question:'Opening?',assumptions:[]}});
  book.record({...request,turn:'two'},{...reply,directionNotes:{question:'Music?',assumptions:[]}});
  book.toggleLock(video.id,'title');
  book.discardQuestion(video.id,'two');
  const saved = new DirectionBook(storage).read(video.id);
  assert.deepEqual(saved.decisions,[{turn:'one',question:'Opening?'}]);
  assert.deepEqual(saved.locks,['title']);
});

test('delegation includes only the displayed question and keeps the explanation local', () => {
  const book = new DirectionBook(store());
  book.start(video,{mode:'direct'});
  const question = 'Reveal the "ending"\nnow?';
  const pitch = {...reply,directionNotes:{question,assumptions:[]}};
  book.record(request,pitch);
  for (const action of ['choice','rest'] as const) {
    const message = delegateMessage(action,question);
    assert.equal(delegation(message),action);
    assert.equal(delegation(message+'\nOnly after my approval'),undefined);
    assert.doesNotMatch(message,/Open on the train/);
  }
  book.record({...request,turn:'next',message:delegateMessage('choice',question)},pitch);
  assert.equal(book.read(video.id).decisions[0].explanation,pitch.text);
  assert.equal(awaiting(book.read(video.id)),undefined);
});

test('Answer stores only the reply after the quoted question, not an earlier draft instruction', () => {
  const storage = store();
  const book = new DirectionBook(storage);
  book.start(video,{mode:'direct'});
  const question = 'Hold the "last" shot?';
  book.record(request,{...reply,directionNotes:{question,assumptions:[]}});
  const prefix = 'Replace the working title.\n' + answerPrompt(question);
  const response = {...reply,directionNotes:{assumptions:[]}};
  book.record({...request,turn:'next',message:prefix},response);
  assert.equal(awaiting(book.read(video.id))?.turn,'one');
  book.record({...request,turn:'answer',message:prefix+'Yes.\nFor two seconds.'},response);
  assert.equal(new DirectionBook(storage).read(video.id).decisions[0].answer,'Yes.\nFor two seconds.');
});

for (const action of ['answer','choice','rest'] as const) {
  test('a delayed '+action+' resolves only the quoted question, even after another decision opens', () => {
    const storage = store();
    const book = new DirectionBook(storage);
    book.start(video,{mode:'direct'});
    const question = 'Use "night"\nor daylight?';
    book.record(request,{...reply,directionNotes:{question,assumptions:[]}});
    const message = action==='answer' ? answerPrompt(question)+'Daylight.' : delegateMessage(action,question);
    book.record({...request,turn:'second'},{...reply,directionNotes:{question:'Keep the music?',assumptions:[]}});
    const delayed = {...request,turn:'later',message,sharing:{...request.sharing,history:true},
      history:[{role:'assistant' as const,text:'Keep the music?'}]};
    book.record(delayed,{...reply,directionNotes:{assumptions:[]}});
    const saved = new DirectionBook(storage).read(video.id);
    assert.equal(awaiting(saved)?.turn,'second');
    assert.equal(saved.decisions[0].answer,action==='answer'?'Daylight.':action==='choice'?'You decide':'Handle the rest');
    assert.equal(saved.decisions[1].answer,undefined);
    assert.equal(saved.mode,action==='rest'?'quick':'direct');
    book.record({...delayed,turn:'again'},{...reply,directionNotes:{assumptions:[]}});
    assert.equal(awaiting(book.read(video.id))?.turn,'second');
  });
}

test('Quick draft cannot accidentally delegate a hidden question from Direct with me', () => {
  const book = new DirectionBook(store());
  book.record(request,{...reply,directionNotes:{question:'Hold this shot?',assumptions:[]}});
  book.record({...request,turn:'quick',message:'You decide',direction:{mode:'quick',locks:[]}},
    {...reply,directionNotes:{assumptions:[]}});
  assert.equal(awaiting(book.read(video.id))?.turn,'one');
});
