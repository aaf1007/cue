import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import type {EnginePin, MotionScene, ShotRendering} from '../shared/scene.ts';
import type {DrawingSkill} from '../shared/skillRouting.ts';
import {rendererCommand, rendererDecision, rendererTarget, withShotKit} from '../src/desktop/rendererChat.ts';

const pin:EnginePin={id:'print',version:'1.0.0',digest:'c'.repeat(64),skill:'acme',pin:'a'.repeat(40)};
const skill:DrawingSkill={id:pin.skill,name:'Acme',version:pin.pin,description:'Posters',
  engine:{api:1,id:pin.id,version:pin.version,digest:pin.digest,permissions:[],operation:'render-shot'},
  enabled:true,canRollback:false,files:[],access:[],omitted:[],tools:[],instructions:'',source:'fixture'};
const shot:MotionScene={version:1,id:'a',name:'Intro',from:0,frames:15,layers:[{type:'circle',id:'sun',r:20}]};
const edit={...emptyEdit(),scenes:[{...shot,id:'b',from:15},shot]};
const automatic:ShotRendering={by:'cue',candidate:pin,mode:'auto',index:0,count:2};
const pinned:ShotRendering={...automatic,by:pin,preference:pin};

test('renderer commands use timeline order and whole shots, even when a different layer is selected',()=>{
  for (const [message,action,scene] of [
    ['Use the skill’s version for the opening.','skill','a'],["Try Cue's version on the last shot",'cue','b'],
    ['Please switch shot 2 back to Auto','auto','b'],['Regenerate the opening','regenerate','a'],
    ['Reset the first scene to auto.','auto','a'],['Use the skill for this shot','skill','b'],
    ['Switch the opening to Cue’s version.','cue','a'],['Use the skill for the intro instead','skill','a'],
  ]) {
    const command=rendererCommand(message)!;
    assert.equal(command.action,action,message);
    assert.equal(rendererTarget(edit,command,{scene:'b',layer:message.endsWith('this shot') ? undefined : 'sun'}).id,scene);
  }
  for (const phrase of ['Regenerate shot 9','Use Cue for the middle shot','Use the skill for shots 1 and 2','Redo opening shot 1 and 2']) {
    assert.throws(()=>rendererTarget(edit,rendererCommand(phrase)!,{scene:'b'}),/shot/i);
  }
  assert.throws(()=>rendererTarget(edit,rendererCommand('Regenerate this shot')!,{scene:'a',layer:'sun'}),/whole/i);
  assert.throws(()=>rendererTarget({...edit,scenes:[{...shot,locked:true}]},rendererCommand('Redo the first shot')!),/unlock/i);
});

test('short replies use the selected whole shot and still respect a selected layer',()=>{
  for (const [message,action] of [
    ['Regenerate just this shot','regenerate'],['Redo only the selected scene','regenerate'],['Redraw it','regenerate'],
    ['Switch back to Auto','auto'],['Reset to auto','auto'],['Use Cue instead','cue'],['Switch to the skill’s engine','skill'],
  ]) {
    const command=rendererCommand(message);
    assert.equal(command?.action,action,message);
    assert.equal(rendererTarget(edit,command!,{scene:'b'}).id,'b');
    assert.throws(()=>rendererTarget(edit,command!,{scene:'b',layer:'sun'}),/whole/i);
  }
});

test('questions, local changes and compound instructions stay on the normal chat path',()=>{
  for (const message of ['Why use the skill for shot 1?', 'Use the skill for a brighter blue',
    'Keep the motion, change the background to blue.', 'Do not use Cue for this shot',
    'Use Cue for shot 1 and recolor the text', 'Regenerate the title layer', 'Make a launch movie',
    'Switch the background to Cue', 'Switch to Auto?', 'Use the skill for the opening and ending', 'Redo it in another style']) {
    assert.equal(rendererCommand(message),undefined,message);
  }
});

test('only an explicit choice replaces a pin, and missing versions ask before substitution',()=>{
  for (const library of [[],[{...skill,enabled:false}],[{...skill,version:'d'.repeat(40)}],
    [{...skill,engine:{...skill.engine,digest:'b'.repeat(64)}}]]) {
    for (const rendering of [pinned,{...pinned,by:'cue' as const}]) {
      assert.deepEqual(rendererDecision({rendering,library,action:'regenerate'}),{kind:'missing',pin});
    }
  }
  const library=[skill];
  const route=(action:'skill'|'regenerate'|'auto'|'cue',rendering:ShotRendering)=>
    rendererDecision({rendering,library,action});
  assert.deepEqual(route('skill',automatic),{kind:'engine',skill,override:true});
  assert.deepEqual(route('regenerate',pinned),{kind:'engine',skill});
  assert.deepEqual(route('regenerate',{...pinned,by:'cue'}),{kind:'engine',skill});
  assert.deepEqual(route('skill',{...automatic,by:pin}),{kind:'local',action:'pin'});
  assert.deepEqual(route('auto',pinned),{kind:'local',action:'auto'});
  assert.deepEqual(route('cue',pinned),{kind:'local',action:'cue'});
  assert.deepEqual(route('regenerate',{...pinned,preference:'cue',by:'cue'}),{kind:'local',action:'redraw'});
  assert.throws(()=>rendererDecision({rendering:automatic,library:[],action:'skill'}),/skill/i);
});

test('shot input review respects kit edits, clears an old logo and rejects a change of preview pictures',()=>{
  const brief={...defaultMotion('Redraw'),brand:'Other',logo:'old.png',pictures:['other.png']};
  const rendering={...pinned,kit:{brand:'Acorn',copy:'First',accent:'#336699',pictures:['first.png']}};
  const restored=withShotKit(brief,{rendering});
  assert.equal(restored.brand,'Acorn');
  assert.equal(restored.logo,undefined);
  assert.deepEqual(restored.pictures,['first.png']);
  const edited=withShotKit(brief,{rendering,edits:{brand:'Hazel',copy:'',pictures:[],logo:undefined}});
  assert.deepEqual([edited.brand,edited.copy,edited.accent,edited.logo,edited.pictures],['Hazel','','#336699',undefined,[]]);
  assert.throws(()=>withShotKit(brief,{rendering,preview:brief}),/different pictures/);
  const second=withShotKit(brief,{rendering:{...pinned,kit:{...rendering.kit,brand:'Second'}},preview:restored});
  assert.equal(second.brand,'Second');
  assert.equal(brief.brand,'Other');
});

test('Auto follows the original shot decision after a different version was kept',()=>{
  for (const [by,automatic,expected] of [[pin,'cue',{kind:'local',action:'redraw'}],['cue',pin,{kind:'engine',skill}]] as const) {
    const rendering:ShotRendering={index:0,count:1,mode:'auto',by,automatic};
    assert.deepEqual(rendererDecision({action:'regenerate',rendering,library:[skill]}),expected);
  }
});

test('a manual guide-only or missing lead cannot borrow another installed engine',()=>{
  const guides={...skill,id:'light',name:'Sunlight',instructions:'Keep it soft.',engine:undefined};
  const library=[guides,skill];
  for (const lead of [guides.id,'removed',null]) {
    assert.throws(()=>rendererDecision({action:'skill',rendering:automatic,library,lead}),/guidance only|choose/i);
  }
  assert.deepEqual(rendererDecision({action:'skill',rendering:automatic,library,lead:skill.id}),
    {kind:'engine',skill,override:true});
  assert.deepEqual(rendererDecision({action:'regenerate',rendering:pinned,library,lead:guides.id}),{kind:'engine',skill});
});
