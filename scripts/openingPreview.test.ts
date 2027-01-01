import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkDirection} from '../shared/direction.ts';
import {emptyEdit, type Clip, type MediaInfo} from '../shared/types.ts';
import {openingInsert, openingPreview} from '../src/desktop/openingPreview.ts';
import {validate} from '../server/validate.ts';

const camera:MediaInfo={src:'raw/a.mp4',width:1280,height:720,duration:100,rotation:0,hdr:false,thumb:null,proxy:null};
const other={...camera,src:'raw/b.mp4'};
const first:Clip={id:'a',src:camera.src,in:3,out:4,volume:.7,fadeIn:.2};
const second:Clip={id:'b',src:other.src,in:6,out:9};
const edit={...emptyEdit(),fps:30,clips:[first,second]};
const snapshot={project:'p',edit,media:[camera,other],savedRules:[]};

test('a local opening changes only the first picture and never borrows past the approved frame',()=>{
  const {after}=openingPreview(snapshot,40);
  validate(after);
  const [{visuals,...initial},...rest]=after.clips;
  assert.deepEqual(visuals,[{kind:'broll',src:other.src,in:6,frames:10,from:0}]);
  assert.deepEqual({...after,clips:[initial,...rest]},edit);
  assert.equal(first.visuals,undefined);
  assert.throws(()=>checkDirection(edit,after,{locks:['a']}),/locked/);
  checkDirection(edit,after,{locks:['b'],only:'a'});
  assert.throws(()=>checkDirection(edit,after,{locks:[],only:'b'}),/beyond/);
});

test('an opening inside a single shot only punches in, with room for the reveal',()=>{
  const {after}=openingPreview({...snapshot,media:[camera,{...other,protected:true}]},28);
  validate(after);
  const [insert]=after.clips[0].visuals!;
  assert.equal(insert.kind,'punch');
  assert.ok(insert.frames<28);
  for (const end of [-1,0,4,NaN,30.5,34,121,399]) assert.equal(openingInsert(edit,end),undefined);
});

test('partial, concealed and unverified shots never fall back to footage elsewhere',()=>{
  for (const inputs of [{media:[]},{media:[camera,{...other,protected:true}]},{savedRules:undefined}])
    assert.throws(()=>openingPreview({...snapshot,...inputs},90));
  for (const properties of [{speed:.5},{speed:2},{zoom:{scale:2,x:0,y:0}},{visuals:[{kind:'punch' as const,from:0,frames:5}]},
    {blur:[{x:0,y:0,w:.3,h:.3}]},{src:'outside.mp4'},{in:8.9}]){
    const clips=[first,{...second,...properties},{...second,id:'c'}];
    assert.equal(openingInsert({...edit,clips},90),undefined);
  }
  assert.equal(openingInsert({...edit,clips:[{...first,zoom:{scale:2,x:0,y:0}},second]},90),undefined);
});
