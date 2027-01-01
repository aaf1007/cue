import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nextRun, speakers, validTeam, type TeamSettings} from '../src/desktop/teamPlan.ts';

const team:TeamSettings={name:'Launch',notes:'',bots:['Kit','Rex','Luna'].map(name=>({
  name,instructions:'Make a suggestion',model:'gpt-6-luna',
}))};

test('mentions pick a finite ordered group once and an unknown bot never broadcasts',()=>{
  const names=(brief:string)=>speakers(team,brief).map(bot=>bot.name);
  assert.deepEqual(names('Write an opening'),['Kit','Rex','Luna']);
  assert.deepEqual(names('Ask @rex, then @Kit and @Rex!'),['Rex','Kit']);
  assert.deepEqual(names('@Kit and hello@example.com'),['Kit']);
  assert.deepEqual(names('@everyone'),names('New brief'));
  for (const text of ['@nobody','@','@Kit @Kitty','@Kit @everyone','@ö','@Kit-too-long']) {
    assert.throws(()=>names(text));
  }
});

test('only distinct members with explicit model choices and valid limits can join a team',()=>{
  assert.equal(validTeam(team),true);
  for(const change of [
    {bots:[]},{bots:[...team.bots,{...team.bots[0],name:'kit'}]},
    {bots:[{...team.bots[0],model:'not-here'}]},{bots:[{...team.bots[0],name:'everyone'}]},
    {budget:0},{budget:1.5},{schedule:true},{name:' '},
  ]) assert.equal(validTeam({...team,...change}),false);
});

test('daily and weekly local schedules skip old slots without replaying a backlog',()=>{
  const at=(day:number,hour:number)=>new Date(2027,0,day,hour,0,0).getTime();
  assert.equal(nextRun({day:'daily',time:'09:00'},at(3,8)),at(3,9));
  assert.equal(nextRun({day:'daily',time:'09:00'},at(3,9)),at(4,9));
  assert.equal(nextRun({day:1,time:'09:00'},at(4,9)),at(11,9));
  assert.equal(nextRun({day:1,time:'09:00'},at(8,16)),at(11,9));
  assert.throws(()=>nextRun({day:8,time:'24:00'},at(3,1)));
});
