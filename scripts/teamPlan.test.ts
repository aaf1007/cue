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
  assert.deepEqual(names('For “@Kit” only'),['Kit']);
  assert.deepEqual(names('An opening—@Rex/@Kit'),['Rex','Kit']);
  assert.deepEqual(names('Send to [@luna] and a.b+work@example.com'),['Luna']);
  assert.deepEqual(names('@everyone'),names('New brief'));
  for (const text of ['@nobody','@','@Kit @Kitty','@Kit @everyone','@ö','@Kit-too-long','[@nobody]','@Kitø']) {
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

test('daily wall times survive both clock changes without running the repeated hour twice',()=>{
  const tz=process.env.TZ;
  process.env.TZ='America/New_York';
  try {
    const at=(month:number,day:number,hour:number)=>new Date(2027,month-1,day,hour,30).getTime();
    const spring={day:'daily',time:'02:30'} as const;
    const autumn={day:'daily',time:'01:30'} as const;
    assert.equal(nextRun(spring,at(3,13,2)),at(3,14,3));
    assert.equal(nextRun(spring,at(3,14,3)),at(3,15,2));
    assert.equal(nextRun(autumn,at(11,6,1)),at(11,7,1));
    assert.equal(nextRun(autumn,at(11,7,1)),at(11,8,1));
  } finally {
    if (tz===undefined) delete process.env.TZ;
    else process.env.TZ=tz;
  }
});
