import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {collectDirection,directionTemplate,planDirection} from './eval/direction.ts';
import {makeClip,practiceStudy} from './eval/demo.ts';
import {reportFor} from './eval/report.ts';
import {readJson,writeJson} from './eval/study.ts';

function fixture(t:TestContext) {
  const dir=mkdtempSync(path.join(tmpdir(),'cue-direction-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const study=directionTemplate();
  const brief=study.briefs[0];
  brief.assets=['brand.txt'];
  brief.reference=undefined;
  brief.answers='Keep a blue outline';
  brief.storyboard='Hold on the shape';
  brief.reactions='Adjust the last movement';
  writeFileSync(path.join(dir,'brand.txt'),'private test asset');
  return {dir,study,brief};
}

test('direction schedule randomizes four conditions and shows only the agreed decisions at each stage',async t=>{
  const {dir,study,brief}=fixture(t);
  writeJson(path.join(dir,'direction.json'),study);
  const plan=await planDirection(dir);
  assert.equal(plan.trials.length,12);
  assert.equal(new Set(plan.trials.map(item=>item.id)).size,12);
  for (const [index,item] of plan.trials.entries()) {
    const task=path.join(dir,'sessions',String(index+1),'task.json');
    const text=readFileSync(task,'utf8');
    const card=readJson<Record<string,unknown>>(task);
    assert.equal(card.model,study.model);
    assert.equal(card.maxCalls,study.maxCalls);
    assert.equal(card.prompt,brief.prompt);
    assert.equal(text.includes(brief.answers),item.arm!=='quick');
    assert.equal(text.includes(brief.storyboard),['storyboard','ongoing'].includes(item.arm));
    assert.equal(text.includes(brief.reactions),item.arm==='ongoing');
    assert.doesNotMatch(text,/expected|editableFrames|heldOut|private test asset/);
  }
  await assert.rejects(planDirection(dir),/already/);
});

test('the plan refuses unrecorded creative answers and an invalid call budget',async t=>{
  const {dir,study,brief}=fixture(t);
  const file=path.join(dir,'direction.json');
  writeJson(file,{...study,maxCalls:0});
  await assert.rejects(planDirection(dir),/budget/);
  brief.answers=' ';
  writeFileSync(file,JSON.stringify(study));
  await assert.rejects(planDirection(dir),/answers/);
});

const record={matchedSetup:true,calls:3,creatorSeconds:90,interruptions:1,corrections:2,control:4,costUsd:null,failure:null};
test('a missing session, altered setup, unconfirmed attempt or extra call cannot count as success',async t=>{
  const {dir,study}=fixture(t);
  writeJson(path.join(dir,'direction.json'),study);
  await planDirection(dir);
  const first=path.join(dir,'sessions/1');
  await assert.rejects(collectDirection(dir),/Session 1/);
  for (const change of [{calls:7},{control:0},{costUsd:-1},{creatorSeconds:null},{interruptions:-1},{matchedSetup:false}]) {
    writeFileSync(path.join(first,'record.json'),JSON.stringify({...record,...change}));
    await assert.rejects(collectDirection(dir),/Session 1 /);
  }
  writeFileSync(path.join(first,'task.json'),'{}');
  await assert.rejects(collectDirection(dir),/assigned conditions/);
  writeFileSync(path.join(dir,'brand.txt'),'changed');
  await assert.rejects(collectDirection(dir),/changed/);
  assert.equal(existsSync(path.join(dir,'comparison')),false);
});

test('collector freezes measured copies, retains failed sessions and keeps unknown costs unknown',async t=>{
  const {dir,study,brief}=fixture(t);
  Object.assign(brief,practiceStudy().briefs[0]);
  brief.reference='reference.mp4';
  makeClip(path.join(dir,brief.reference),{});
  writeJson(path.join(dir,'direction.json'),study);
  const {trials}=await planDirection(dir);
  for (let i=0;i<trials.length;i++) {
    const folder=path.join(dir,'sessions',String(i+1));
    const entry=i===0 ? record : {...record,calls:0,control:null,failure:'Cancelled'};
    writeFileSync(path.join(folder,'record.json'),JSON.stringify(entry));
  }
  const first=path.join(dir,'sessions/1');
  makeClip(path.join(first,'initial.mp4'),{});
  await assert.rejects(collectDirection(dir),/revision.mp4/);
  assert.equal(existsSync(path.join(dir,'comparison')),false);
  makeClip(path.join(first,'revision.mp4'),{revision:true});
  const comparison=await collectDirection(dir);
  rmSync(first,{recursive:true});
  const output=reportFor(comparison);
  assert.equal(output.mode,'direction');
  assert.equal(output.runs.filter(r=>r.status==='failed').length,11);
  const complete=output.runs.find(r=>r.status==='complete')!;
  assert.equal(complete.initial?.metrics?.frames,210);
  assert.equal(complete.changes?.audioUnchanged,true);
  assert.equal(complete.rating,null);
  const observed=output.summary.find(s=>s.arm===trials[0].arm)!;
  assert.equal(observed.completed,1);
  assert.equal(observed.failed,2);
  assert.deepEqual(observed.direction,{creatorSeconds:90,calls:1,corrections:2,interruptions:1,control:4,costUsd:null});
  await assert.rejects(collectDirection(dir),/already/);
});
