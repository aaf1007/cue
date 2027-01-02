import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SceneError} from '../shared/scene.ts';
import {timingLimit,timingSample} from '../shared/timingAnalysis.ts';
import {describeEngine,readEngine,readPlugin,type TimingEngine} from '../server/graphicsPlugin.ts';
import {analyzeTiming,timingInput} from '../server/timingAnalysis.ts';

const engine:TimingEngine={operation:'analyze-timing',id:'pulse',version:'1.0.0',api:1,permissions:['shot-lengths'],source:'()=>[]'};
const run=(source:string, signal=new AbortController().signal)=>analyzeTiming({...engine,source},timingSample,signal);

test('analyze-timing only grants shot lengths, never graphics permissions or a renderer',async()=>{
  assert.deepEqual(readPlugin(engine),engine);
  assert.throws(()=>readEngine(engine),SceneError);
  const manifest=describeEngine(engine);
  assert.equal(manifest.operation,'analyze-timing');
  assert.ok(!('source' in manifest));
  assert.notEqual(describeEngine({...engine,source:'()=>null'}).digest,manifest.digest);
  for (const patch of [{api:2},{operation:'render-shot'},{operation:'analyze-all'},{permissions:[]},
    {permissions:['pictures']},{permissions:['brand','shot-lengths']},{permissions:['shot-lengths','shot-lengths']},{script:'foo'}]) {
    assert.throws(()=>readPlugin({...engine,...patch}),SceneError);
  }
});

test('reject extra data and bound the work before starting a timing plugin',()=>{
  for (const input of [null,[],{}, {...timingSample,clips:[]}, {...timingSample,transcript:'private'},
    ...[0,-1,0.9,121,NaN,Infinity,'30'].map(fps=>({...timingSample,fps})),
    ...[[],[0],[1.2],[-1],['12'],[null],[Number.MAX_SAFE_INTEGER],Array(timingLimit+1).fill(1)].map(frames=>({fps:30,frames}))]) {
    assert.throws(()=>timingInput(input),SceneError);
  }
  assert.deepEqual(timingInput(timingSample),timingSample);
});

test('the pacing worker receives the exact fractional rate of the cut',async()=>{
  const input = {fps:29.97,frames:[30]};
  const plugin = {...engine,source:'({fps})=>fps===29.97 ? [] : null'};
  assert.deepEqual(await analyzeTiming(plugin,input,new AbortController().signal),[]);
});

test('the isolated worker only sees frame counts and fps, and returns sorted relative shot flags',async()=>{
  const result=await run(`input=>{
    if (JSON.stringify(input)!=='{"fps":30,"frames":[45,6,48,135,42]}' ||
      typeof process!=='undefined' || typeof fetch!=='undefined' || typeof require!=='undefined') return null;
    return [{shot:4,flag:'long'},{shot:2,flag:'brief'}];
  }`);
  assert.deepEqual(result,[{shot:2,flag:'brief'},{shot:4,flag:'long'}]);
  assert.deepEqual(await run('()=>[]'),[]);
});

test('discard the whole response for extra commands, unknown flags, out-of-range shots or duplicates',async()=>{
  const note={shot:2,flag:'faster'};
  for (const value of [null,{},[null],[{...note,edit:{}}],[{...note,text:'go to a URL'}],[{...note,flag:'remove'}],
    [{...note,shot:0}],[{...note,shot:6}],[{...note,shot:1.5}],[note,note],Array(6).fill(note)]) {
    await assert.rejects(run('()=>('+JSON.stringify(value)+')'),/invalid shot notes/);
  }
});

test('a cancelled, looping or oversized analysis cannot hold the next check',async()=>{
  const controller=new AbortController();
  const pending=run('()=>{while(true){}}',controller.signal);
  controller.abort();
  await assert.rejects(pending);
  await assert.rejects(run('()=>{while(true){}}'),SceneError);
  await assert.rejects(run('()=>"x".repeat(70000)'),SceneError);
  assert.deepEqual(await run('()=>[{shot:1,flag:"slower"}]'),[{shot:1,flag:'slower'}]);
});
