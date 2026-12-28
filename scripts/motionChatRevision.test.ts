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

for (const [message,expected] of [
  ['Keep shot two as it is and change this shot’s background to blue',5],
  ['Keep shot two as it is and change shot five’s background to blue',5],
  ['Keep shot one. Change shot thirteen’s background to blue.',13],
  ['Change shot thirteen’s background to blue',13],
  ['Make the thirteenth shot red.',13],
  ['Make the 14th scene blue.',14],
  ['Leave shot 1 intact and make shot twenty-seven blue.',27],
  ['Recolor the twenty-seventh shot.',27],
  ['Keep shot five as is and make this shot red.',null],
  ["Don't change the fifth scene. Make this shot blue.",null],
  ['Change shot 3 and shot 4 to purple.',null],
  ['Recolor shots two and three.',null],
  ['Recolor shot 2-5.',null],
  ['Make shot 2 and 5 green.',null],
  ['Change shot one hundred and one to red.',null],
  ['Make shot ninety blue.',null],
] as const) test('scope conversational revisions · '+message,()=>{
  const {after,first,brief} = start();
  const edit = {...after,scenes:Array.from({length:30},(_,i)=>({...first,id:'s'+(i+1),from:i*first.frames}))};
  const target = () => revisionBrief(brief,{edit,message,selection:{scene:'s5'},advice:false}).target?.scene;
  if (expected===null) assert.throws(target,/keep that shot|unique shot/);
  else assert.equal(target(),'s'+expected);
});
