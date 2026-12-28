import assert from 'node:assert/strict';
import {test} from 'node:test';
import {alternateOpening} from '../shared/opening.ts';
import {emptyEdit, timelineFrames, type Clip} from '../shared/types.ts';
import {validate} from '../server/validate.ts';

const clips:Clip[] = ['coffee','train','roof'].map((id,i)=>({id,src:'raw/'+id+'.mp4',in:i,out:i+3}));
const before = {...emptyEdit(),fps:30,clips};
test('a teaser preserves the first take, later cuts and all sound',()=>{
  const a = {...before,clips:[{...clips[0],volume:.5,speed:3,fadeIn:.3},...clips.slice(1)]};
  const b = alternateOpening(a,2)!;
  validate(b.edit);
  assert.equal(b.sourceShot,2);
  assert.equal(timelineFrames(b.edit),timelineFrames(a));
  const [{visuals,...first},...rest] = b.edit.clips;
  assert.deepEqual(visuals,[{kind:'broll',from:0,frames:30,src:clips[1].src,in:1}]);
  assert.deepEqual([first,...rest],a.clips);
  assert.equal(alternateOpening(a,100)?.sourceShot,3);
  assert.equal(a.clips[0].visuals,undefined);
});
test('a single take can start closer, without changing the next insert',()=>{
  const first = {...clips[0],visuals:[{kind:'punch' as const,from:10,frames:8}]};
  const b = alternateOpening({...before,clips:[first]})!;
  assert.deepEqual(b.edit.clips[0].visuals,[{kind:'punch',from:0,frames:10},...first.visuals]);
  validate(b.edit);
  assert.equal(alternateOpening(b.edit),undefined);
});
test('uncovering a masked, cropped or isolated recording is never an option',()=>{
  const protectedClip = {...clips[1],blur:[{x:0,y:0,w:.2,h:.2}]};
  const zoom = {...clips[2],zoom:{scale:2,x:.5,y:.5}};
  const b = alternateOpening({...before,clips:[clips[0],protectedClip,zoom,{...clips[1],id:'again'}]},2)!;
  assert.equal(b.sourceShot,undefined);
  assert.equal(b.edit.clips[0].visuals?.[0].kind,'punch');
  assert.equal(alternateOpening({...before,clips:[protectedClip]}),undefined);
  assert.equal(alternateOpening(emptyEdit()),undefined);
});
test('slow motion cannot extend the borrowed source range',()=>{
  const source = {...clips[2],speed:.25,out:2.5};
  assert.equal(alternateOpening({...before,clips:[clips[0],source]})!.frames,15);
});
