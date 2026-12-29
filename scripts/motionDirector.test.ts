import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit, timelineFrames} from '../shared/types.ts';
import {compileFilm, motionPrompt} from '../server/motionDirector.ts';
import {localFilm} from '../server/motionFilm.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {validate} from '../server/validate.ts';

const edit = {...emptyEdit(),height:720,width:1280,texts:[],notes:'private-notes',clips:[]};
const brief = {...defaultMotion('Make a paper fold turn into a mountain.'),logo:'pictures/private-face-ffeeccaa.png'};
const input = {edit,brief};
const signal = new AbortController().signal;
const layers = [{id:'fold',type:'path',d:'M -200 130 L 0 -100 L 200 130 Z',x:'w/2',y:'h/2',fill:'#775533',
  scaleY:'0.2+0.8*t'}, {id:'circle',type:'circle',r:20,fill:'#ffcc11',x:'w/2',y:'h/2-200*t'}];

test('new model artwork compiles without footage and exposes editable source and parameters',async()=>{
  const response = {scenes:[{name:'Fold',layers,params:{size:20},background:'#eaeaea'}]};
  const {after} = await compileFilm(input,response,signal);
  validate(after);
  assert.equal(after.scenes?.[0].layers[0].type,'path');
  assert.ok(after.scenes?.[0].source?.includes('0.2+0.8*t'));
  assert.equal(after.scenes?.[0].params?.size,20);
  assert.equal(timelineFrames(after),210);
  assert.deepEqual(after.clips,[]);
});

test('questions can inspect a locked shot without instructions or permission to change it',async()=>{
  const {after} = await compileFilm(input,{scenes:[{name:'Fold',layers}]},signal);
  const scene = {...after.scenes![0],locked:true};
  const request = {edit:{...after,scenes:[scene]},brief:{...brief,mode:'revise' as const,
    target:{scene:scene.id},message:'Why use a circle?'}};
  const prompt = motionPrompt(request,{advice:true});
  assert.match(prompt,/Why use a circle/);
  assert.match(prompt,/#ffcc11/);
  assert.match(prompt,/Return only \{"text"/);
  assert.doesNotMatch(prompt,/private-face|private-notes|Return \{"layer"|formula-driven/);
  assert.throws(()=>motionPrompt(request),/Unlock/);
  await assert.rejects(compileFilm(request,{layer:{r:40}},signal),/Unlock/);
});

test('prompt projects only chosen measurements, alias names and explicit copy',()=>{
  const board = toStoryboard({fps:30,audio:'present',onsets:[17],shots:[{fromFrame:0,frames:180,brightness:88,chroma:29,warmth:13,
    motion:1,palette:['#abcdef'],subjects:[{x:.4,y:.4,width:.2,height:.3,confidence:.9}]}]});
  const prompt = motionPrompt({...input,storyboard:board,brief:{...brief,parts:['timing']}});
  assert.ok(prompt.includes('paper fold'));
  for(const secret of ['#abcdef','private-face','private-notes','onsets','subjects','pictures/','private-clip']) assert.ok(!prompt.includes(secret),secret);
  assert.doesNotMatch(prompt,/Match the measured palette/);
  const withColors = motionPrompt({...input,storyboard:board,brief:{...brief,parts:['palette']}});
  assert.match(withColors,/Match the measured palette/);
  assert.match(withColors,/#abcdef/);
});

for (const [background,surface,ink] of [
  ['#fff','#ffffff','#000000'],['#000','#000000','#ffffff'],['none','#000000','#ffffff'],
  ['transparent','#000000','#ffffff'],['#fff3','#333333','#ffffff'],['#ffffff00','#000000','#ffffff'],
]) test('the reserved title stays readable over a full-frame layer on '+background,async()=>{
  const storyboard = toStoryboard({fps:30,shots:[{fromFrame:0,frames:210,brightness:0,chroma:0,warmth:0,
    motion:0,palette:[ink]}]});
  const launch = {...defaultMotion('Make a Cue launch film. Match the reference colors.'),logo:brief.logo};
  const cover = {id:'cover',type:'rect',x:'w/2',y:'h/2',width:'w',height:'h',fill:ink};
  const {after} = await compileFilm({edit,brief:launch,storyboard},{scenes:[{background,layers:[cover]}]},signal);
  const scene = after.scenes![0];
  assert.equal(scene.layers.find(l=>l.id==='title')!.fill,ink);
  assert.equal(scene.layers[1].id,'title-surface');
  assert.equal(scene.layers[1].fill,surface);
  const mark = scene.layers.find(l=>l.id==='mark')!;
  assert.ok(mark.type==='image' && mark.src===launch.logo);
  validate(after);
});

for (const timing of [true,false]) for (const layout of [true,false]) {
  test('movement respects timing='+timing+' and layout='+layout+' for camera and subject tracks',()=>{
    const track = {easing:'linear' as const,confidence:.9,poses:[
      {frame:0,x:.25,y:.5,scale:1},{frame:59,x:.75,y:.25,scale:1.2},
    ]};
    const storyboard = toStoryboard({fps:30,shots:[{fromFrame:0,frames:60,brightness:1,chroma:0,warmth:0,
      motion:1,camera:track,subjects:[{x:.2,y:.4,width:.1,height:.2,confidence:.9,track}]}]});
    const parts:typeof brief.parts = ['movement'];
    if (timing) parts.push('timing');
    if (layout) parts.push('layout');
    const prompt = motionPrompt({...input,storyboard,brief:{...brief,parts}});
    const {measured} = JSON.parse(prompt.split('\n').at(-1)!);
    const shot = measured.shots[0];
    for (const item of [shot.camera,shot.tracks[0]]) {
      assert.deepEqual(item.poses[1],{...(timing ? {frame:59} : {progress:1}),
        ...(layout ? {x:.75,y:.25} : {dx:.5,dy:-.25}),scale:1.2});
    }
  });
}

test('agent adds original layers within a measured shot and preserves the release film schedule',async()=>{
  const brief={...defaultMotion('Make a Cue launch film'),seconds:7};
  const {after,origins} = await compileFilm({edit,brief},{scenes:[{shot:1,name:'Fold',layers}]},signal);
  assert.deepEqual(origins?.map(o=>o.scene),after.scenes!.map(s=>s.id));
  assert.equal(origins?.[0].kind,'planned');
  assert.equal(origins?.at(-1)?.kind,'title');
  assert.ok(origins!.length>2 && origins!.slice(1,-1).every(o=>o.kind==='fallback'));
  assert.ok(!('origins' in after));
  assert.equal(after.scenes![0].name,'Fold');
  assert.ok(after.scenes![0].layers.find(layer=>layer.id==='mark'));
  assert.equal(timelineFrames(after),210);
  assert.ok(after.sounds?.length);
});

test('review links kept shots to their actual reference index after cut coalescing',async()=>{
  const brief={...defaultMotion('Make a launch film'),seconds:1,parts:['timing' as const]};
  const storyboard = toStoryboard({fps:120,shots:[0,1,36,80].map((fromFrame,i)=>({
    fromFrame,frames:[1,35,44,40][i],confidence:i===2?.3:.9,brightness:1,chroma:0,warmth:0,motion:0,
  }))});
  const {origins} = await compileFilm({edit,brief,storyboard},{scenes:[{shot:1,name:'Fold',layers}]},signal);
  assert.deepEqual(origins?.map(o=>[o.reference,o.uncertain]),[[1,false],[3,true]]);
});

for(const [name,value] of [
  ['unapproved picture',{scenes:[{layers:[{id:'bad',type:'image',src:'pictures/secret-0011ff22.png',width:120,height:120}]}]}],
  ['code execution',{scenes:[{layers:[{id:'bad',type:'circle',r:'fetch(1)'}]}]}],
  ['clip changes',{clips:[],scenes:[{layers}]}],
  ['extra fields',{scenes:[{layers,src:'/private/file'}]}],
  ['duplicate shots',{scenes:[{shot:1,layers},{shot:1,layers}]}],
] as const) test('reject '+name+' without changing the project',async()=>{
  const saved=structuredClone(input);
  await assert.rejects(compileFilm(input,value,signal));
  assert.deepEqual(input,saved);
});

test('a focused revision cannot replace neighboring layers or an ancestor lock',async()=>{
  const source=localFilm({edit,brief:defaultMotion('Cue launch')}).after;
  const target={scene:source.scenes![0].id,layer:'mark'};
  const revision={...brief,mode:'revise' as const,target,message:'Rotate the symbol'};
  const response={layer:{rotate:22}};
  const {after}=await compileFilm({edit:source,brief:revision},response,signal);
  const expected=structuredClone(source);
  expected.scenes![0].layers.find(layer=>layer.id==='mark')!.rotate=22;
  assert.deepEqual(after,expected);
  await assert.rejects(compileFilm({edit:source,brief:revision},{layer:{rotate:22},background:'#123456'},signal));
  source.scenes![0].locked=true;
  await assert.rejects(compileFilm({edit:source,brief:revision},response,signal),/lock/i);
});

test('a dense repeat can be simplified locally without moving either edge of the pattern',async()=>{
  const answer = {scenes:[{name:'Fabric',layers:[{type:'group',id:'row',repeat:29,y:'i*20',layers:[
    {type:'rect',id:'thread',repeat:64,width:10,height:10,x:'i*20+5'},
  ]}]}]};
  const result = await compileFilm(input,answer,signal);
  const rows = result.after.scenes![0].layers;
  const firstRow = rows[0];
  const lastRow = rows.at(-1)!;
  assert.equal(firstRow.type,'group');
  assert.equal(lastRow.y,28*20);
  assert.equal(firstRow.layers[0].x,5);
  assert.equal(firstRow.layers.at(-1)?.x,63*20+5);
  assert.ok(result.warnings.some(line=>line.includes('Fabric')));
  assert.ok(rows.length*(firstRow.layers.length+1)<=256);
  assert.equal(answer.scenes[0].layers[0].repeat,29);
});

test('animated shape dimensions become bounded editable transform samples',async()=>{
  const answer = {scenes:[{name:'Measure',layers:[{type:'rect',id:'bar',width:'1200-550*t',height:8},
    {type:'circle',id:'dot',r:'30*t'}]}]};
  const result = await compileFilm(input,answer,signal);
  const [bar,dot] = result.after.scenes![0].layers;
  assert.equal(bar.type,'rect');
  assert.equal(dot.type,'circle');
  assert.ok(Math.abs(bar.width*bar.samples!.scaleX!.at(-1)!-650)<.01);
  assert.equal(dot.r*dot.samples!.scale![0],0);
  assert.equal(dot.r*dot.samples!.scale!.at(-1)!,30);
  await assert.rejects(compileFilm(input,{scenes:[{layers:[{...answer.scenes[0].layers[0],width:'-t'}]}]},signal),/dimension/);
});

test('supplied mark stays legible against a custom backdrop in its own accent color',async()=>{
  const release = {...defaultMotion('Design a brand launch'),logo:brief.logo,accent:'#fa5c36'};
  const answer = {scenes:[{shot:1,background:release.accent,layers}]};
  const {after} = await compileFilm({edit,brief:release},answer,signal);
  const scene = after.scenes![0];
  const mark = scene.layers.at(-1)!;
  const plate = scene.layers.at(-2)!;
  assert.equal(mark.type,'image');
  assert.equal(plate.type,'circle');
  assert.equal(plate.x,mark.x);
  assert.equal(plate.y,mark.y);
  assert.notEqual(plate.fill,release.accent);
  assert.ok(2*plate.r>Math.max(mark.width, mark.height));
});

test('change the entire motion curve when revising a layer with samples and keys',async()=>{
  const source=await compileFilm(input,{scenes:[{name:'Step',layers:[
    {id:'step',type:'circle',r:10,x:'100+30*t',keys:[{at:0,y:50},{at:1,y:100}]},
  ]}]},signal);
  const target={scene:source.after.scenes![0].id,layer:'step'};
  const revision={...brief,mode:'revise' as const,target,message:'Move the whole path down and left'};
  const {after}=await compileFilm({edit:source.after,brief:revision},{layer:{x:50,y:80}},signal);
  const layer=after.scenes![0].layers[0];
  assert.equal(layer.samples!.x![0],50);
  assert.equal(layer.samples!.x!.at(-1),80);
  assert.deepEqual(layer.keys,[{at:0,y:80},{at:1,y:130}]);
});

test('a late still keeps its measured palette and shot number without sharing timestamps',()=>{
  const storyboard = toStoryboard({fps:30,shots:Array.from({length:150},(_,i)=>({
    fromFrame:2*i,frames:2,brightness:1,chroma:0,warmth:0,motion:0,palette:[i===149?'#123abc':'#ffffff'],
  }))});
  const prompt = motionPrompt({...input,storyboard,brief:{...brief,parts:['palette'],stills:[298,299]}});
  const {measured} = JSON.parse(prompt.split('\n').at(-1)!);
  assert.equal(measured.shots.length,128);
  assert.deepEqual(measured.shots.at(-1),{shot:150,palette:['#123abc'],confidence:storyboard.shots.at(-1)!.confidence});
});

test('asking about the displayed reference shot includes only allowed measurements even late in a long film',()=>{
  const storyboard = toStoryboard({fps:30,shots:Array.from({length:150},(_,i)=>({
    fromFrame:2*i,frames:2,brightness:1,chroma:0,warmth:0,motion:0,palette:[i===149?'#123abc':'#ffffff'],
  }))});
  const draft = {...input,storyboard,brief:{...brief,parts:['palette' as const],stills:[]}};
  const prompt = motionPrompt(draft,{advice:true,referenceShot:150});
  const reply = JSON.parse(prompt.split('\n').at(-1)!);
  assert.equal(reply.referenceShot,150);
  assert.equal(reply.measured.shots.length,128);
  assert.deepEqual(reply.measured.shots.at(-1),{shot:150,palette:['#123abc'],confidence:0});
  assert.throws(()=>motionPrompt(draft,{advice:true,referenceShot:151}),/available reference/);
  assert.throws(()=>motionPrompt(draft,{referenceShot:1}),/available reference/);
});
