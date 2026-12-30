import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {filmShots} from '../server/motionFilm.ts';
import {readEngine, renderEngineShot} from '../server/graphicsPlugin.ts';
import {SceneError} from '../shared/scene.ts';

const manifest = {api:1, id:'my-mosaic', version:'1.2.3', operation:'render-shot', permissions:[]};
const film = {edit:emptyEdit(), brief:{...defaultMotion('Private instructions'), brand:'Private brand',
  logo:'pictures/private-1234abcd.png', pictures:['pictures/hidden-2345abcd.png'], copy:'Private copy'}};
const [shot] = filmShots(film);
const shape = {id:'box', type:'rect', width:80, height:100};
const run = (source:string, permissions:string[] = []) => renderEngineShot({
  engine:readEngine({...manifest, permissions, source}), film, shot, count:1, seed:21, signal:new AbortController().signal,
});

for (const patch of [{api:2}, {version:'main'}, {operation:'run'}, {permissions:['shell']}, {permissions:['brand','brand']},
  {id:'../../unsupported'}, {command:'helper'}, {source:' '}, {source:'é'.repeat(65537)}]) {
  test('rejects incompatible engine field '+Object.keys(patch)[0]+' before execution', () => {
    assert.throws(() => readEngine({...manifest,source:'input => input', ...patch}), SceneError);
  });
}

test('an engine receives timing, canvas and seed, with optional copy and opaque picture handles', async () => {
  const source = `input => ({layers:[{id:"info", type:"text", size:12, text:JSON.stringify(input)}]})`;
  for (const permissions of [[], ['brand'], ['pictures'], ['brand','pictures']]) {
    const scene = await run(source,permissions);
    const layer = scene.layers[0];
    assert.ok(layer.type==='text');
    assert.deepEqual(JSON.parse(layer.text), {
      width:shot.width,height:shot.height,frames:shot.frames,fps:film.edit.fps,shot:1,count:1,seed:21,
      ...(permissions.includes('brand') && {brand:film.brief.brand, copy:film.brief.copy, accent:film.brief.accent}),
      ...(permissions.includes('pictures') && {pictures:['logo','image1']}),
    });
    assert.doesNotMatch(scene.source!,/Private instructions|pictures\/private/);
  }
});

test('a procedural mosaic produces editable native layers and resolves approved handles inside groups', async () => {
  const scene = await run(`({seed}) => ({
    background:"#112233", layers:[{type:"group",id:"tiles",layers:[
      ...Array.from({length:6},(_,i)=>({type:"circle",id:"tile"+i,r:1+((i^seed)%8),x:i*40,y:"t*80"})),
      {type:"image",id:"stamp",src:"logo",width:16,height:20}
    ]}]
  })`, ['pictures']);
  const group = scene.layers[0];
  assert.ok(group.type==='group');
  assert.equal(group.layers.at(-1)?.type,'image');
  assert.equal(group.layers[0].samples?.y?.at(-1),80);
  assert.deepEqual(group.layers.at(-1),{type:'image',id:'stamp',src:film.brief.logo,width:16,height:20});
  assert.equal(scene.id,shot.id);
  assert.doesNotMatch(JSON.stringify(scene),/Array.from|=>/);
});

for (const [reason,output] of Object.entries({
  'non-scene output': null, 'timing change': {frames:1,layers:[shape]}, 'locks': {layers:[{...shape,locked:true}]},
  'foreign file': {layers:[{type:'image',id:'x',width:3,height:3,src:film.brief.logo}]},
  'missing permission': {layers:[{type:'image',id:'x',width:3,height:3,src:'logo'}]},
  'malformed geometry': {layers:[{...shape,width:-1}]}, 'duplicate identifiers': {layers:[shape,shape]},
  'invalid field': {layers:[{...shape,untrusted:'yes'}]}, 'excessive repetition': {layers:[{...shape,repeat:500}]},
})) test('rejects '+reason+' without changing the project',async()=>{
  const before=structuredClone(film);
  await assert.rejects(run('() => ('+JSON.stringify(output)+')'),SceneError);
  assert.deepEqual(film,before);
});
