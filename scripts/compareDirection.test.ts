import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {directionTemplate,planDirection} from './eval/direction.ts';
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
