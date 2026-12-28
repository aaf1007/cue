import assert from 'node:assert/strict';
import {test} from 'node:test';
import {changeParameters, compileFilm, motionPrompt} from '../server/motionDirector.ts';
import {localFilm, type FilmInput} from '../server/motionFilm.ts';
import {validate} from '../server/validate.ts';
import {defaultMotion, motionSize, namedShot, readMotionBrief, resolveTarget, type MotionBrief} from '../shared/motionBrief.ts';
import {SceneError, scenePose, type SceneLayer} from '../shared/scene.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {emptyEdit, timelineFrames, type EditDoc} from '../shared/types.ts';

const signal = new AbortController().signal;
const blank:EditDoc = {...emptyEdit(),texts:[],width:1280,height:720};
const clip = {id:'take',src:'raw/a.mp4',in:0,out:6};
const logo = 'pictures/mark-abcd1234.png';
const design = {name:'Loom',layers:[{id:'weft',type:'path',x:'w/2',y:'h/2',stroke:'#fe7827',strokeWidth:4,
  plot:{count:40,x:'(u-.5)*w*.7',y:'28*sin(6*pi*u)'},draw:'t'}]};
const context = (input:FilmInput) => JSON.parse(motionPrompt(input).trim().split('\n').at(-1)!);

for (const [message,format] of [
  ['Animate a square folding into a horizontal strip. Deliver in 16:9.','landscape'],
  ['Adapt from 9:16 to 16:9.','landscape'],
  ['Adapt the landscape opening from 16:9 to 9:16.','portrait'],
  ['Draw a mountain landscape with vertical lines and a square moon.','project'],
  ['Use a square canvas with a landscape painting.','square'],
]) test('infer output format for '+message,()=>assert.equal(defaultMotion(message).format,format));

for (const [format,width,height] of [
  ['landscape',1280,720],['portrait',720,1280],['square',800,800],
] as const) test('preserve assigned '+format+' resolution',async()=>{
  const edit = {...blank,width,height};
  const brief = readMotionBrief({...defaultMotion('A thread unfurls.'),format});
  assert.deepEqual(motionSize(edit,brief),{width,height});
  assert.deepEqual(context({edit,brief}).canvas,{width,height,fps:edit.fps});
  const {after} = await compileFilm({edit,brief},{scenes:[design]},signal);
  assert.deepEqual([after.width,after.height,after.scenes![0].layers[0].x],[width,height,width/2]);
  validate(JSON.parse(JSON.stringify(after)));
});

test('an empty canvas can change aspect, a populated cut keeps its dimensions',()=>{
  const brief = defaultMotion('Deliver in portrait.');
  assert.deepEqual(motionSize(blank,brief),{width:1080,height:1920});
  assert.deepEqual(motionSize({...blank,clips:[clip]},brief),{width:1280,height:720});
  assert.throws(()=>readMotionBrief({...brief,starts:[0,21,13]}));
});

test('custom shots append twice without collisions, ticks or a reserved closing card',async()=>{
  const brief = defaultMotion('In one continuous shot, launch a paper airplane over a lake in four seconds.');
  assert.equal(context({edit:blank,brief}).schedule.length,1);
  const input = {...brief,message:'Two paper airplanes glide over a lake.'};
  const program = {scenes:[{...design,frames:50},{...design,frames:70}]};
  const {after:first} = await compileFilm({edit:blank,brief:input},program,signal);
  const {after} = await compileFilm({edit:first,brief:input},program,signal);
  assert.deepEqual(after.scenes!.slice(0,2),first.scenes);
  assert.equal(new Set(after.scenes!.map(scene=>scene.id)).size,4);
  assert.deepEqual(after.scenes!.map(scene=>scene.from),[0,50,120,170]);
  assert.equal(after.sounds?.length??0,0);
  validate(after);
});

for (const seconds of [0.5,7]) test('one-shot launch retains artwork, logo and approved copy at '+seconds+' seconds',async()=>{
  const brief = {...defaultMotion('Make a launch film for Loom.'),brand:'Loom',logo,copy:'Ready to weave.',seconds};
  const storyboard = seconds===7 ? toStoryboard({fps:30,shots:[
    {fromFrame:0,frames:210,brightness:0,chroma:0,warmth:0,motion:0},
  ]}) : undefined;
  const input = {edit:blank,brief,storyboard};
  assert.doesNotMatch(motionPrompt(input),/closing card is reserved/i);
  const {after} = await compileFilm(input,{scenes:[design]},signal);
  assert.equal(timelineFrames(after),seconds*30);
  assert.deepEqual(after.scenes![0].layers.map(layer=>layer.id),['weft','mark','title','copy']);
  validate(after);
});

test('two-shot logo overlays keep their clip visible through local and agent revisions',async()=>{
  const edit = {...blank,clips:[clip]};
  const brief = readMotionBrief({...defaultMotion('Add a logo reveal for four seconds.'),mode:'overlay'});
  const {after} = await compileFilm({edit,brief},{scenes:[{...design,frames:50},{...design,frames:70}]},signal);
  assert.deepEqual(after.clips,edit.clips);
  assert.ok(after.scenes!.every(scene=>scene.clip===clip.id && !scene.background));
  const input = revision(after,'Make the background red.');
  assert.throws(()=>localFilm(input),/overlay/i);
  await assert.rejects(compileFilm(input,{background:'#dc2626'},signal),/overlay/i);
});

function revision(edit:EditDoc,message:string,layer?:string):FilmInput {
  const target = {scene:edit.scenes![0].id,layer};
  const brief:MotionBrief = {...defaultMotion(message),mode:'revise',target,logo,accent:'#4a2030'};
  return {edit,brief};
}

async function artwork():Promise<EditDoc> {
  const brief = {...defaultMotion('A hummingbird circles a flower.'),logo};
  const {after} = await compileFilm({edit:blank,brief},{scenes:[{name:'Flight',background:'#161b23',params:{radius:20},layers:[
    {type:'circle',id:'wing',r:'radius',x:'400+100*t',y:'360+40*sin(2*pi*t)',scaleY:.8,fill:'#ffe299',
      keys:[{at:0,rotate:5,opacity:.3,easing:'out'},{at:.5,rotate:45},{at:1,rotate:25,opacity:1}]},
    {type:'path',id:'petal',d:'M0 -10 C 110 -12 30 100 0 -10Z',fill:'none',stroke:'#ffd32e',strokeWidth:6},
    {type:'image',id:'badge',src:'logo',width:30,height:30},
  ]}]},signal);
  return after;
}

for (const named of [false,true]) test('resizing preserves the original design anchor of '+(named?'a selected layer':'a shot')+' on a resized canvas',async()=>{
  const {after:edit} = await compileFilm({edit:{...blank,width:1080,height:1920},brief:{...defaultMotion('A wheel'),format:'project'}},
    {scenes:[{name:'Wheel',layers:[{id:'rotor',type:'circle',r:120,x:540,y:960,rotate:'t*360'}]}]},signal);
  edit.width = 720;
  edit.height = 1280;
  const before = structuredClone(edit);
  const input = revision(edit,'Make the final wheel larger without clipping it.',named?'rotor':undefined);
  assert.deepEqual(context(input).canvas,{width:1080,height:1920,fps:edit.fps});
  const answer = (set:object) => named ? {layer:set} : {patches:[{id:'rotor',set}]};
  const {after,changes} = await compileFilm(input,answer({x:360,y:640,scale:1.4}),signal);
  const expected = structuredClone(edit);
  expected.scenes![0].layers[0].scale=1.4;
  assert.deepEqual(after,expected);
  assert.doesNotMatch(changes.join(' '),/\b[xy] →/);
  assert.deepEqual(edit,before);
  const move = revision(edit,'Make the wheel larger and move it up to x 360, y 640.',named?'rotor':undefined);
  const shifted = await compileFilm(move,answer({x:360,y:640,scale:1.4}),signal);
  assert.equal(shifted.after.scenes![0].layers[0].x,360);
  assert.equal(shifted.after.scenes![0].layers[0].y,640);
});

test('gradient patches keep other channels, survive parameter edits and clear when a solid is chosen',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Shade the wing.','wing');
  const gradient = {type:'radial',colors:['#fff4bd','#f34718']};
  assert.match(motionPrompt(input),/linear.*radial/);
  const proposal = await compileFilm(input,{layer:{gradient}},signal);
  assert.match(proposal.changes.join(' '),/radial gradient/);
  const shaded = proposal.after;
  assert.deepEqual(shaded.scenes![0].layers[0],{...edit.scenes![0].layers[0],gradient});
  const next = revision(shaded,'Make the wing blue.','wing');
  assert.deepEqual(context(next).selection.layer.gradient,gradient);
  assert.deepEqual((await changeParameters(shaded.scenes![0],{radius:40},signal)).layers[0].gradient,gradient);
  const outline = await compileFilm(next,{layer:{stroke:'#0af'}},signal);
  assert.deepEqual(outline.after.scenes![0].layers[0].gradient,gradient);
  const solid = await compileFilm(next,{layer:{fill:'#2563eb'}},signal);
  assert.deepEqual(solid.after,localFilm(next).after);
  assert.deepEqual(solid.after.scenes![0].layers[0],{...edit.scenes![0].layers[0],fill:'#2563eb'});
  await assert.rejects(compileFilm(next,{layer:{gradient:{...gradient,colors:['#fff','url(#paint)']}}},signal),SceneError);
  assert.deepEqual(shaded.scenes![0].layers[0].gradient,gradient);
});

test('a group revision can restore the exact solid fallback or keep a gradient while replacing its fallback',async()=>{
  const edit = await artwork();
  const scene = edit.scenes![0];
  const [wing,petal] = scene.layers;
  const gradient = {type:'linear' as const,angle:45,colors:['#abc','#def']};
  scene.layers = [{type:'group',id:'bird',layers:[{...wing,gradient},petal]}];
  const input = revision(edit,'Edit the bird.','bird');
  for (const paint of [{fill:wing.fill},{fill:'#333',gradient}]) {
    const {after} = await compileFilm(input,{layer:{layers:[{id:'wing',...paint}]}},signal);
    const group = after.scenes![0].layers[0];
    assert.ok(group.type==='group');
    assert.deepEqual(group.layers,[{...wing,...paint},petal]);
  }
});

test('the prompt exposes bounded motion, current artwork and only approved aliases',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Adjust the artwork.');
  const [wing,petal,badge] = context(input).selection.layers;
  assert.deepEqual(wing.samplePoses.x,[400,edit.scenes![0].layers[0].samples!.x![105],500]);
  assert.equal(wing.scaleY,.8);
  assert.equal(petal.strokeWidth,6);
  assert.match(petal.d,/^M0/);
  assert.equal(badge.src,'logo');
  assert.ok(!motionPrompt(input).includes('pictures/'));
  delete input.brief.logo;
  assert.equal(context(input).selection.layers[2].src,undefined);
});

test('replacing a sampled path and fade retains the independent eased rotation, siblings and controls',async()=>{
  const edit = await artwork();
  const prior = structuredClone(edit);
  const input = revision(edit,'Reverse the horizontal path and fade the wing out.','wing');
  const keys = [{at:0,x:500,opacity:1},{at:1,x:400,opacity:0}];
  const {after} = await compileFilm(input,{layer:{keys}},signal);
  const scene = await changeParameters(after.scenes![0],{radius:30},signal);
  const wing = scene.layers[0];
  assert.deepEqual(edit,prior);
  assert.deepEqual(scene.layers.slice(1),edit.scenes![0].layers.slice(1));
  assert.equal(wing.samples?.x,undefined);
  assert.equal(scenePose(wing,0).x,500);
  assert.equal(scenePose(wing,1).opacity,0);
  for (const t of [0,.25,.5,.75,1]) {
    const previous = scenePose(edit.scenes![0].layers[0],t);
    assert.equal(scenePose(wing,t).rotate,previous.rotate);
    assert.equal(scenePose(wing,t).y,previous.y);
  }
  for (const keys of [[{at:.8,x:30},{at:.2,x:40}],[{at:0,x:20,easing:'in'}]]) {
    await assert.rejects(compileFilm(input,{layer:{keys}},signal),/increase|easing/i);
  }
});

test('named and selected layers agree, partial names and final keyframes cannot pick another shot',async()=>{
  const edit = await artwork();
  const scene = edit.scenes![0];
  edit.scenes!.push({...scene,id:'second',name:'Ink',from:scene.frames});
  for (const message of ['Recolor the wing pink.','Move the wing on the final','Move the wing on the final keyframe.']) {
    assert.equal(namedShot(edit,message),undefined);
    assert.deepEqual(resolveTarget(edit,message,{scene:scene.id}),{scene:scene.id,layer:'wing'});
  }
  assert.throws(()=>resolveTarget(edit,'Recolor just the petal.',{scene:scene.id,layer:'wing'}),/layer/i);
});

test('a locked group stops a focused request before sharing the prompt',async()=>{
  const edit = await artwork();
  const scene = edit.scenes![0];
  scene.layers = [{type:'group',id:'flock',locked:true,layers:scene.layers}];
  const input = revision(edit,'Turn the wing blue.','wing');
  assert.throws(()=>motionPrompt(input),/lock/i);
  await assert.rejects(compileFilm(input,{layer:{fill:'#123456'}},signal),/lock/i);
});

test('local recoloring respects outlines, brand accents, images and preserved backgrounds',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Set the petal stroke to red. Keep the background unchanged.');
  const expected = structuredClone(edit);
  expected.scenes![0].layers[1].stroke='#dc2626';
  assert.deepEqual(localFilm(input).after,expected);
  assert.deepEqual((await compileFilm(input,{layer:{stroke:'#dc2626'}},signal)).after,expected);
  const accent = revision(edit,'Make the background the brand accent.');
  assert.equal(localFilm(accent).after.scenes![0].background,accent.brief.accent);
  const image = revision(edit,'Make the badge red.','badge');
  assert.throws(()=>localFilm(image),/picture/i);
  await assert.rejects(compileFilm(image,{layer:{fill:'#ff0000'}},signal),/picture/i);
});

for (const message of [
  'Change just the middle shot to a dark ink backdrop. Keep its timing and the moving motif.',
  'Make the background blue. Leave the wing and petal untouched.',
  'Keep the petal and wing unchanged and set the background to blue.',
  'Use a blue backdrop, preserving the wing and petal.',
]) test('preservation clauses never authorize more edits · '+message,async()=>{
  const edit = await artwork();
  const input = revision(edit,message);
  const expected = structuredClone(edit);
  expected.scenes![0].background='#2563eb';
  const answer = {background:'#2563eb'};
  assert.deepEqual((await compileFilm(input,answer,signal)).after,expected);
  await assert.rejects(compileFilm(input,{...answer,patches:[{id:'wing',set:{hidden:true}}]},signal));
});

test('a compound background and layer edit with a preservation clause still requires both changes',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Make the background cream and the wing blue, but keep the petal unchanged.');
  const answer = {background:'#f7edd4',patches:[{id:'wing',set:{fill:'#2563eb'}}]};
  await assert.rejects(compileFilm(input,{background:answer.background},signal));
  const {after} = await compileFilm(input,answer,signal);
  assert.equal(after.scenes![0].background,answer.background);
  assert.equal(after.scenes![0].layers[0].fill,'#2563eb');
  assert.deepEqual(after.scenes![0].layers.slice(1),edit.scenes![0].layers.slice(1));
});

test('a compound background and layer edit applies together, honours locks and reports values',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Make the background cream and the wing blue.');
  const answer = {background:'#f7edd4',patches:[{id:'wing',set:{fill:'#2563eb'}}]};
  const {after,changes} = await compileFilm(input,answer,signal);
  assert.equal(after.scenes![0].background,answer.background);
  assert.equal(after.scenes![0].layers[0].fill,'#2563eb');
  assert.deepEqual(after.scenes![0].layers.slice(1),edit.scenes![0].layers.slice(1));
  assert.match(changes.join(' '),/#f7edd4.*#2563eb/);
  assert.throws(()=>localFilm(input),/agent/i);
  await assert.rejects(compileFilm(revision(edit,'Make only the background cream.'),answer,signal));
  await assert.rejects(compileFilm(input,{background:answer.background},signal));
  edit.scenes![0].layers[0].locked=true;
  const before = structuredClone(edit);
  await assert.rejects(compileFilm(input,answer,signal),/lock/i);
  assert.deepEqual(edit,before);
});

test('a selected group can change a child without replacing or reordering other artwork',async()=>{
  const edit = await artwork();
  const disc = {type:'circle' as const,id:'disc',r:92,fill:'#ffa420',samples:{x:[0,10,21]}};
  const grain = {type:'path' as const,id:'dots',d:'M1 4L2 6',stroke:'#eeeef2'};
  const group = {type:'group' as const,id:'sun',layers:[disc,grain]};
  const scene = edit.scenes![0];
  scene.layers.push(group);
  const input = revision(edit,'Make only the sun warmer.','sun');
  const changes = [{id:'dots',type:'path',stroke:'#eeeef2'}, {id:'disc',r:92,fill:'#f68242'}];
  const {after} = await compileFilm(input,{layer:{layers:changes}},signal);
  assert.deepEqual(after.scenes![0].layers.at(-1),{...group,layers:[{...disc,fill:'#f68242'},grain]});
  assert.equal(disc.fill,'#ffa420');
  for (const invalid of [[{id:'wing',x:42}],[{id:'disc',type:'rect'}],[{id:'disc',locked:false}],
    [{id:'disc',src:'other.png'}],[{id:'disc',x:50},{id:'disc',x:60}],[]]) {
    await assert.rejects(compileFilm(input,{layer:{layers:invalid}},signal));
  }
});

test('an explicit ending or preserving every preceding shot can identify the final motif',async()=>{
  const edit = await artwork();
  const base = edit.scenes![0];
  edit.scenes = ['Rise','Cross','Land'].map((name,i)=>({...base,id:'s'+i,name,from:i*base.frames}));
  assert.equal(namedShot(edit,'Change the background behind the ending to purple.'),'s2');
  assert.equal(namedShot(edit,'Enlarge the last kite. Preserve the first two scenes.'),'s2');
  assert.equal(namedShot(edit,'Enlarge the last kite. Preserve the first 3 scenes.'),undefined);
  assert.equal(namedShot(edit,'Move the last keyframe. Preserve the first two scenes.'),undefined);
});

test('a saved background or sibling named in an instruction is never the color target',async()=>{
  const edit = await artwork();
  for (const message of [
    'Make only the wing blue, leaving the background intact.',
    'Make the wing blue without touching the background.',
    'Make only the wing blue. Keep the petal unchanged.',
    'Keep the petal unchanged and make the wing blue.',
  ]) {
    const input = revision(edit,message);
    const expected = structuredClone(edit);
    expected.scenes![0].layers[0].fill='#2563eb';
    assert.deepEqual(localFilm(input).after,expected);
    assert.equal(context(input).selection.layer.id,'wing');
    await assert.rejects(compileFilm(input,{layers:[{id:'new',type:'circle',r:5}]},signal),SceneError);
    assert.throws(()=>localFilm(revision(edit,message,'petal')),SceneError);
  }
});

test('compound patches must name exactly the requested layers once and include a real change',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Make the background cream and the wing blue.');
  const wing = {id:'wing',set:{fill:'#2563eb'}};
  const other = {id:'petal',set:{hidden:true}};
  const original = structuredClone(edit);
  assert.deepEqual(context(input).selection.layers.map((layer:SceneLayer)=>layer.id),['wing']);
  for (const patches of [[other],[wing,other],[wing,wing],[{id:'wing',set:{}}],[{id:'wing',set:{fill:'#ffe299'}}],
    [{id:'wing',set:{fill:[null]}}]]) {
    await assert.rejects(compileFilm(input,{background:'#f7edd4',patches},signal),SceneError);
    assert.deepEqual(edit,original);
  }
  const mixed = revision(edit,'Make the wing blue and hide the petal.');
  await assert.rejects(compileFilm(mixed,{patches:[wing]},signal),SceneError);
  const {after} = await compileFilm(mixed,{patches:[wing,other]},signal);
  assert.equal(after.scenes![0].layers[0].fill,wing.set.fill);
  assert.equal(after.scenes![0].layers[1].hidden,true);
  assert.deepEqual(after.scenes![0].layers[2],edit.scenes![0].layers[2]);
});

test('a blank or ambiguous layer selection cannot expand to a whole-shot redraw',async()=>{
  const edit = await artwork();
  const [wing,petal] = edit.scenes![0].layers;
  wing.name=petal.name='Flourish';
  const message = 'Make the flourish blue.';
  for (const layer of ['', ' ', 'missing', undefined]) {
    const input = revision(edit,message,layer);
    assert.throws(()=>motionPrompt(input),SceneError);
    await assert.rejects(compileFilm(input,{layers:[{id:'new',type:'circle',r:5}]},signal),SceneError);
  }
  assert.throws(()=>readMotionBrief(revision(edit,message,'').brief),SceneError);
  assert.equal(context(revision(edit,message,'wing')).selection.layer.id,'wing');
});

test('a named child narrows its selected group and group paint reaches the editable shapes',async()=>{
  const edit = await artwork();
  const scene = edit.scenes![0];
  const [wing,petal,badge] = scene.layers;
  scene.layers = [{id:'bird',type:'group',layers:[{id:'flock',type:'group',layers:[wing,badge]}]},petal];
  const input = revision(edit,'Recolor the bird blue.','bird');
  const expected = structuredClone(edit);
  expected.scenes![0].layers = [{id:'bird',type:'group',layers:[
    {id:'flock',type:'group',layers:[{...wing,fill:'#2563eb'},badge]},
  ]},petal];
  const color = {layer:{fill:'#2563eb'}};
  assert.deepEqual(localFilm(input).after,expected);
  assert.deepEqual((await compileFilm(input,color,signal)).after,expected);
  const child = revision(edit,'Change only the wing of the bird to blue.','bird');
  assert.equal(context(child).selection.layer.id,'wing');
  assert.deepEqual((await compileFilm(child,color,signal)).after,expected);
  await assert.rejects(compileFilm(child,{layer:{layers:[{id:'flock',hidden:true}]}},signal),SceneError);
  wing.locked=true;
  assert.throws(()=>localFilm(input),/lock/i);
  await assert.rejects(compileFilm(input,color,signal),/lock/i);
});

for (const edge of ['first','final'] as const) test(edge+' keyframe edits preserve the other samples and key values',async()=>{
  const edit = await artwork();
  const input = revision(edit,'Move the wing on the '+edge+' keyframe.','wing');
  const at = edge==='first' ? 0 : 1;
  const expected = structuredClone(edit);
  const wing = expected.scenes![0].layers[0];
  wing.samples!.x![at*(wing.samples!.x!.length-1)]=600;
  wing.keys![at*(wing.keys!.length-1)].rotate=60;
  for (const layer of [{keys:[{at,x:600,rotate:60}]},{x:600,rotate:60}]) {
    const {after} = await compileFilm(input,{layer},signal);
    assert.deepEqual(after,expected);
    validate(JSON.parse(JSON.stringify(after)));
  }
  for (const layer of [{keys:[{at:1-at,x:600}]},{keys:[{at:0,x:600},{at:1,x:650}]},{x:600,hidden:true}]) {
    await assert.rejects(compileFilm(input,{layer},signal),SceneError);
  }
});
