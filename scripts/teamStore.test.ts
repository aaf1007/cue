import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TeamStore,type Round} from '../src/desktop/teamStore.ts';
import type {TeamSettings,Routine} from '../src/desktop/teamPlan.ts';

const lead={name:'Kit',instructions:'Lead',model:'gpt-6-luna'} as const;
const profile:TeamSettings={name:'Reels',bots:[lead],notes:'For climbers'};
const plan:Routine={time:'09:00',day:'daily',brief:'List three hooks',output:'chat'};
const invite={name:'Asha',instructions:'Review openings'};
function memory() {
  let data:string|null=null;
  return {getItem:()=>data,setItem:(_:string,next:string)=>{data=next;}};
}

test('an invitation has no power until reviewed, never replays, and changes invalidate schedules',()=>{
  const disk=memory();
  const book=new TeamStore(disk);
  const id=book.create(profile);
  book.schedule(id,plan,1000);
  const round:Round={id:crypto.randomUUID(),started:10,assignment:{brief:'Add a reviewer',output:'chat'},
    lines:[{name:'Kit',model:lead.model,text:'Would you like to add Asha?',invite}],done:true};
  book.change(id,room=>({...room,rounds:[round]}));
  assert.deepEqual(new TeamStore(disk).room(id).settings,profile);
  const bot={...invite,model:'gpt-6.3-astra'} as const;
  book.decide(id,round.id,0,bot);
  const fresh=new TeamStore(disk).room(id);
  assert.deepEqual(fresh.settings.bots,[lead,bot]);
  assert.equal(fresh.routine,undefined);
  assert.equal(fresh.rounds[0].lines[0].decision,'joined');
  assert.throws(()=>book.decide(id,round.id,0,bot));
  assert.throws(()=>book.edit(id,{...profile,bots:[bot,bot]}));
});

test('declining a suggestion does not change members or an approved routine',()=>{
  const book=new TeamStore(memory());
  const id=book.create(profile);
  book.schedule(id,plan,1000);
  const round:Round={id:crypto.randomUUID(),started:10,assignment:{brief:'Help',output:'chat'},
    lines:[{name:lead.name,model:lead.model,text:'Can we bring in another?',invite}],done:true};
  book.change(id,room=>({...room,rounds:[round]}));
  book.decide(id,round.id,0);
  assert.equal(book.room(id).rounds[0].lines[0].decision,'declined');
  assert.ok(book.room(id).routine);
  book.edit(id,{...profile,notes:'Different context'});
  assert.equal(book.room(id).routine,undefined);
});

test('stale windows, corrupt preferences and storage failures cannot silently arm work or erase teams',()=>{
  const disk=memory();
  const first=new TeamStore(disk), stale=new TeamStore(disk);
  const id=first.create(profile);
  assert.throws(()=>stale.create(profile));
  assert.deepEqual(new TeamStore(disk).room(id).settings,profile);
  const full=new TeamStore({...disk,setItem(){throw new Error('storage full');}});
  assert.throws(()=>full.schedule(id,plan,10));
  assert.equal(full.room(id).routine,undefined);
  for (const invalid of ['{','{}',disk.getItem()!.replace('gpt-6-luna','gone')]) {
    disk.setItem('test',invalid);
    const damaged=new TeamStore(disk);
    assert.ok(damaged.warning);
    assert.throws(()=>damaged.create(profile));
    assert.equal(disk.getItem(),invalid);
  }
});

test('teams that would look identical in the switcher cannot be created or renamed',()=>{
  const book=new TeamStore(memory());
  book.create(profile);
  assert.throws(()=>book.create({...profile,name:' REELS '}),/already/);
  const id=book.create({...profile,name:'Highlights'});
  book.schedule(id,plan);
  assert.throws(()=>book.edit(id,{...profile,name:'Ｒｅｅｌｓ'}),/already/);
  assert.equal(book.room(id).settings.name,'Highlights');
  assert.ok(book.room(id).routine);
});

test('extra stored actions, duplicate project identities or malformed schedules never activate on reload',()=>{
  const disk=memory();
  const book=new TeamStore(disk);
  const id=book.create(profile);
  book.schedule(id,plan);
  const room=book.room(id);
  const old={id:crypto.randomUUID(),assignment:{brief:'Hi',output:'chat'},started:1,lines:[]};
  const other={...room,id:crypto.randomUUID(),settings:{...profile,name:'Other'},rounds:[old]};
  for (const teams of [
    [{...room,tools:['post']}],
    [{...room,routine:{...room.routine,next:Number.MAX_SAFE_INTEGER}}],
    [{...room,routine:{...room.routine,autoInvite:true}}],
    [{...room,routine:false}],
    [{...room,rounds:[{...old,send:true}]}],
    [{...room,rounds:[old]},other],
  ]) {
    const raw=JSON.stringify({teams,paused:false});
    disk.setItem('test',raw);
    const fresh=new TeamStore(disk);
    assert.ok(fresh.warning);
    assert.deepEqual(fresh.snapshot().teams,[]);
    assert.equal(disk.getItem(),raw);
  }
});
