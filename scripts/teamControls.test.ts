import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {after, before, test} from 'node:test';
import {desktopEditorBundle} from './desktopEditorBundle.ts';

const require=createRequire(import.meta.url);
const {CHROME,launch}=require('./cdp.mjs');
const {desktopControls,pressText}=require('./desktop-test.mjs');
const skip=!existsSync(CHROME) && 'Set STUDIO_CHROME to run desktop UI tests';
const origin='https://teams.invalid/';
const fixture=`
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import './src/desktop/desktop.css';
  import {TeamForm,ScheduleForm} from './src/desktop/TeamControls.tsx';
  import {TeamStore} from './src/desktop/teamStore.ts';
  import {TeamComposer} from './src/desktop/TeamComposer.tsx';
  import {useState,useRef} from 'react';
  function Chat() {
    const [value,onChange]=useState({brief:'',output:'chat'});
    const settings={bots:['Writer','Editor'].map(name=>({name,model:'gpt-6-luna',instructions:'Help.'})),notes:''};
    return <TeamComposer settings={settings} value={value} onChange={onChange} input={useRef(null)}
      onSend={()=>window.last=value} disabled={false}/>;
  }
  window.book=new TeamStore();
  window.fetch=async url=>{
    if (url==='/api/agents') return Response.json({Codex:'ready',Claude:'missing'});
    throw Error('Unexpected request '+url);
  };
  const root=createRoot(document.body.appendChild(document.createElement('div')));
  const props={book,model:'gpt-6-luna',onClose:()=>root.render(null)};
  window.openChat=()=>root.render(<div className="cue-desktop"><main className="cue-page cue-panel"><Chat/></main></div>);
  window.openTeam=()=>root.render(<div className="cue-desktop"><TeamForm {...props} onSelect={id=>window.team=id}/></div>);
  window.openPlan=()=>root.render(<div className="cue-desktop"><ScheduleForm {...props} room={book.room(team)}/></div>);
`;
let page:ReturnType<typeof desktopControls>;
const click=(text:string)=>pressText(page,'button',text);
const wait=(text:string)=>page.waitFor('document.body.innerText.includes('+JSON.stringify(text)+')');
before(async()=>{
  if (skip) return;
  const files=await desktopEditorBundle(fixture,origin);
  page=desktopControls(await launch({width:1024,height:720}));
  await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused',({requestId}:{requestId:string})=>void page.send('Fetch.fulfillRequest',{
    requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],
    body:Buffer.from('<!DOCTYPE html><html data-desktop="mac"><body></body></html>').toString('base64'),
  }));
  await page.goto(origin);
  for(const file of files) await page.evaluate(file.path.endsWith('.css')
    ? 'document.head.appendChild(document.createElement("style")).textContent='+JSON.stringify(file.text)+';void 0' : file.text);
});
after(()=>page?.close());

test('per-bot model and effort changes leave the shared editor alone. Cancel never arms a routine',{skip},async()=>{
  await page.evaluate('openTeam()');
  await wait('Create team');
  await page.press('input[aria-label="Team name"]');
  await page.type('Tiny studio');
  const picker='button[aria-label="Model for Director"]';
  await page.press(picker);
  await page.press('.cue-model-menu:popover-open [value="gpt-6.3-astra"]');
  await page.press(picker);
  await page.press('.cue-model-menu:popover-open [aria-haspopup=menu]');
  await click('High');
  await click('Create team');
  await page.waitFor('!!window.team');
  assert.equal(await page.evaluate('localStorage.getItem("studio.effort.gpt-6.3-astra")'),null);
  assert.deepEqual(await page.evaluate('book.room(team).settings.bots.map(b=>[b.name,b.model,b.effort??null])'),
    [['Director','gpt-6.3-astra','high'],['Editor','gpt-6-luna',null]]);
  await page.evaluate('openPlan()');
  await wait('Enable schedule');
  await page.press('[aria-label="Recurring brief"]');
  await page.type('Make a weekly plan');
  await page.key('Escape');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await page.evaluate('!!book.room(team).routine'),false);
  assert.deepEqual(page.errors,[]);
});

test('dismissing a new bot setup leaves no team or effort behind', {skip}, async()=>{
  const before=await page.evaluate('JSON.stringify(book.snapshot())');
  await page.evaluate('openTeam()');
  await wait('Add bot');
  await click('Add bot');
  await page.press('button[aria-label="Model for bot 3"]');
  await page.press('.cue-model-menu:popover-open [aria-haspopup=menu]');
  await click('Low');
  await click('Cancel');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await page.evaluate('JSON.stringify(book.snapshot())'),before);
  assert.equal(await page.evaluate('localStorage.getItem("studio.effort.gpt-6-luna")'),null);
});

test('a keyboard mention limits the call list and a typo blocks sending',{skip},async()=>{
  await page.evaluate('openChat()');
  const field='textarea[aria-label="Message team"]';
  await page.press(field);
  await page.type('@Ed');
  await page.waitFor('!!document.querySelector("[role=option]")');
  await page.key('Enter');
  await page.type('Tighten this');
  await wait('1 call');
  await page.key('Enter');
  assert.deepEqual(await page.evaluate('window.last'),{brief:'@Editor Tighten this',output:'chat'});
  await page.type(' @missing');
  await wait('Choose a teammate');
  assert.equal(await page.evaluate('document.querySelector(".team-compose .cue-primary").disabled'),true);
  assert.deepEqual(page.errors,[]);
});

test('a short window shows the authority to run before enabling a schedule',{skip},async()=>{
  await page.viewport(920,610);
  await page.evaluate(`window.team=book.create({name:'Wildlife',notes:'',budget:800,bots:[
    {name:'Editor',model:'gpt-6-luna',instructions:'Make short videos'}
  ]});openPlan()`);
  await wait('Enable schedule');
  const field='[aria-label="Recurring brief"]';
  const selector='dialog footer .cue-primary';
  await page.press(field);
  await page.type('[@Unknown] propose a video');
  await wait('Choose a teammate');
  assert.equal(await page.evaluate('document.querySelector("'+selector+'").disabled'),true);
  await page.evaluate(`(()=>{
    document.querySelector('textarea[aria-label="Recurring brief"]').select();
  })()`);
  await page.type('[@Editor] write a video');
  await page.evaluate(`(()=>{
    const choice=document.querySelector('dialog [aria-label="Team output"]');
    choice.value='create';
    choice.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await wait('1 call per round');
  await wait('Each run saves a new video');
  await wait('800 token threshold between calls');
  assert.equal(await page.evaluate('document.querySelector("'+selector+'").disabled'),false);
  const prompt=await page.evaluate(`(()=>{
    const footer=document.querySelector('dialog footer');
    const rect=footer.getBoundingClientRect();
    return {visible:rect.top>=0 && rect.bottom<=innerHeight,text:footer.innerText};
  })()`);
  assert.equal(prompt.visible,true);
  assert.match(prompt.text,/one missed round/);
  assert.match(prompt.text,/automatically/);
  assert.match(prompt.text,/saves a new video/);
  await click('Cancel');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await page.evaluate('!!book.room(team).routine'),false);
  assert.deepEqual(page.errors,[]);
});
