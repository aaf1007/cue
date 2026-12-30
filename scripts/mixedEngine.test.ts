import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {SceneError} from '../shared/scene.ts';
import {reviewEngineFilm, renderEngineFilm} from '../server/engineFilm.ts';
import {readEngine} from '../server/graphicsPlugin.ts';
import {changeRenderer} from '../server/shotRenderer.ts';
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

const target=(edit:typeof film.edit)=>({edit,brief:{...film.brief,mode:'revise' as const,
  message:'Regenerate this shot',target:{scene:'shot-3'}}});

test('an explicit override redraws one native shot, survives a temporary substitution, and can be cleared',async()=>{
  const mixed=(await renderEngineFilm(film,by('auto'))).after;
  const override={...options,override:true};
  const review=reviewEngineFilm(target(mixed),override);
  assert.deepEqual(review.inputs.map(({shot,count})=>[shot,count]),[[3,3]]);
  const rendered=(await renderEngineFilm(target(mixed),override)).after;
  const scene=rendered.scenes![2];
  assert.equal(scene.name,'Flight 3');
  assert.deepEqual(scene.rendering?.preference,scene.rendering?.by);
  assert.equal(scene.rendering?.launch,true);
  assert.equal(scene.rendering?.mode,'auto');
  const fallback=changeRenderer(target(rendered),'cue-once').after;
  assert.equal(fallback.scenes![2].name,'End title');
  assert.equal(fallback.scenes![2].rendering?.by,'cue');
  assert.deepEqual(fallback.scenes![2].rendering?.preference,scene.rendering!.preference);
  const restored=(await renderEngineFilm(target(JSON.parse(JSON.stringify(fallback))),options)).after;
  assert.deepEqual(restored,rendered);
  assert.equal(JSON.stringify(restored.scenes![2].rendering),JSON.stringify(scene.rendering));
  const reset=changeRenderer(target(restored),'auto').after;
  assert.equal(reset.scenes![2].rendering?.preference,undefined);
  assert.deepEqual(reset.scenes![2].layers,scene.layers);
  const cue=changeRenderer(target(reset),'cue').after;
  assert.equal(cue.scenes![2].rendering?.preference,'cue');
  await assert.rejects(renderEngineFilm(target(cue),options),/Cue/);
  for (const current of [rendered,fallback,restored,reset,cue]) {
    assert.deepEqual(current.scenes!.slice(0,2),mixed.scenes!.slice(0,2));
    assert.deepEqual(current.sounds,mixed.sounds);
    assert.equal(current.scenes![2].frames,30);
    assert.equal(current.scenes![2].from,60);
  }
});

test('pinning the current rendering makes no artwork change and one-time fallback needs a skill pin',async()=>{
  const {after}=await renderEngineFilm(film,by('prefer'));
  assert.throws(()=>changeRenderer(target(after),'cue-once'),/saved/);
  const pinned=changeRenderer(target(after),'pin').after;
  assert.deepEqual(pinned.scenes![2].layers,after.scenes![2].layers);
  assert.deepEqual(pinned.scenes![2].rendering?.preference,after.scenes![2].rendering?.by);
  const mismatch={...options,skill:{...options.skill,version:'b'.repeat(64)}};
  await assert.rejects(renderEngineFilm(target(pinned),mismatch),/original/);
  pinned.scenes![2].layers[0].locked=true;
  assert.throws(()=>changeRenderer(target(pinned),'auto'),/lock/);
  await assert.rejects(renderEngineFilm(target(pinned),{...options,override:true}),/lock/);
});

test('legacy shots retain their film positions after being appended or reordered',async()=>{
  const {after}=await renderEngineFilm(film,by('prefer'));
  const scene=after.scenes![2];
  delete scene.rendering;
  after.scenes!.unshift(after.scenes!.pop()!);
  after.scenes!.push({...scene,id:'duplicate',from:90});
  const review=reviewEngineFilm(target(after),options);
  assert.deepEqual(review.inputs.map(s=>[s.shot,s.count]),[[3,3]]);
  const pinned=changeRenderer(target(after),'pin').after;
  assert.equal(typeof pinned.scenes![0].rendering?.preference,'object');
  assert.equal(pinned.scenes![0].rendering!.seed,options.seed);
  assert.deepEqual(pinned.scenes![0].rendering!.kit,{brand:film.brief.brand,copy:film.brief.copy,accent:film.brief.accent});
});

test('Cue shots remember the matching skill and reviewed kit without pinning or saving the whole brief',async()=>{
  const input={...film,brief:{...film.brief,brand:'Acorn',copy:'Grow together',brandNotes:'never store these notes'}};
  const result=await renderEngineFilm(input,by('auto'));
  const saved=JSON.parse(JSON.stringify(result.after)) as typeof result.after;
  const opening=saved.scenes![0];
  const end=saved.scenes!.at(-1)!;
  assert.equal(end.rendering!.by,'cue');
  assert.equal(end.rendering!.preference,undefined);
  assert.deepEqual(end.rendering!.candidate,opening.rendering!.by);
  assert.equal(end.rendering!.seed,16);
  assert.deepEqual(end.rendering!.kit,{brand:'Acorn',copy:'Grow together',accent:input.brief.accent});
  assert.doesNotMatch(JSON.stringify(saved),/never store|launch video|=>/);
  const withoutAccess={...by('auto'),engine:readEngine({...kit,permissions:[],source:'()=>({unsupported:true})'})};
  const untouched=await renderEngineFilm(input,withoutAccess);
  assert.deepEqual(untouched.after.scenes![0].rendering!.kit,{});
});

test('a stale engine name or version cannot be used under the saved label even with the old digest',async()=>{
  const {after}=await renderEngineFilm(film,by('prefer'));
  const pinned=changeRenderer(target(after),'pin').after;
  const temporary=changeRenderer(target(pinned),'cue-once').after;
  for (const before of [pinned,temporary]) {
    const copy=structuredClone(before);
    const saved=copy.scenes![2].rendering!;
    const choice=saved.preference;
    assert.ok(typeof choice==='object');
    saved.preference={...choice,version:'2.0.0'};
    assert.throws(()=>reviewEngineFilm(target(copy),options),/original/);
  }
  const scene=pinned.scenes![2];
  const program=JSON.parse(scene.source!);
  program.engine.id='different';
  scene.source=JSON.stringify(program);
  assert.throws(()=>reviewEngineFilm(target(pinned),options),/original/);
});

test('Cue fills a declined custom drawing with a labeled, editable sketch only for a mixed draft',async()=>{
  const custom={edit:emptyEdit(),brief:defaultMotion('Animate a paper glider for Acorn')};
  const declines=readEngine({...kit,source:'()=>({unsupported:true})'});
  for (const mode of ['auto','prefer'] as const) {
    const result=await renderEngineFilm(custom,{...by(mode),engine:declines});
    const [shot]=result.after.scenes!;
    assert.equal(shot.rendering!.by,'cue');
    assert.equal(shot.name,'Moving mark');
    assert.equal(shot.layers[0].id,'mark');
    assert.match(result.warnings.join(' '),/Shot 1.*moving mark/i);
    const selected={...target(result.after),brief:{...target(result.after).brief,target:{scene:shot.id}}};
    await assert.rejects(renderEngineFilm(selected,{...options,engine:declines,override:true}),/does not support/);
  }
  await assert.rejects(renderEngineFilm(custom,{...options,engine:declines}),/does not support/);
});

for (const message of ['Draw a route across the map','Animate a waveform']) {
  test('switching to Cue returns to the matching local drawing for '+message,async()=>{
    const custom={edit:emptyEdit(),brief:defaultMotion(message)};
    const {after}=await renderEngineFilm(custom,by('prefer'));
    const [original]=localFilm(custom).after.scenes!;
    const selected={...target(after),brief:{...target(after).brief,target:{scene:original.id}}};
    const cue=changeRenderer(selected,'cue').after.scenes![0];
    assert.equal(cue.name,original.name);
    assert.deepEqual(cue.layers,original.layers);
    assert.equal(cue.rendering!.preference,'cue');
  });
}

test('switching a launch back to Cue uses the correct screen for its slot',async()=>{
  const screens=['pictures/screen-11111111.png','pictures/detail-22222222.png'];
  const input={edit:emptyEdit(),brief:{...film.brief,seconds:2,pictures:screens}};
  const native=localFilm(input).after.scenes!;
  const compatible=readEngine({...kit,permissions:['brand','pictures'],source:`({shot,brand})=>(${artwork})`});
  const {after}=await renderEngineFilm(input,{...options,engine:compatible});
  const last=native.find(scene=>JSON.stringify(scene.layers).includes(screens[1]))!;
  assert.ok(last);
  for (const expected of [native[0],last]) {
    const selected={edit:after,brief:{...input.brief,mode:'revise' as const,message:'Regenerate this shot',target:{scene:expected.id}}};
    const cue=changeRenderer(selected,'cue').after.scenes!.find(scene=>scene.id===expected.id)!;
    assert.deepEqual(cue.layers,expected.layers);
  }
});

test('a transparent overlay on a graphics-only timeline keeps that constraint on later renderer switches',async()=>{
  const base=localFilm({edit:emptyEdit(),brief:defaultMotion('Animate a logo')}).after;
  const overlay={edit:base,brief:{...defaultMotion('Animate a waveform'),mode:'overlay' as const}};
  const {after}=await renderEngineFilm(overlay,by('auto'));
  const scene=after.scenes!.at(-1)!;
  assert.equal(scene.rendering?.overlay,true);
  assert.equal(scene.background,undefined);
  assert.equal(scene.clip,undefined);
  const selected={edit:after,brief:{...overlay.brief,mode:'revise' as const,message:'Regenerate this shot',target:{scene:scene.id}}};
  const solid=readEngine({...kit,source:"()=>({background:'#112233',layers:[{type:'circle',id:'a',r:12}]})"});
  await assert.rejects(renderEngineFilm(selected,{...options,engine:solid,override:true}),/transparent/);
  const transparent=readEngine({...kit,source:'()=>({layers:[{type:"circle",id:"a",r:12}]})'});
  const override=await renderEngineFilm(selected,{...options,engine:transparent,override:true});
  const cue=changeRenderer({...selected,edit:override.after},'cue').after;
  assert.equal(cue.scenes!.at(-1)!.background,undefined);
  assert.deepEqual(cue.scenes![0],base.scenes![0]);
});

test('Auto after an override keeps today’s picture and returns to the project choice on the next redraw',async()=>{
  const auto=(await renderEngineFilm(film,by('auto'))).after;
  const forced=(await renderEngineFilm(target(auto),{...options,override:true})).after;
  const reset=changeRenderer(target(forced),'auto').after;
  const closing=reset.scenes![2];
  assert.equal(closing.name,'Flight 3');
  assert.equal(closing.rendering!.preference,undefined);
  assert.equal(typeof closing.rendering!.by,'object');
  assert.equal(closing.rendering!.automatic,'cue');
  assert.throws(()=>reviewEngineFilm(target(reset),options),/Cue/);
  const next=changeRenderer(target(reset),'redraw').after;
  assert.deepEqual(next.scenes![2].layers,auto.scenes![2].layers);

  const preferred=(await renderEngineFilm(film,by('prefer'))).after;
  const cue=changeRenderer(target(preferred),'cue').after;
  const reopened=JSON.parse(JSON.stringify(changeRenderer(target(cue),'auto').after));
  assert.equal(reopened.scenes[2].rendering.by,'cue');
  assert.deepEqual(reopened.scenes[2].rendering.automatic,preferred.scenes![2].rendering!.by);
  const restored=await renderEngineFilm(target(reopened),options);
  assert.deepEqual(restored.after.scenes![2].layers,preferred.scenes![2].layers);
  assert.equal(restored.after.scenes![2].rendering!.preference,undefined);
});

test('Auto can return to the originally matched skill after trying a different installed engine',async()=>{
  const {after}=await renderEngineFilm(film,by('prefer'));
  const different={...options,engine:readEngine({...kit,id:'second',source:'()=>({layers:[{type:"circle",id:"a",r:12}]})'}),
    skill:{id:'second',version:'2'.repeat(64)}};
  const alternate=await renderEngineFilm(target(after),{...different,override:true});
  const reset=changeRenderer(target(alternate.after),'auto').after;
  assert.throws(()=>reviewEngineFilm(target(reset),different),/original/);
  const result=await renderEngineFilm(target(reset),options);
  assert.deepEqual(result.after.scenes![2].rendering!.by,after.scenes![2].rendering!.by);
  assert.deepEqual(result.after.scenes![2].layers,after.scenes![2].layers);
});
