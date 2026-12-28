import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {localFilm} from '../server/motionFilm.ts';
import {motionChoices,tryMotionChoice} from '../src/desktop/motionChoices.ts';
import {revisionBrief,reviseDraft} from '../src/desktop/motionRevision.ts';

function start() {
  const edit = emptyEdit();
  const brief = defaultMotion('Make a launch film for Cue.');
  const raw = localFilm({edit,brief});
  const choices = motionChoices(edit,raw,brief);
  const first = raw.after.scenes![0];
  const after = tryMotionChoice(tryMotionChoice(raw.after,choices[0],'B'),choices[1],'B');
  const draft = {...raw,after,original:raw.after,choices,previewId:'first'};
  const revise = (message:string) => {
    const next = revisionBrief(brief,{edit:after,selection:{scene:first.id,layer:'mark'},message,advice:false});
    const request = {project:'test',base:'base',brief:next,motionPreview:draft.previewId};
    const result = {...localFilm({edit:raw.after,brief:next}),previewId:'second'};
    return {request,result};
  };
  return {draft,revise,first,after,brief};
}

for (const index of [0,1]) test('keep opening, sound and neighboring shots when revising shot '+(index+1),()=>{
  const {draft,revise,after} = start();
  const {request,result} = revise('Make shot '+(index+1)+' background #082327.');
  const next = reviseDraft(draft,result,request);
  assert.equal(next.previewId,'second');
  assert.equal(next.request,request);
  assert.equal(next.original,result.after);
  assert.equal(next.after.sounds,after.sounds);
  assert.equal(next.origins,draft.origins);
  assert.deepEqual(next.after.scenes,after.scenes!.map((s,i)=>i===index ? {...s,background:'#082327'} : s));
  assert.throws(()=>reviseDraft(next,result,request),/overwrite/);
});

test('an unrelated layer change preserves local visibility and an adjusted position',()=>{
  const {draft,revise,after} = start();
  const first = after.scenes![0];
  const {request,result} = revise('Make the mark #af40ff.');
  const layers = first.layers.map(layer=>layer.id==='mark' ? {...layer,x:400} : layer);
  const local = {...after,scenes:[{...first,layers},...after.scenes!.slice(1)]};
  const updated = reviseDraft({...draft,after:local},result,request);
  const mark = updated.after.scenes![0].layers.find(l=>l.id==='mark');
  assert.equal(mark?.x,400);
  assert.equal(mark?.fill,'#af40ff');
  assert.deepEqual(updated.after.scenes![0].layers.filter(l=>!l.hidden).map(l=>l.id),['mark']);
});

test('local locks and conflicting manual work survive a stale revision',()=>{
  const {draft,revise,first,after,brief} = start();
  const {request,result} = revise('Make the background #00ddbb.');
  const selection = {scene:first.id};
  const locked = {...after,scenes:[{...after.scenes![0],locked:true},...after.scenes!.slice(1)]};
  const prompt = {edit:locked,selection,message:'Why this one?'};
  assert.deepEqual(revisionBrief(brief,{...prompt,advice:true}).target,selection);
  assert.throws(()=>revisionBrief(brief,{...prompt,advice:false}),/Unlock/);
  assert.throws(()=>reviseDraft({...draft,after:locked},result,request),/Unlock/);
  const local = {...after,scenes:[{...first,background:'#663300'},...after.scenes!.slice(1)]};
  assert.throws(()=>reviseDraft({...draft,after:local},result,request),/overwrite/);
  assert.throws(()=>revise('Make shot 999 blue.'),/unique shot/);
});
