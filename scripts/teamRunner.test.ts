import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TeamStore} from '../src/desktop/teamStore.ts';
import {TeamRunner} from '../src/desktop/teamRunner.ts';
import type {TeamSettings,Routine} from '../src/desktop/teamPlan.ts';
import type {TeamRequest,TeamReply} from '../shared/team.ts';

const settings:TeamSettings={name:'Studio',notes:'Quiet voice',bots:[
  {name:'Kit',instructions:'Pitch',model:'gpt-6-luna'},
  {name:'Bo',instructions:'Edit',model:'gpt-6.3-astra'},
]};
const idea={brief:'Tell me about otters',output:'review'} as const;
const plan:Routine={...idea,output:'create',day:'daily',time:'13:00'};
const draft={title:'River',shots:[{text:'Cold morning',seconds:3},{text:'Warm den',seconds:2}]};
const first={text:'Ask @New to help',invite:{name:'New',instructions:'Check'},tokens:140};
const final={text:'Done',draft,tokens:30};
const start=new Date(2027,1,1,12).getTime();
const wake=new Date(2027,1,4,15).getTime();

function setup(reply:(input:TeamRequest)=>Promise<TeamReply>=async input=>input.makeVideo?final:first) {
  let raw:string|null=null;
  const disk={getItem:()=>raw,setItem:(_:string,value:string)=>{raw=value;}};
  const book=new TeamStore(disk);
  const id=book.create(settings);
  const calls:TeamRequest[]=[], saved:string[]=[];
  const runner=new TeamRunner(book,{
    accounts:async()=>({Codex:'ready',Claude:'missing'}),
    ask:async input=>{calls.push(input);return reply(input);},
    create:async (key,story)=>{saved.push(key);assert.deepEqual(story,draft);},
  });
  return {id,book,runner,disk,calls,saved};
}

test('ordered group responses only hand off this round’s text. Saving a storyboard is a separate choice',async()=>{
  const {id,book,runner,calls,saved}=setup();
  await runner.send(id,idea);
  assert.deepEqual(calls.map(c=>c.bot.model),['gpt-6-luna','gpt-6.3-astra']);
  assert.deepEqual(calls[1].replies,[{name:'Kit',text:first.text}]);
  assert.equal(book.room(id).settings.bots.length,2);
  assert.deepEqual(saved,[]);
  const round=book.room(id).rounds[0];
  await runner.save(id,round.id);
  assert.deepEqual(saved,[round.id]);
  await runner.send(id,{brief:'@Bo new question',output:'chat'});
  assert.deepEqual(calls.at(-1)?.replies,[]);
  assert.equal(calls.length,3);
});

test('missed days become one claim before dispatch. A reload never repeats the run',async()=>{
  const {id,book,runner,calls,saved,disk}=setup();
  book.schedule(id,plan,start);
  await runner.tick(start);
  assert.equal(calls.length,0);
  await Promise.all([runner.tick(wake),runner.tick(wake)]);
  assert.equal(calls.length,2);
  assert.equal(saved.length,1);
  const fresh=new TeamStore(disk);
  assert.ok(fresh.room(id).routine!.next>wake);
  assert.equal(fresh.room(id).rounds[0].scheduled,true);
  assert.equal(fresh.room(id).rounds[0].done,true);
  await new TeamRunner(fresh,{accounts:async()=>assert.fail(),ask:async()=>assert.fail(),create:async()=>assert.fail()}).tick(wake);
  assert.equal(fresh.room(id).rounds.length,1);
});

test('stop while waiting keeps earlier replies and blocks late completion and project creation',async()=>{
  let release!:(reply:TeamReply)=>void, started!:()=>void;
  const held=new Promise<TeamReply>(resolve=>{release=resolve;});
  const waiting=new Promise<void>(resolve=>{started=resolve;});
  const {id,book,runner,saved}=setup(async input=>{
    if (!input.makeVideo) return first;
    started();
    return held;
  });
  const turn=runner.send(id,{...idea,output:'create'});
  await waiting;
  runner.stop();
  release(final);
  await turn;
  const round=book.room(id).rounds[0];
  assert.equal(round.lines.length,1);
  assert.match(round.issue!,/Stopped/);
  assert.deepEqual(saved,[]);
});

for(const tokens of [undefined,100,120]) {
  test('a 100 token threshold blocks the next call with usage '+tokens,async()=>{
    const {id,book,runner,calls}=setup(async()=>({text:'Hello',tokens}));
    book.edit(id,{...settings,budget:100});
    await runner.send(id,idea);
    assert.equal(calls.length,1);
    assert.match(book.room(id).rounds[0].issue!,/tokens|usage/);
  });
}

test('a paused team never pays to catch up, and editing the model cancels its schedule',async()=>{
  const {id,runner,calls,book}=setup();
  book.schedule(id,plan,start);
  book.pause(true,start);
  await runner.tick(wake);
  book.pause(false,wake);
  await runner.tick(wake);
  assert.equal(calls.length,0);
  book.edit(id,{...settings,bots:[settings.bots[1]]});
  await runner.tick(wake+86400000);
  assert.equal(calls.length,0);
});

test('a write failure at claim time fails closed without dispatch or recovery loops',async()=>{
  const {id,book,runner,disk,calls}=setup();
  book.schedule(id,plan,start);
  disk.setItem=()=>{throw new Error('full');};
  await assert.rejects(runner.tick(wake));
  assert.equal(calls.length,0);
  assert.equal(runner.snapshot(),undefined);
});

test('a failed first response does not lead to a retry after relaunch',async()=>{
  const {id,book,runner,calls,disk}=setup(async()=>{throw new Error('Retry manually');});
  book.schedule(id,plan,start);
  await runner.tick(wake);
  const fresh=new TeamStore(disk);
  assert.equal(fresh.room(id).rounds[0].issue,'Retry manually');
  assert.equal(calls.length,1);
  assert.ok(fresh.room(id).routine!.next>wake);
});

test('changing a roster mid-call drops a late answer instead of paying another specialist',async()=>{
  const {id,book,runner,calls,saved}=setup(async()=>{
    book.edit(id,{...settings,bots:settings.bots.slice(0,1)});
    return first;
  });
  await runner.send(id,{...idea,output:'create'});
  assert.equal(calls.length,1);
  assert.equal(saved.length,0);
  assert.equal(book.room(id).rounds[0].lines.length,0);
  assert.match(book.room(id).rounds[0].issue!,/changed/);
});

test('long local histories suspend new calls but keep reviewed stories available until explicitly cleared',async()=>{
  const {id,book,runner,disk,calls,saved}=setup();
  const other=book.create({...settings,name:'New desk'});
  book.schedule(id,plan,start);
  book.schedule(other,plan,start);
  await runner.send(id,idea);
  const reviewed=book.room(id).rounds[0];
  const longHistory=Array.from({length:700},()=>({
    ...reviewed,id:crypto.randomUUID(),lines:[{name:'Kit',model:settings.bots[0].model,text:'X'.repeat(2350)}],
  }));
  book.change(id,room=>({...room,rounds:[...longHistory,reviewed]}));
  assert.ok(book.full);
  assert.equal(new TeamStore(disk).full,true);
  await runner.tick(wake);
  await assert.rejects(runner.send(other,idea),/full/);
  assert.equal(calls.length,2);
  assert.equal(book.room(other).rounds.length,0);
  await runner.save(id,reviewed.id);
  assert.deepEqual(saved,[reviewed.id]);
  book.clear(id,wake);
  const restored=new TeamStore(disk);
  assert.equal(restored.full,false);
  assert.deepEqual(restored.room(id).settings,settings);
  assert.deepEqual(restored.room(id).rounds,[]);
  assert.equal(restored.room(id).routine,undefined);
  assert.ok(restored.room(other).routine!.next>wake);
  await runner.tick(wake);
  assert.equal(calls.length,2);
  await runner.send(id,{brief:'@Kit welcome back',output:'chat'});
  assert.equal(calls.length,3);
  assert.deepEqual(calls.at(-1)!.replies,[]);
});

test('a missing second provider stops the whole group before the first paid message',async()=>{
  const {id,book,runner,calls,saved}=setup();
  book.edit(id,{...settings,bots:[settings.bots[0],{...settings.bots[1],model:'claude-opus-5-5'}]});
  book.schedule(id,plan,start);
  await runner.tick(wake);
  await runner.tick(wake);
  assert.equal(calls.length,0);
  assert.equal(saved.length,0);
  assert.match(book.room(id).rounds[0].issue!,/Bo.*Claude/);
  await runner.send(id,{brief:'@Kit just you',output:'chat'});
  assert.equal(calls.length,1);
  assert.equal(calls[0].bot.name,'Kit');
});

test('stopping during a mixed group login check prevents dispatch even if both logins succeed',async()=>{
  const {id,book}=setup();
  book.edit(id,{...settings,bots:[settings.bots[0],{...settings.bots[1],model:'claude-opus-5-5'}]});
  let calls=0;
  const runner=new TeamRunner(book,{
    accounts:async signal=>{
      runner.stop();
      assert.ok(signal.aborted);
      return {Codex:'ready',Claude:'ready'};
    },
    ask:async()=>{calls++;return first;},create:async()=>assert.fail(),
  });
  await runner.send(id,idea);
  assert.equal(calls,0);
  assert.match(book.room(id).rounds[0].issue!,/Stopped/);
});

test('a mixed handoff checks both providers once and passes only text to the second',async()=>{
  const {id,book}=setup();
  book.edit(id,{...settings,bots:[settings.bots[0],{...settings.bots[1],model:'claude-opus-5-5'}]});
  const order:string[]=[];
  const runner=new TeamRunner(book,{
    accounts:async()=>{order.push('check');return {Codex:'ready',Claude:'ready'};},
    ask:async input=>{
      order.push(input.bot.model);
      if (!input.makeVideo) return first;
      assert.deepEqual(input.replies,[{name:'Kit',text:first.text}]);
      return final;
    },
    create:async()=>{order.push('save');},
  });
  await runner.send(id,{...idea,output:'create'});
  assert.deepEqual(order,['check','gpt-6-luna','claude-opus-5-5','save']);
  assert.equal(book.room(id).rounds[0].done,true);
});
