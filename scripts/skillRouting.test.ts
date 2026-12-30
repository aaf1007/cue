import assert from 'node:assert/strict';
import test from 'node:test';
import type {InstalledSkill} from '../shared/skillLibrary.ts';
import {changeSpecialist, motionEngine, rankSkills, resolveSkills, selectSkills, validSkills, type SkillChoice} from '../shared/skillRouting.ts';

function skill(name: string, description: string): InstalledSkill {
  return {name, description, id:name, version:'1', enabled:true, source:'test', canRollback:false,
    instructions:'', files:[], tools:[], omitted:[], access:[]};
}
const film = skill('Cinematic', 'A film with strong visual contrasts');
const hook = skill('Audience retention', 'Make a strong opening hook');
const disabled = {...skill('Reel', 'An opening hook'), enabled:false};
const library = [film, hook, disabled];
const brief = 'Make me a cinematic reel with a strong hook.';

test('recognize a lead and a specialist from the brief, independent of install order', () => {
  for (const items of [library, [...library].reverse()]) {
    assert.deepEqual(rankSkills(items, brief).map(r => [r.name, r.role]),
      [['Cinematic','lead'], ['Audience retention','specialist']]);
  }
  assert.deepEqual(rankSkills(library, 'Make a video from my footage'), []);
  assert.deepEqual(rankSkills(library, 'Trim my first shot'), []);
  assert.equal(rankSkills(library, '$audience-retention '+brief)[0].name, hook.name);
});

test('manual direction, explicit specialist overrides and the built-in fallback', () => {
  const choice = changeSpecialist({lead:hook.id}, film.id, false);
  assert.deepEqual(rankSkills(library, brief, choice).map(r => r.name), [hook.name]);
  assert.equal(rankSkills(library, brief, changeSpecialist(choice,film.id,true))[1].role, 'specialist');
  assert.equal(rankSkills(library, '', {lead:null,include:[hook.id]})[0].role, 'specialist');
  assert.equal(rankSkills(library, brief, {lead:disabled.id}).some(r => r.role === 'lead'), false);
  assert.deepEqual(rankSkills(library, '', {lead:disabled.id}), []);
});

test('validate the selected versions again against the installed library', () => {
  const selected = selectSkills(library, brief, {});
  assert.ok(validSkills(selected));
  assert.equal(resolveSkills(library, brief, selected)?.length, 2);
  for (const changed of [[film], [film,{...hook,enabled:false}], [film,{...hook,version:'2'}]]) {
    assert.equal(resolveSkills(changed, brief, selected), null);
  }
  for (const invalid of [null, {...selected,instructions:'fake'}, {...selected,choice:{tools:['shell']}},
    {...selected,versions:[{...selected.versions[0],instructions:'fake'}]}, {...selected,choice:{include:'string'}}]) {
    assert.equal(validSkills(invalid), false);
  }
});

test('a product demo request can suggest an installed launch skill with a manual override',()=>{
  const launch = skill('launch-video','Product introductions');
  const demo = 'Recreate the Dusk demo for Cue';
  assert.equal(rankSkills([launch],demo)[0].role,'lead');
  assert.deepEqual(rankSkills([launch],demo,{exclude:[launch.id]}),[]);
  assert.deepEqual(rankSkills([launch],'Do not remake a demo for Foo.'),[]);
  assert.deepEqual(rankSkills([launch],'Keep the demo for later.'),[]);
  assert.deepEqual(rankSkills([launch],'Recreate the demo for Foo in one continuous shot.'),[]);
  assert.deepEqual(rankSkills([{...launch,enabled:false}],demo),[]);
});

test('chat and the renderer agree on one lead, with guide-only and specialist choices respected',()=>{
  const engine:InstalledSkill['engine']={id:'draw',version:'1.0.0',api:1,operation:'render-shot',permissions:[],digest:'a'.repeat(64)};
  const hybrid={...film,engine,instructions:'Hold the last frame.'};
  const only={...skill('Stencil','Stencil drawing'),engine};
  const list=[hook,hybrid,only];
  const cases:[string,SkillChoice,InstalledSkill|undefined][]=[
    [brief,{},hybrid],['Draw a stencil',{},only],['Draw a stencil',{lead:film.id},hybrid],
    [brief,{lead:only.id},only],[brief,{lead:null},undefined],[brief,{lead:hook.id},undefined],
    [brief,{include:[film.id]},undefined],['Draw a stencil',{exclude:[only.id]},undefined],
    ['Draw a stencil',{lead:'missing'},undefined],
  ];
  for (const [message,choice,expected] of cases) assert.deepEqual(motionEngine(list,message,choice),expected);
  assert.equal(motionEngine([{...only,enabled:false}],'Draw a stencil',{}),undefined);
  assert.deepEqual(selectSkills(list,'Draw a stencil',{lead:only.id}).versions,[]);
  assert.equal(rankSkills(list,brief,{lead:only.id},{renderer:'motion'})[0]?.id,only.id);
});
