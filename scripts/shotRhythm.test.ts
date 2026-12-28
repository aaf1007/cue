import test from 'node:test';
import assert from 'node:assert/strict';
import {localMatch} from '../server/localMatch.ts';
import {shotRhythm, ShotRhythmError} from '../server/shotRhythm.ts';
import {applyDesktopStyle, STARTER_STYLES} from '../shared/desktopStyle.ts';
import {defaultMatch, matchForEdit, validMatch, type MatchChoices} from '../shared/referenceMatch.ts';
import {validPattern} from '../shared/referencePattern.ts';
import {sourcePrivacyProblem, sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {checkEdit,normalizeEdit} from '../shared/texts.ts';
import {clipSpans} from '../shared/timing.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import {referenceTimeline} from '../shared/visualRhythm.ts';

function input(durations:number[],lengths:number[],fps=30,referenceFps=30) {
  return {fps,media:durations.map((duration,i) => ({src:'raw/take'+i+'.mp4',duration})),
    reference:{fps:referenceFps,shots:lengths.map(frames => ({frames}))}};
}

test('cycles through long takes and skips ahead without replaying audio', () => {
  const data = input([10,10],[10,11,12,13,14]);
  const original = structuredClone(data);
  const plan = shotRhythm(data);
  assert.deepEqual(plan,shotRhythm(data));
  assert.deepEqual(data,original);
  assert.deepEqual(plan.windows.map(w => w.frames),[10,11,12,13,14]);
  assert.deepEqual(plan.windows.map(w => w.src),[0,1,0,1,0].map(i => data.media[i].src));
  assert.ok(plan.windows[2].in > plan.windows[0].out);
  assert.equal(plan.total,60);
  assert.equal(plan.used,2);
});

test('a reference longer than the available footage contracts as a whole', () => {
  const plan = shotRhythm(input([1,1],[15,30,45]));
  assert.deepEqual(plan.windows.map(w => w.frames),[10,20,30]);
  assert.equal(plan.requested,90);
  assert.equal(plan.total,60);
  assert.equal(plan.splits,0);
});

test('reports additional cuts when a beat is longer than every recording', () => {
  const plan = shotRhythm(input([1,1],[45,15]));
  assert.deepEqual(plan.windows.map(w => [w.index,w.frames]),[[0,30],[0,15],[1,15]]);
  assert.equal(plan.splits,1);
});

test('extra recordings are left in the bin when there are fewer beats', () => {
  const plan = shotRhythm(input([1,1,1,1],[20,10]));
  assert.equal(plan.used,2);
  assert.equal(plan.windows.length,2);
  assert.equal(plan.requested,30);
});

test('reports reference beats shorter than a single output frame', () => {
  const plan = shotRhythm(input([10],[1,1,1,1],30,120));
  assert.equal(plan.total,1);
  assert.equal(plan.windows.length,1);
  assert.equal(plan.merged,3);
});

for (const flag of ['protected','missing','unverified']) test('rejects recordings marked '+flag, () => {
  const data = input([10,10],[1]);
  Object.assign(data.media[1],{[flag]:true});
  assert.throws(() => shotRhythm(data),ShotRhythmError);
});

test('invalid, empty and duplicate inputs fail closed', () => {
  const repeated = input([1],[30]);
  repeated.media.push(repeated.media[0]);
  for (const data of [repeated,input([],[1]),input([1],[]),input([0],[1]),input([Infinity],[1]),
    input([NaN],[1]),input([1],[0]),input([1],[1],0),input([1],[1],30,0),input([1],[1],30,Number.MIN_VALUE)]) {
    assert.throws(() => shotRhythm(data),ShotRhythmError);
  }
});

test('mixed rates use cumulative boundaries, never repeated per-shot rounding', () => {
  const lengths = Array(600).fill(13);
  const plan = shotRhythm(input([400,400],lengths,30,24));
  assert.equal(plan.total,9750);
  let at = 0;
  for (const [i,window] of plan.windows.entries()) {
    at += window.frames;
    assert.equal(at,Math.round((i+1)*13*30/24));
  }
  const edit = {...emptyEdit(),clips:plan.windows.map((w,i) => ({...w,id:String(i)}))};
  assert.deepEqual(referenceTimeline(edit,lengths,24).beats.map(b => b.from),clipSpans(edit).map(s => s.from));
});

for (const preserveOrder of [false,true]) test('2,000 timelines preserve frames and source bounds with ' +
  (preserveOrder ? 'chronological' : 'alternating') + ' selection', () => {
  let seed = 163;
  function random(limit:number) {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/2**32*limit);
  }
  const rates = [23.976,24,25,29.97,30,48,59.94,60,120];
  for (let i=0;i<2000;i++) {
    const fps = rates[random(rates.length)], referenceFps = rates[random(rates.length)];
    const durations = Array.from({length:random(10)+1},()=> (random(1500)+1+random(10)*.1)/fps);
    const lengths = Array.from({length:random(100)+1},()=>random(150)+1);
    const data = input(durations,lengths,fps,referenceFps);
    const plan = shotRhythm({...data,preserveOrder});
    if (preserveOrder) {
      const order = plan.windows.map(w => data.media.findIndex(m => m.src === w.src));
      assert.deepEqual(order,order.toSorted((a,b) => a-b));
    }
    const ends = new Map<string,number>();
    const actual = lengths.map(()=>0);
    let previous = -1;
    for (const w of plan.windows) {
      const media = data.media.find(item => item.src === w.src)!;
      assert.ok(w.in >= (ends.get(w.src) ?? 0) && w.out > w.in && w.out <= media.duration);
      assert.equal(Math.round((w.out-w.in)*fps),w.frames);
      assert.ok(w.index >= previous && w.frames > 0);
      ends.set(w.src,w.out);
      actual[w.index] += w.frames;
      previous = w.index;
    }
    const measured = lengths.reduce((a,b)=>a+b,0);
    const available = durations.reduce((n,s)=>n+Math.floor(s*fps+1e-7),0);
    assert.equal(plan.total,Math.min(Math.max(1,Math.round(measured*fps/referenceFps)),available));
    assert.equal(plan.used,ends.size);
    assert.equal(plan.windows.length,lengths.length-plan.merged+plan.splits);
    let source = 0, destination = 0;
    for (const [index,frames] of lengths.entries()) {
      source += frames;
      destination += actual[index];
      assert.equal(destination, Math.round(source*plan.total/measured));
    }
  }
});

const montage:MatchChoices = {keepCuts:false,montage:true,parts:[]};
const blank:EditDoc = {...emptyEdit(),texts:[]};
function example(durations:number[], lengths:number[]) {
  const {media,reference} = input(durations,lengths);
  const shots = reference.shots.map(({frames},i) => ({
    frames, effects:{look:{type:i%2 ? 'cool' as const : 'warm' as const}},
    ...(i > 0 && {transition:{type:'dissolve' as const,dur:.1}}),
  }));
  return {edit:blank,media:media.map(take => ({...take,width:1080,height:1920,hdr:false,rotation:0,thumb:null,proxy:null})),
    reference:{kind:'file' as const,fps:reference.fps,shots},match:montage,heard:{}};
}

test('only an explicit unlocked first cut can assemble a montage', () => {
  assert.ok(validMatch(montage));
  for (const options of [{keepCuts:true},{montage:'yes'},{montage:false},{source:'raw/a.mp4'}]) {
    assert.ok(!validMatch({...montage,...options}));
  }
  const options = example([8,8],[10,11,12,13,14]);
  const original = structuredClone(options);
  const full = localMatch({...options,match:defaultMatch});
  const legacy = localMatch({...options,match:{keepCuts:false,parts:[]}});
  assert.equal(full.after.clips.length,1);
  assert.equal(full.after.clips[0].out,8);
  assert.deepEqual(clipSpans(legacy.after).map(shot => shot.len),[10,14]);
  const {after} = localMatch(options);
  assert.deepEqual(clipSpans(after).map(shot => shot.len),[10,11,12,13,14]);
  assert.equal(new Set(after.clips.map(c => c.id)).size,5);
  assert.ok(after.clips.every(c => !c.effects && !c.transition && !c.visuals && !c.speed && !c.muted));
  assert.deepEqual(options,original);
  assert.throws(() => localMatch({...options,edit:after}),ShotRhythmError);
  assert.throws(() => localMatch({...options,match:{...montage,keepCuts:true}}),ShotRhythmError);
  const masked = {...blank,clips:[{...after.clips[0],blur:[{x:0,y:0,w:1,h:1}]}]};
  assert.ok(sourcePrivacyProblem(after,sourceRulesForEdit(masked)));
  assert.throws(() => localMatch({...options,edit:masked}),ShotRhythmError);
  const animation:EditDoc = {...blank,scenes:[{version:1,id:'scene',name:'Intro',from:0,frames:30,locked:true,
    layers:[{id:'dot',type:'circle',r:40}]}]};
  assert.throws(() => localMatch({...options,edit:animation}),ShotRhythmError);
  assert.deepEqual(matchForEdit(animation,montage),{keepCuts:true,parts:[]});
  assert.ok(!validMatch(matchForEdit(animation,montage)));
});

test('apply checked styles once per measured beat, keep original measurements when saving', () => {
  const options = example([1,1],[30,90]);
  const {after,pattern,summary,changes,lengths} = localMatch({...options,match:{...montage,parts:['shots','transitions']}});
  assert.deepEqual(clipSpans(after).map(shot => shot.len),[15,30,15]);
  assert.deepEqual(after.clips.map(c => c.effects?.look?.type),['warm','cool','cool']);
  assert.deepEqual(after.clips.map(c => !!c.transition),[false,true,false]);
  assert.equal(summary.shots,2);
  assert.deepEqual(lengths,[30,90]);
  assert.deepEqual(pattern?.shots,options.reference.shots);
  assert.match(changes.join(' '),/available footage/);
  assert.deepEqual(checkEdit(after),[]);
  assert.deepEqual(normalizeEdit(after).warnings,[]);
});

test('captions use only words audible in the chosen windows and stay on editable clips', () => {
  const options = example([8,8],[30,30,30,30]);
  const heard = {[options.media[0].src]:[
    {from:0,to:.2,text:'outside'},{from:2.1,to:2.5,text:'first'},{from:5.1,to:5.5,text:'second'},
  ]};
  const {after,pattern} = localMatch({...options,heard,match:{...montage,parts:['text']}});
  assert.deepEqual(after.texts.map(t => [t.text,t.clip]),[['first',after.clips[0].id],['second',after.clips[2].id]]);
  assert.deepEqual(after.clips.map(c => [c.in,c.out]),[[2,3],[2,3],[5,6],[5,6]]);
  assert.ok(after.clips.every(c => !c.effects && !c.transition));
  assert.doesNotMatch(JSON.stringify(pattern),/raw\/|first|second/);
});

test('a saved Trim in order style cannot silently unlock an existing cut', () => {
  const choices:MatchChoices = {keepCuts:false,parts:['motion']};
  const preset = {...STARTER_STYLES[2],pattern:{fps:30,shots:[{frames:15}],choices}};
  assert.deepEqual(matchForEdit({...blank,preset}),choices);
  const clips = [{id:'take',src:'raw/take.mp4',in:0,out:3}];
  assert.deepEqual(matchForEdit({...blank,preset,clips}),{keepCuts:true,parts:['motion']});
});

test('saved measurements reuse timing on new footage without unlocking existing cuts', () => {
  const options = example([8,8],[15,45,20,10]);
  const {pattern,after} = localMatch(options);
  assert.ok(pattern);
  const saved = {...pattern,choices:montage};
  assert.ok(validPattern(saved));
  assert.ok(!validPattern({...saved,choices:{...montage,keepCuts:true}}));
  const preset = {...STARTER_STYLES[2],pattern:saved};
  const applied = applyDesktopStyle(after,preset);
  assert.deepEqual(applied.clips,after.clips);
  assert.deepEqual(matchForEdit(applied),{keepCuts:true,parts:[]});
  const fresh = {...blank,preset};
  const match = matchForEdit(fresh);
  assert.deepEqual(match,montage);
  const media = options.media.map((item,i) => ({...item,src:'raw/other'+i+'.mov'}));
  const reused = localMatch({edit:fresh,media,match,heard:{},reference:{kind:'file',...saved}});
  assert.deepEqual(clipSpans(reused.after).map(shot => shot.len),[15,45,20,10]);
  assert.ok(reused.after.clips.every(c => c.src.startsWith('raw/other') && !c.effects));
});

test('a chronological montage follows the recording order across repeated reference beats',()=>{
  const options = example([8,8,8],[15,15,15,15,15,15]);
  const match = {...montage,preserveOrder:true,ticks:true};
  const {after} = localMatch({...options,match});
  assert.deepEqual(after.clips.map(c=>c.src),[0,0,1,1,2,2].map(i=>options.media[i].src));
  assert.deepEqual(after.sounds?.map(cue=>cue.clip),after.clips.slice(1).map(clip=>clip.id));
  assert.ok(after.sounds?.every(cue=>cue.src==='tick' && !cue.start));
  assert.deepEqual(checkEdit(after),[]);
  assert.ok(validMatch(match));
  for (const invalid of [{preserveOrder:'false'},{ticks:0},{montage:undefined},{keepCuts:true}]) {
    assert.ok(!validMatch({...match,...invalid}));
  }
});

test('a split inside a long reference beat adds no extra tick',()=>{
  const options = example([1,1],[45,15]);
  const {after} = localMatch({...options,match:{...montage,preserveOrder:true,ticks:true}});
  assert.deepEqual(clipSpans(after).map(c=>c.len),[30,15,15]);
  assert.deepEqual(after.sounds?.map(cue=>cue.clip),[after.clips[2].id]);
  assert.equal(localMatch(options).after.sounds?.length??0,0);
});

test('a long middle recording does not crowd out the rest of a chronological story',()=>{
  const data = input([8,80,8],Array(12).fill(30));
  const plan = shotRhythm({...data,preserveOrder:true});
  assert.equal(plan.splits,0);
  assert.deepEqual(data.media.map(item=>plan.windows.filter(w=>w.src===item.src).length),[4,4,4]);
});

for (const {takes,beats,sources} of [
  {takes:[2,3,3],beats:[1,1,3,1],sources:[0,0,1,2]},
  {takes:[10,2,2],beats:[1,1,1],sources:[0,1,2]},
  {takes:[10,1],beats:[1,1],sources:[0,1]},
  {takes:[2,1,3],beats:[1,1,2,1],sources:[0,1,2,2]},
  {takes:[3,1,4],beats:[1,2,1,1],sources:[0,0,1,2]},
]) test('ordered takes '+takes+' leave complete beats for later recordings',()=>{
  const data = input(takes,beats.map(seconds=>seconds*30));
  const plan = shotRhythm({...data,preserveOrder:true});
  assert.equal(plan.splits,0);
  assert.deepEqual(plan.windows.map(w=>w.src),sources.map(i=>data.media[i].src));
});

test('thousands of chronological beats and recordings need no per-pair table',()=>{
  const data = input(Array(9000).fill(15),Array(9000).fill(1));
  const plan = shotRhythm({...data,preserveOrder:true});
  assert.equal(plan.splits,0);
  assert.deepEqual(plan.windows.map(w=>w.src),data.media.map(item=>item.src));
});

for (const {takes,beats,sources} of [
  {takes:[4,5],beats:[3,2,2,2],sources:[1,0,1,0]},
  {takes:[1,2],beats:[1,1,1],sources:[1,0,1]},
]) test('alternating takes '+takes+' can start on the second recording to avoid repeats and splits',()=>{
  const data = input(takes,beats.map(seconds=>seconds*30));
  const plan = shotRhythm({...data,preserveOrder:false});
  assert.equal(plan.splits,0);
  assert.deepEqual(plan.windows.map(w=>w.src),sources.map(i=>data.media[i].src));
});

test('montage punch-ins fit inside long beats, after transitions and away from short shots',()=>{
  const options = example([30],[90,90,15]);
  options.reference.shots[1].transition = {type:'dissolve',dur:1};
  const {after} = localMatch({...options,match:{...montage,parts:['rhythm','transitions']}});
  assert.deepEqual(after.clips.map(c=>c.visuals),[undefined,
    [{kind:'punch',from:30,frames:46,auto:true}],undefined]);
  assert.deepEqual(checkEdit(after),[]);
});

test('silent montage inserts use fresh windows of unused recordings without changing shots or speech',()=>{
  const options = example([30,30,30,30,30],[90,90,90,90]);
  const screen = options.media[4];
  screen.src = 'raw/Screen recording.mov';
  screen.duration = 4.5;
  const match = {...montage,preserveOrder:true,ticks:true};
  const plain = localMatch({...options,match}).after;
  const {after} = localMatch({...options,match:{...match,parts:['overlays']}});
  const visuals = after.clips.flatMap(c=>c.visuals ?? []);
  assert.deepEqual(visuals,[
    {kind:'screen',src:screen.src,in:0,from:14,frames:62,auto:true},
    {kind:'screen',src:screen.src,in:62/30,from:14,frames:62,auto:true},
  ]);
  assert.deepEqual(after.clips.map(({id,visuals,...clip})=>clip),plain.clips.map(({id,...clip})=>clip));
  assert.deepEqual(after.sounds?.map(s=>s.clip),after.clips.slice(1).map(c=>c.id));
  assert.deepEqual(normalizeEdit(after).warnings,[]);
  const both = localMatch({...options,match:{...match,parts:['rhythm','overlays']}}).after;
  assert.deepEqual(both.clips.flatMap(c=>c.visuals?.map(v=>v.kind) ?? []),['screen','punch','screen']);
});

test('extra cuts inside a single long reference beat do not invent accents',()=>{
  const options = example([3,3],[180]);
  const {after} = localMatch({...options,match:{...montage,parts:['rhythm'],preserveOrder:true}});
  assert.equal(after.clips.length,2);
  assert.ok(after.clips.every(c=>!c.visuals));
});

for (const {takes,beats,used} of [
  {takes:[2,2,1,1],beats:[1,1,3],used:3},
  {takes:[2,3,1,3],beats:[1,1,4,1],used:4},
]) test('an unavoidable split uses only two takes for the long beat with '+takes,()=>{
  const data = input(takes,beats.map(seconds=>seconds*30));
  const plan = shotRhythm({...data,preserveOrder:true});
  assert.equal(plan.splits,1);
  assert.equal(plan.used,used);
});
