import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {SceneError, validateScene, type MotionScene} from '../shared/scene.ts';
import {compileFilm, motionPrompt} from '../server/motionDirector.ts';
import {localFilm} from '../server/motionFilm.ts';
import {validate} from '../server/validate.ts';

const pin = {skill:'type-kit',pin:'a'.repeat(40),id:'letterpress',version:'1.0.0',digest:'5'.repeat(64)};
const rendering = {index:2,count:6,by:pin,preference:pin,mode:'auto' as const};
const scene:MotionScene = {version:1,id:'title',name:'Poster',frames:60,from:0,rendering,
  layers:[{id:'square',type:'rect',width:10,height:20}]};
const edit={...emptyEdit(),scenes:[scene]};
const brief={...defaultMotion('Redesign this shot'),mode:'revise' as const,target:{scene:scene.id}};
const signal=new AbortController().signal;

test('pin and actual renderer survive reopening and color or timing changes without entering the model prompt',async()=>{
  const reopened=JSON.parse(JSON.stringify(edit));
  validate(reopened);
  const changed=localFilm({edit:reopened,brief:{...brief,message:'Make the background blue'}});
  const timed={...changed.after.scenes![0],frames:90};
  const update=await compileFilm({edit:{...edit,scenes:[timed]},brief},{patches:[{id:'square',set:{x:18}}]},signal);
  const after=update.after.scenes![0];
  assert.deepEqual(after.rendering,rendering);
  assert.equal(after.frames,90);
  assert.equal(after.background,'#2563eb');
  assert.equal(after.layers[0].x,18);
  assert.doesNotMatch(motionPrompt({edit:update.after,brief}),/type-kit|letterpress|aaaaaaa|5555555/);
});

test('a full Cue redraw cannot bypass a pinned renderer, but a native patch remains possible',async()=>{
  const answer={layers:[{type:'circle',id:'dot',r:10}]};
  await assert.rejects(compileFilm({edit,brief},answer,signal),/renderer/);
  const {preference:_,...auto}=rendering;
  const automatic={...scene,rendering:auto};
  const redraw=await compileFilm({edit:{...edit,scenes:[automatic]},brief},answer,signal);
  assert.equal(redraw.after.scenes![0].rendering?.by,'cue');
  assert.equal(redraw.after.scenes![0].rendering?.index,2);
  assert.deepEqual(scene.rendering,rendering);
});

test('project data cannot inject code, paths, capabilities or an invalid renderer position',()=>{
  for (const fields of [{index:-1},{count:2},{count:129},{index:1.2},{mode:'override'},{by:'unknown'},
    {preference:null},{automatic:'script'},{preference:{...pin,source:'x'}},{by:{...pin,digest:'x'}},{by:{...pin,skill:'../kit'}},
    {by:{...pin,permissions:['shell']}},{token:'opaque'},{candidate:'cue'},{candidate:{...pin,program:'x'}},
    {seed:-1},{seed:2**32},{sketch:'../kit'},{overlay:1},{kit:{logo:'/private'}},{kit:{pictures:['../../../other']}},
    {kit:{instructions:'secret'}},{kit:{brand:'x'.repeat(65)}},{kit:{copy:'x'.repeat(121)}},{kit:{accent:'#x'}}]) {
    assert.throws(()=>validateScene({...scene,rendering:{...rendering,...fields}}),SceneError);
  }
  const {rendering:_,...old}=scene;
  assert.deepEqual(validateScene(old),old);
  for (const preference of ['cue',pin]) {
    assert.doesNotThrow(()=>validateScene({...scene,rendering:{...rendering,by:'cue',preference}}));
  }
});
