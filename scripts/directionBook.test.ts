import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit} from '../shared/types.ts';
import {activeDirection, awaiting, DirectionBook} from '../src/desktop/directionBook.ts';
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
  book.start(video,{mode:'direct',choice,pin:true,sceneLabels:true});
  book.toggleLock(video.id,'opening');
  const pending = book.next(video.id);
  assert.equal(pending?.sceneLabels,true);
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
