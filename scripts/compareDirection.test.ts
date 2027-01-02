import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {collectDirection,directionTemplate,planDirection} from './eval/direction.ts';
import {makeClip,practiceStudy} from './eval/demo.ts';
import {remeasure,reportFor} from './eval/report.ts';
import {importScores,makeReview} from './eval/review.ts';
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

  const folder=path.join(comparison,'runs',complete.id);
  const original=path.join(folder,'initial.mp4');
  const revision=path.join(folder,'revision.mp4');
  const saved=readFileSync(revision);
  copyFileSync(original,revision);
  await assert.rejects(remeasure(comparison),/changed.*revision.mp4/);
  await assert.rejects(makeReview(comparison),/changed.*revision.mp4/);
  assert.equal(existsSync(path.join(comparison,'review')),false);
  assert.deepEqual(reportFor(comparison),output);
  writeFileSync(revision,saved);
  await remeasure(comparison);
  assert.equal((await makeReview(comparison)).length,study.reviewers);

  const result=path.join(folder,'result.json');
  writeFileSync(result,JSON.stringify({...complete,run:99}));
  assert.throws(()=>reportFor(comparison),/assignment/);
});

test('blind direction results separate preference, brand, reference and originality and split ties',async t=>{
  const {dir,study,brief}=fixture(t);
  Object.assign(brief,practiceStudy().briefs[0]);
  writeJson(path.join(dir,'direction.json'),study);
  const {trials}=await planDirection(dir);
  makeClip(path.join(dir,'initial.mp4'),{});
  makeClip(path.join(dir,'revision.mp4'),{revision:true});
  for (const [i,trial] of trials.entries()) {
    const folder=path.join(dir,'sessions',String(i+1));
    if (trial.run===1) {
      for (const file of ['initial.mp4','revision.mp4']) copyFileSync(path.join(dir,file),path.join(folder,file));
    }
    const entry=trial.run===1 ? record : {...record,failure:'Private failure detail'};
    writeFileSync(path.join(folder,'record.json'),JSON.stringify(entry));
  }
  const comparison=await collectDirection(dir);
  const pages=await makeReview(comparison);
  const results=reportFor(comparison).runs.filter(r=>r.status==='complete');
  for (const page of pages) {
    const html=readFileSync(page,'utf8');
    assert.doesNotMatch(html,/Private failure|creatorSeconds|blue outline|Hold on the shape|last movement|guided|storyboard|ongoing|quick|sessions|heldOut/i);
    assert.match(html,/Reference match/);
    assert.match(html,/Brand specificity/);
    assert.match(html,/Preference/);
  }
  const {tickets}=readJson<{tickets:string[]}>(path.join(comparison,'review/panel.json'));
  const files=tickets.map((ticket,i)=>{
    const file=path.join(dir,i+'.json');
    const ratings=Object.fromEntries(results.map(r=>[r.id,{quality:3,adherence:3,originality:2,motion:4,fidelity:5,editability:3,
      brand:4,preference:r.arm==='ongoing' || (i===0 && r.arm==='guided') ? 5 : 1}]));
    writeJson(file,{ticket,ratings});
    return file;
  });
  const bad=path.join(dir,'missing.json');
  const incomplete=JSON.parse(readFileSync(files[0],'utf8'));
  delete incomplete.ratings[results[0].id].preference;
  writeJson(bad,incomplete);
  assert.throws(()=>importScores(comparison,[bad]),/score/);
  importScores(comparison,files.slice(0,2));
  assert.equal(reportFor(comparison).summary[0].blind,undefined);
  importScores(comparison,files.slice(2));
  const rows=reportFor(comparison).summary;
  assert.deepEqual(rows.find(r=>r.arm==='ongoing')!.blind,
    {referenceMatch:5,originality:2,brand:4,preference:5,firstChoiceShare:2.5/3,ballots:3});
  assert.equal(rows.find(r=>r.arm==='guided')!.blind?.firstChoiceShare,.5/3);
  assert.equal(rows.find(r=>r.arm==='quick')!.blind?.firstChoiceShare,0);
});

test('identical prompts route reviewers to the right approved material without exposing private labels',async t=>{
  const {dir,study,brief}=fixture(t);
  Object.assign(brief,practiceStudy().briefs[0],{id:'hidden-first',reference:'private-first.mp4'});
  study.briefs.push({...brief,id:'hidden-second',reference:'private-second.mp4',heldOut:true});
  makeClip(path.join(dir,'private-first.mp4'),{});
  makeClip(path.join(dir,'private-second.mp4'),{moveMark:true});
  writeJson(path.join(dir,'direction.json'),study);
  const {trials}=await planDirection(dir);
  for (const [i,trial] of trials.entries()) {
    const folder=path.join(dir,'sessions',String(i+1));
    const complete=trial.run===1 && trial.arm==='quick';
    if (complete) {
      for (const file of ['initial.mp4','revision.mp4']) copyFileSync(path.join(dir,'private-first.mp4'),path.join(folder,file));
    }
    writeFileSync(path.join(folder,'record.json'),JSON.stringify(complete ? record : {...record,failure:'Stopped'}));
  }
  const comparison=await collectDirection(dir);
  const pages=await makeReview(comparison);
  const {materialSets}=readJson<{materialSets:Record<string,number>}>(path.join(comparison,'review/panel.json'));
  assert.deepEqual(Object.values(materialSets).sort(),[1,2]);
  const results=reportFor(comparison).runs.filter(r=>r.status==='complete');
  assert.equal(results.length,2);
  for (const file of pages) {
    const html=readFileSync(file,'utf8');
    assert.doesNotMatch(html,/private-first|hidden-first|private-second|hidden-second|heldOut/);
    for (const {brief:key,id} of results) {
      assert.ok(html.includes(JSON.stringify({id,prompt:brief.prompt,revision:brief.revision,materialSet:materialSets[key]})));
    }
  }
});
