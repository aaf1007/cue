import test from 'node:test';
import assert from 'node:assert/strict';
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
