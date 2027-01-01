import assert from 'node:assert/strict';
import {test} from 'node:test';
import {answerBot} from '../server/teamReply.ts';
import type {TeamRequest} from '../shared/team.ts';

const request: TeamRequest = {
  bot:{name:'Mira',instructions:'Write a crisp opening.',model:'gpt-6-luna',effort:'medium'},
  brief:'Make a video about tide pools.', notes:'For young explorers.', participants:['Fin','Mira'],
  replies:[{name:'Fin',text:'Start on a crab.'}], makeVideo:true,
};
const draft = {title:'Tiny tides',shots:[{text:'Look under the rock',seconds:3},{text:'Who lives here?',seconds:2}]};
const invite = {name:'Flo',instructions:'Review captions.'};
const answer = {text:'Try this opening.',draft,invite};
const active = new AbortController().signal;

test('one text-only call uses the chosen bot, effort and visible context. A recruit is just a suggestion',async()=>{
  let calls=0;
  const result=await answerBot(request,active,async ({model,effort,prompt,samples,onUsage})=>{
    calls++;
    assert.equal(model.id,request.bot.model);
    assert.equal(effort,'medium');
    assert.deepEqual(samples,[]);
    assert.match(prompt,/Start on a crab/);
    assert.match(prompt,/Write a crisp opening/);
    assert.match(prompt,/For young explorers/);
    onUsage?.({inputTokens:90,cachedTokens:80,outputTokens:25});
    return JSON.stringify(answer);
  });
  assert.equal(calls,1);
  assert.deepEqual(result,{...answer,tokens:115});
  assert.deepEqual(request.participants,['Fin','Mira']);
});

test('no unexpected inputs, invalid models or repeat speakers reach a provider',async()=>{
  let calls=0;
  for(const extra of [
    {files:['anything']},{brief:' '},{bot:{...request.bot,model:'other'}},
    {bot:{...request.bot,tools:true}},{bot:{...request.bot,effort:'arbitrary'}},
    {participants:['Fin','fin']},{replies:[...request.replies,...request.replies]},
    {replies:[{name:'Mira',text:'Go again'}]},{replies:[{name:'Fin',text:'Answer',model:'other'}]},
  ]) {
    await assert.rejects(answerBot({...request,...extra},active,async()=>{calls++;return '{}';}));
  }
  assert.equal(calls,0);
});

test('no model-supplied permissions, accounts, file paths, usage or edit actions',async()=>{
  for(const extra of [
    {invite:{...invite,approved:true}},{invite:{...invite,model:'gpt-6-luna'}},{invite:{...invite,name:'@Everyone'}},
    {tokens:0},{edit:[]},{publish:true},{draft:{...draft,src:'secret'}},{text:''},
    {draft:{...draft,shots:[{text:'hello',seconds:1000}]}},{draft:undefined},
  ]) {
    await assert.rejects(answerBot(request,active,async()=>JSON.stringify({...answer,...extra})));
  }
  const chat={...request,makeVideo:false};
  await assert.rejects(answerBot(chat,active,async()=>JSON.stringify(answer)));
  assert.deepEqual(await answerBot(chat,active,async()=>'{"text":"Hi"}'),{text:'Hi'});
});

test('cancellation suppresses an answer even if the CLI finishes',async()=>{
  const controller=new AbortController();
  await assert.rejects(answerBot(request,controller.signal,async()=>{
    controller.abort();
    return JSON.stringify(answer);
  }),{name:'AbortError'});
});

test('long copy, emoji and narrow columns fit above the beat markers in editable shots',async()=>{
  const {teamStoryboard}=await import('../server/teamStoryboard.ts');
  const {normalizeEdit}=await import('../shared/texts.ts');
  const text=['Brights '.repeat(8),'田'.repeat(64),'👩‍🎨'.repeat(12),'Hello!'];
  const edit=teamStoryboard({title:'Layout',shots:text.map(line=>({text:line,seconds:2}))});
  assert.deepEqual(normalizeEdit(edit).warnings,[]);
  assert.equal(edit.scenes?.length,text.length);
  for(const scene of edit.scenes!) {
    assert.deepEqual([scene.width,scene.height],[edit.width,edit.height]);
    const words=scene.layers.filter(layer=>layer.type==='text');
    assert.equal(words.map(layer=>layer.text).join('').replaceAll(' ',''),scene.name.replaceAll(' ',''));
    for(const word of words) assert.ok(word.y!+word.size+42<1514 && word.y!-word.size>0);
  }
});
