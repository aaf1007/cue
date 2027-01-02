import test from 'node:test';
import assert from 'node:assert/strict';
import {updateClip} from '../shared/captionTiming.ts';
import type {EditDoc} from '../shared/types.ts';
import {checkDirection, delegation, DirectionConflict, validDirection} from '../shared/direction.ts';

const shot = (id: string) => ({id, src:'raw/'+id+'.mov', in:0, out:3});
const coffee = shot('coffee'), train = shot('train'), roof = shot('roof');
const before: EditDoc = {version:2,width:1080,height:1920,fps:30,clips:[coffee,train,roof],texts:[]};
const lock = {locks:['train']};
const overlay = {kind:'title' as const,text:'Here',id:'title',start:2.5,dur:1};
const sound = {id:'tick',src:'tick',clip:'coffee',start:2.99};

for (const [description, update] of Object.entries<Partial<EditDoc>>({
  'removed shot':{clips:[coffee,roof]},
  'shifted start':{clips:[{...coffee,out:2},train,roof]},
  'camera audio':{clips:[coffee,{...train,muted:true},roof]},
  'floating title starting before the shot':{texts:[overlay]},
  'sound from a previous clip':{sounds:[sound]},
  'zoom':{clips:[coffee,{...train,zoom:{x:.5,y:.5,scale:2}},roof]},
  'global style':{style:'bold'},
})) test('a shot lock blocks '+description, () => {
  assert.throws(() => checkDirection(before,{...before,...update},lock),DirectionConflict);
});

test('a lock checks both sides of the candidate and the visible incoming transition', () => {
  const current = {...before,texts:[overlay]};
  assert.throws(() => checkDirection(current,before,lock),DirectionConflict);
  const dissolve = {...train,transition:{type:'dissolve' as const}};
  const change = {...coffee,src:'raw/new.mov'};
  assert.throws(() => checkDirection({...before,clips:[coffee,dissolve,roof]},
    {...before,clips:[change,dissolve,roof]},lock),DirectionConflict);
  checkDirection(before,{...before,clips:[change,train,roof],texts:[{...overlay,start:6}]},lock);
});

test('a scoped edit allows a local trim or title, preserves siblings, and respects later locks', () => {
  const scope = {only:train.id,locks:[]};
  const pace = {...before,clips:[coffee,{...train,out:2},roof]};
  checkDirection(before,pace,scope);
  checkDirection(before,{...before,texts:[{...overlay,clip:train.id,start:.5}]},scope);
  assert.throws(() => checkDirection(before,pace,{...scope,locks:['roof']}),DirectionConflict);
  for (const after of [{...before,clips:[coffee,train,{...roof,out:2}]},{...before,texts:[overlay]},
    {...before,texts:[{...overlay,clip:train.id}]},{...before,sounds:[sound]}]) {
    assert.throws(() => checkDirection(before,after,scope),DirectionConflict);
  }
});

const fade = {...roof,transition:{type:'dissolve' as const}};
const dissolve = {...before,clips:[coffee,train,fade]};
const onlyTrain = {only:train.id,locks:[]};

test('a scoped change cannot alter the last picture held under the next transition', () => {
  for (const change of [
    {src:'raw/new.mov'}, {out:2}, {zoom:{x:.5,y:.5,scale:2}},
    {visuals:[{kind:'punch' as const,from:89,frames:1}]},
    {blur:[{x:0,y:0,w:1,h:1,from:2.9}]},
  ]) {
    const clips = [coffee,{...train,...change},fade];
    assert.throws(()=>checkDirection(dissolve,{...dissolve,clips},onlyTrain),DirectionConflict);
    checkDirection(before,{...before,clips:[coffee,clips[1],roof]},onlyTrain);
  }
});

test('a transition holds the last picture, never earlier inserts or camera audio', () => {
  const quiet = {...train,muted:true,visuals:[{kind:'punch' as const,from:0,frames:89}]};
  const after = {...dissolve,clips:[coffee,quiet,fade]};
  checkDirection(dissolve,after,{...onlyTrain,locks:[roof.id]});
  checkDirection(dissolve,{...dissolve,clips:[coffee,{...train,in:1},fade]},onlyTrain);
});

test('a start trim preserves static effects under a dissolve but cannot retime animated ones',()=>{
  const trim = (edit:EditDoc)=>checkDirection(edit,updateClip(edit,train.id,c=>({...c,in:1})),onlyTrain);
  trim({...dissolve,clips:[coffee,{...train,effects:{look:{type:'warm'},over:[{type:'vignette'}]}},fade]});
  assert.throws(()=>trim({...dissolve,clips:[coffee,{...train,effects:{over:[{type:'grain'}]}},fade]}),DirectionConflict);
  assert.throws(()=>trim({...dissolve,clips:[coffee,{...train,effects:{move:{type:'shake'}}},fade]}),DirectionConflict);
});

test('a start trim can move an insert while keeping its last frame under a dissolve',()=>{
  for (const item of [{kind:'punch' as const},{kind:'broll' as const,src:'raw/view.mov',in:1}]) {
    const visual = {...item,from:60,frames:30};
    const edit = {...dissolve,clips:[coffee,{...train,visuals:[visual]},fade]};
    const trimmed = updateClip(edit,train.id,c=>({...c,in:1}));
    checkDirection(edit,trimmed,onlyTrain);
    const shifted = updateClip(trimmed,train.id,c=>({...c,visuals:[{...visual,from:31}]}));
    assert.throws(()=>checkDirection(edit,shifted,onlyTrain),DirectionConflict);
  }
});

test('changing a shot cannot restart a continuous caption on another shot', () => {
  const caption = {kind:'caption' as const,text:'We made it',clip:train.id,id:'c1'};
  const next = {...caption,clip:roof.id,id:'c2'};
  const continuous = {...before,texts:[caption,next]};
  const separate = {...before,texts:[{...caption,text:'Almost there'},next]};
  assert.throws(()=>checkDirection(continuous,separate,onlyTrain),DirectionConflict);
  assert.throws(()=>checkDirection(separate,continuous,onlyTrain),DirectionConflict);
  checkDirection(separate,{...separate,texts:[{...caption,text:'Arriving'},next]},onlyTrain);
});

test('text behind a subject on the final frame also travels through the dissolve', () => {
  const title = {...overlay,clip:train.id,start:2,dur:1,behind:true};
  const changed = {...dissolve,texts:[title]};
  assert.throws(()=>checkDirection(dissolve,changed,onlyTrain),DirectionConflict);
  assert.throws(()=>checkDirection(dissolve,changed,{locks:[roof.id]}),DirectionConflict);
  checkDirection(dissolve,{...dissolve,texts:[{...title,behind:false}]},onlyTrain);
});

test('direction carries IDs only and delegation distinguishes one choice from the rest', () => {
  const valid = {...lock,mode:'direct'};
  assert.ok(validDirection(valid));
  for (const invalid of [{...valid,locks:['x','x']},{...valid,only:1},{...valid,allowFrames:true},{...valid,mode:'other'}]) {
    assert.equal(validDirection(invalid),false);
  }
  assert.equal(delegation('You decide.'),'choice');
  assert.equal(delegation('You handle the rest!'),'rest');
  assert.equal(delegation('Can you handle the rest later?'),undefined);
});
