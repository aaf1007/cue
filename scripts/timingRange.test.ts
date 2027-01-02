import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit,type MediaInfo,type Clip} from '../shared/types.ts';
import {timingLimit} from '../shared/timingAnalysis.ts';
import {runTimingCheck,timingCut,timingRange} from '../src/desktop/timingRange.ts';
import type {InstalledSkill} from '../shared/skillLibrary.ts';
import type {EditorSnapshot} from '../src/desktop/VideoWorkspace.tsx';

const camera:MediaInfo={src:'raw/private.mp4',width:640,height:480,duration:200,rotation:0,hdr:false,thumb:null,proxy:null};
const overlay={...camera,src:'raw/screen.mp4'};
const first:Clip={id:'intro',src:camera.src,in:53,out:55,speed:2};
const second:Clip={...first,id:'ending',out:56};
const plain:EditorSnapshot={project:'private',edit:{...emptyEdit(),clips:[first,second]},media:[camera,overlay],savedRules:[]};

test('review uses playback duration only, and shot indices still jump to the right frame',()=>{
  const cut=timingCut(plain);
  assert.deepEqual(cut.shots,[{from:0,len:30,protected:false},{from:30,len:45,protected:false}]);
  assert.deepEqual(timingRange(cut,2,2),{input:{fps:30,frames:[45]}});
  assert.deepEqual(timingRange(cut,1,2),{input:{fps:30,frames:[30,45]}});
  assert.doesNotMatch(JSON.stringify(cut),/private|screen|intro|ending|53/);
  for (const [start,end] of [[0,1],[1,NaN],[1,3],[2,1],[1.5,2]]) assert.ok(timingRange(cut,start,end).problem);
  const long=timingCut({...plain,edit:{...plain.edit,clips:Array(timingLimit+1).fill(first)}});
  assert.ok(timingRange(long,1,timingLimit+1).problem);
  assert.ok(timingRange(long,2,timingLimit+1).input);
});

test('withhold unknown, missing, masked and protected recordings including a silent insert',()=>{
  for (const snapshot of [{...plain,savedRules:undefined},{...plain,media:[]},{...plain,media:[{...camera,protected:true}]},
    {...plain,edit:{...plain.edit,clips:[{...first,blur:[{x:.2,y:.4,w:.2,h:.12}]}]}}]) {
    assert.ok(timingRange(timingCut(snapshot),1,1).problem);
  }
  const insert:Clip={...second,visuals:[{kind:'broll',src:overlay.src,in:3,from:0,frames:10}]};
  const edit={...plain.edit,clips:[first,insert]};
  const cut=timingCut({...plain,edit,media:[camera,{...overlay,protected:true}]});
  assert.match(timingRange(cut,1,2).problem!,/protected/);
  assert.deepEqual(timingRange(cut,1,1),{input:{fps:30,frames:[30]}});
  assert.equal(timingCut({...plain,edit}).shots.length,2);
});

test('motion-only cuts use chronological scene lengths, excluding ambiguous overlapping scenes',()=>{
  const scene={version:1 as const,id:'a',from:0,frames:9,name:'Confidential',locked:true,layers:[]};
  const edit={...emptyEdit(),fps:60,scenes:[{...scene,id:'b',from:9,frames:17},scene]};
  const cut=timingCut({...plain,edit});
  assert.deepEqual(timingRange(cut,1,2),{input:{fps:60,frames:[9,17]}});
  assert.equal(cut.shots[1].from,9);
  assert.doesNotMatch(JSON.stringify(cut),/Confidential|locked/);
  edit.scenes[0].from=8;
  assert.match(timingRange(timingCut({...plain,edit}),1,2).problem!,/overlap/);
});

const tool:InstalledSkill={id:'pulse',version:'b',engine:{api:1,id:'tick',operation:'analyze-timing',
  permissions:['shot-lengths'],digest:'a',version:'1.0.0'},enabled:true,canRollback:false,
  name:'Private name',description:'private',source:'private',instructions:'private',files:[],tools:[],access:[],omitted:[]};
const input={fps:30,frames:[45]};
test('the local review gets only the selection and pin, the worker request gets only approval',async t=>{
  const calls:unknown[]=[];
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    calls.push([url,JSON.parse(String(init.body))]);
    return Response.json(calls.length===1 ? {token:'ok',input} : []);
  });
  const result=await runTimingCheck(tool,{...input,...{title:'private'}},new AbortController().signal,()=>true);
  assert.deepEqual(result,[]);
  assert.deepEqual(calls,[
    ['/api/desktop/skills/timing/review',{id:'pulse',version:'b',engineDigest:'a',input}],
    ['/api/desktop/skills/timing/run',{token:'ok',approve:true}],
  ]);
});

for (const reason of ['changed range','stale preview','stale result','stopped']) {
  test(reason+' cannot deliver timing notes',async t=>{
    const control=new AbortController();
    let live=true;
    let count=0;
    t.mock.method(globalThis,'fetch',async()=>{
      count++;
      if (count===2) {live=false;return Response.json([{shot:1,flag:'brief'}]);}
      if (reason==='stopped') control.abort();
      if (reason==='stale preview') live=false;
      return Response.json({token:'ok',input:reason==='changed range'?{...input,frames:[46]}:input});
    });
    await assert.rejects(runTimingCheck(tool,input,control.signal,()=>live),/changed|aborted/i);
    assert.equal(count,reason==='stale result'?2:1);
  });
}
