import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {SceneError} from '../shared/scene.ts';
import {reviewEngineFilm, renderEngineFilm} from '../server/engineFilm.ts';
import {readEngine} from '../server/graphicsPlugin.ts';
import {localFilm} from '../server/motionFilm.ts';

const film={edit:emptyEdit(),brief:{...defaultMotion('Make a launch video for Acorn'),seconds:3},
  storyboard:toStoryboard({fps:30,shots:[0,30,60].map(fromFrame=>({
    fromFrame,frames:30,motion:0,brightness:.6,chroma:.5,warmth:0,
  }))})};
const kit={api:1,operation:'render-shot',permissions:['brand'],id:'posters',version:'1.2.3'};
const artwork=`{name:'Flight '+shot,layers:[{id:'title',type:'text',size:30,text:brand}]}`;
const engine=readEngine({...kit,source:`({shot,brand})=>shot===2 ? {unsupported:true} : (${artwork})`});
const options={engine,skill:{id:'print',version:'1'.repeat(64)},seed:16,signal:new AbortController().signal,confirm:async()=>{}};
const by=(mode:'auto'|'prefer')=>({...options,mode});

test('Auto uses the skill on supported shots, fills a gap and retains the project closing card',async()=>{
  const review=reviewEngineFilm(film,by('auto'));
  assert.deepEqual(review.inputs.map(input=>input.shot),[1,2]);
  const native=localFilm(film);
  const mixed=await renderEngineFilm(film,by('auto'));
  const scenes=mixed.after.scenes!;
  assert.equal(scenes[0].name,'Flight 1');
  assert.deepEqual(scenes[1].layers,native.after.scenes![1].layers);
  assert.deepEqual(scenes[2].layers,native.after.scenes![2].layers);
  assert.equal(scenes[1].rendering?.by,'cue');
  assert.equal(scenes[2].rendering?.by,'cue');
  assert.deepEqual(mixed.origins?.map(o=>o.kind),['planned','local','title']);
  assert.deepEqual(scenes.map(s=>s.rendering?.index),[0,1,2]);
  assert.deepEqual(mixed.after.sounds,native.after.sounds);
  assert.deepEqual(scenes.map(s=>[s.id,s.frames,s.from]),native.after.scenes!.map(s=>[s.id,s.frames,s.from]));
  assert.match(mixed.changes.join(' '),/Shot 2.*unsupported/i);
});

test('Prefer uses a compatible skill title and keeps the same timing, while unsupported shots still use Cue',async()=>{
  const review=reviewEngineFilm(film,by('prefer'));
  assert.deepEqual(review.inputs.map(input=>input.shot),[1,2,3]);
  const {after}=await renderEngineFilm(film,by('prefer'));
  assert.equal(after.scenes![2].name,'Flight 3');
  assert.equal(after.scenes![1].rendering?.by,'cue');
  assert.equal(after.scenes![2].rendering?.mode,'prefer');
});

test('Auto honors measured project colors and the approved title copy survives a renderer change',async()=>{
  const input=structuredClone(film);
  input.storyboard.shots[0].palette=['#223344'];
  input.brief.parts.push('palette');
  input.brief.copy='Grow together';
  assert.deepEqual(reviewEngineFilm(input,by('auto')).inputs.map(s=>s.shot),[2]);
  const {after}=await renderEngineFilm(input,by('prefer'));
  assert.equal(after.scenes![2].rendering?.by,'cue');
  assert.ok(after.scenes![2].layers.some(layer=>layer.type==='text' && layer.text===input.brief.copy));
});

test('only an explicit unsupported result can opt out, never an invalid drawing or a crash',async()=>{
  for (const source of ['()=>({unsupported:true,layers:[]})','()=>({layers:[]})','()=>{throw Error("no")}']) {
    await assert.rejects(renderEngineFilm(film,{...by('prefer'),engine:readEngine({...kit,source})}),SceneError);
  }
  await assert.rejects(renderEngineFilm(film,options),SceneError);
});
