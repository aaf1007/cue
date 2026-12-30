import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {SceneError} from '../shared/scene.ts';
import {renderEngineFilm} from '../server/engineFilm.ts';
import {readEngine} from '../server/graphicsPlugin.ts';
import {localFilm} from '../server/motionFilm.ts';
import {validate} from '../server/validate.ts';

const source = `({shot,count,seed,accent}) => ({name:'Mosaic '+shot+' of '+count,background:accent,
  layers:[{id:'square',type:'rect',width:100,height:100,x:seed,y:shot*40,rotate:'360*t'}]})`;
const engine = readEngine({id:'mosaic',version:'1.0.0',api:1,operation:'render-shot',permissions:['brand'],source});
const film = {edit:emptyEdit(),brief:{...defaultMotion('Make three scenes'),seconds:3},storyboard:toStoryboard({
  fps:30, audio:'present', onsets:[12,40], shots:[0,30,60].map(fromFrame=>({
    fromFrame,frames:30,brightness:.2,chroma:0,warmth:0,motion:0,
  })),
})};
const options = {engine, skill:{id:'poster',version:'a'.repeat(40)}, seed:4, signal:new AbortController().signal,
  confirm:async()=>{}};
const revise = (edit:EditDoc) => ({edit,brief:{...film.brief,mode:'revise' as const,
  target:{scene:'shot-2'},message:'Regenerate shot two',accent:'#123456'}});

test('the exact engine can regenerate one shot after reopen without moving neighboring shots or audio',async()=>{
  const proposal = await renderEngineFilm(film,options);
  const before = JSON.parse(JSON.stringify(proposal.after)) as EditDoc;
  validate(before);
  assert.equal(before.scenes?.length,3);
  assert.equal(before.sounds?.length,2);
  assert.ok(before.scenes?.every(scene=>!scene.source?.includes('=>')));
  before.scenes![0].locked=true;
  const {after} = await renderEngineFilm(revise(before),{...options,seed:13});
  validate(after);
  assert.deepEqual(after.sounds,before.sounds);
  assert.deepEqual(after.scenes!.filter((_,i)=>i!==1),before.scenes!.filter((_,i)=>i!==1));
  const shot=after.scenes![1];
  assert.deepEqual([shot.id,shot.name,shot.from,shot.frames,shot.background,shot.layers[0].x],
    ['shot-2','Mosaic 2 of 3',30,30,'#123456',13]);
  assert.equal(before.scenes![1].seed,4);
  const request=revise(after);
  const local=localFilm({...request,brief:{...request.brief,message:'Make only the background blue'}});
  assert.deepEqual(local.after.scenes![1].layers,shot.layers);
  assert.equal(local.after.scenes![1].background,'#2563eb');
  validate(local.after);
});

test('a different package, a changed script, a locked layer and a layer-specific request cannot redraw a shot',async()=>{
  const {after} = await renderEngineFilm(film,options);
  const request=revise(after);
  await assert.rejects(renderEngineFilm(request,{...options,skill:{...options.skill,version:'b'.repeat(40)}}),/original/);
  await assert.rejects(renderEngineFilm(request,{...options,engine:{...engine,source:source+' '}}),/original/);
  await assert.rejects(renderEngineFilm({...request,brief:{...request.brief,target:{scene:'shot-2',layer:'square'}}},options),/whole/);
  after.scenes![1].layers[0].locked=true;
  await assert.rejects(renderEngineFilm(request,options),/locked/);
});

test('revocation between shots, cancellation and bad output abandon the whole proposal',async()=>{
  const before=structuredClone(film);
  let calls=0;
  await assert.rejects(renderEngineFilm(film,{...options,confirm:async()=>{
    if (++calls===2) throw new Error('disabled');
  }}),/disabled/);
  assert.equal(calls,2);
  await assert.rejects(renderEngineFilm(film,{...options,signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(renderEngineFilm(film,{...options,engine:{...engine,source:'() => ({layers:[]})'}}),SceneError);
  assert.deepEqual(film,before);
});

test('one last permission check rejects even a finished render and the caller can retry',async()=>{
  const input={edit:film.edit,brief:film.brief};
  let count=0;
  await assert.rejects(renderEngineFilm(input,{...options,confirm:async()=>{
    if (++count===2) throw new Error('removed');
  }}),/removed/);
  const {after}=await renderEngineFilm(input,options);
  assert.equal(after.scenes?.length,1);
  assert.equal(input.edit.scenes?.length ?? 0,0);
  assert.throws(()=>validate({...after,scenes:[{...after.scenes![0],source:'invalid'}]}));
});

test('invalid saved recipe indices and out-of-range seeds fail before running an engine',async()=>{
  const {after}=await renderEngineFilm(film,options);
  const saved=after.scenes![1];
  const program=JSON.parse(saved.source!);
  program.engine.index=-1;
  saved.source=JSON.stringify(program);
  await assert.rejects(renderEngineFilm(revise(after),options),/original/);
  for (const seed of [-1,1.5,2**32]) await assert.rejects(renderEngineFilm(film,{...options,seed}),/seed/);
});
