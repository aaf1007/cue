// Exercise the chat renderer against the staged service and a temporary library.
// Use the real package reader, substituting only the native folder dialog.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {desktopControls,pressText} from './desktop-test.mjs';
import {withLaunchEditor} from './launchEditorFixture.mjs';

async function capture(page,name) {
  if (!process.env.CUE_ENGINE_ARTIFACTS) return;
  const directory=process.env.CUE_ENGINE_ARTIFACTS;
  await mkdir(directory,{recursive:true});
  await writeFile(path.join(directory,name+'.png'),await page.screenshot());
}

const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const field='textarea[aria-label="Message Cue"]';
const inChat='.cue-chat:not(.cue-motion-thread) ';

export async function checkRendererChat(api) {
  const post=(name,body)=>api('/api/desktop/'+name,{method:'POST',body});
  const files=JSON.parse(await readFile('fixture.json','utf8'));
  const {id:projectId}=await post('projects',{title:'Launch'});
  const {id}=await post('videos',{title:'Acorn',projectId,mediaIds:[],style:'bold',format:{width:640,height:360}});
  const endpoint='/api/project/'+id;
  const original=await api(endpoint);
  const approvals=[];
  const route=async(path,{method,postData})=>{
    if (path==='/api/desktop/motion/engine-run') approvals.push(JSON.parse(postData).approve);
    if (path==='/api/desktop/skills/folder') return post('skills/preview',{folder:'launch-video',files});
    return api(path,{method,body:postData && JSON.parse(postData)});
  };
  const wait=(page,selector)=>page.waitFor(q(selector)+'?.offsetWidth>0');
  const session=work=>withLaunchEditor(api,{id,projectId,route},async browser=>{
    const page=desktopControls(browser);
    try {
      await work(page,text=>pressText(page,'.cue-motion-thread button',text));
    } catch (error) {
      await capture(page,'failure');
      console.error((await page.evaluate('document.body.innerText')).slice(-1200));
      throw error;
    }
  });
  const panel='[aria-label="Review engine access"]';
  const message='Make a two second launch video for Acorn';
  await session(async(page,chat)=>{
    const click=text=>pressText(page,'.cue-skills button',text);
    await page.press(inChat+'[aria-label^="Skills ·"]');
    await pressText(page,'.direction-menu:popover-open button','Add a skill…');
    await click('Choose folder…');
    await wait(page,'.cue-skills input[required]');
    const dialog=await page.evaluate(q('.cue-skills')+'.innerText');
    await capture(page,'installation');
    assert.match(dialog,/Local engine · launch-stock 1.0.0/);
    assert.doesNotMatch(dialog,/input=>|globalThis/);
    await page.press('.cue-skills input[required]');
    await click('Guides only');
    await wait(page,'.cue-skills [role="switch"]');
    assert.equal((await api('/api/desktop/skills'))[0].engine,undefined);
    await click('Choose folder…');
    await page.press('.cue-skills input[required]');
    await click('Install engine');
    await wait(page,'.cue-skills [role="switch"]');
    assert.equal((await api('/api/desktop/skills'))[0].engine.id,'launch-stock');
    await page.press('.cue-skills [aria-label="Close"]');
    await page.press(inChat+field);
    await page.type(message);
    await page.press('[aria-label="Review motion brief"]');
    await wait(page,'.cue-motion-thread');
    const mode='[aria-label="Rendering preference"]';
    await wait(page,mode);
    assert.equal(await page.evaluate(q(mode+' [aria-pressed=true]')+'.innerText'),'Auto');
    await capture(page,'brief');
    await chat('Prefer skill’s engine');
    await chat('Review engine');
    await wait(page,panel);
    assert.match(await page.evaluate(q(panel)+'.innerText'),/11 shots/);
    assert.deepEqual(approvals,[]);
    await chat('Cancel');
    await wait(page,mode);
    await chat('Auto');
    await chat('Review engine');
    await wait(page,panel);
    const info=await page.evaluate(q(panel)+'.innerText');
    assert.match(info,/10 shots/);
    assert.match(info,/brand closing card/);
    assert.doesNotMatch(info,/pictures\/|token|pinned-modules/);
    assert.deepEqual(approvals,[false]);
    await capture(page,'access');
    await chat('Render preview');
    await page.waitFor('document.querySelectorAll(".ms-renderer").length===11',{timeout:45000});
    await wait(page,'.mc-draft');
    assert.deepEqual(approvals,[false,true]);
    assert.equal(await page.evaluate(q('.ms-strip button:last-child .ms-renderer')+'.innerText'),'Cue');
    assert.equal(await page.evaluate(q('.ms-renderer')+'.innerText'),'launch-stock');
    await capture(page,'mixed');
    assert.equal((await api(endpoint)).hash,original.hash);
    console.log('Installed the engine, declined Prefer, previewed 10 engine shots and a Cue title with Auto.');
  });

  const reply={scenes:[{shot:1,name:'Guide opening',background:'#ffeedd',
    layers:[{id:'sun',type:'circle',r:80,x:320,y:180,fill:'#225588'}]}]};
  await writeFile('reply.json',JSON.stringify({reply}));
  await session(async(page,chat)=>{
    await page.press(inChat+field);
    await page.type(message);
    await page.press('[aria-label="Review motion brief"]');
    await chat('Review draft');
    await wait(page,'[aria-label="Review motion request"]');
    await chat('Send to Codex');
    await wait(page,panel);
    const text=await page.evaluate(q(panel)+'.innerText');
    assert.match(text,/9 shots/);
    assert.match(text,/custom artwork/);
    assert.deepEqual(approvals,[false,true]);
    await capture(page,'guided');
    await chat('Render preview');
    await page.waitFor('document.querySelectorAll(".ms-renderer").length===11',{timeout:45000});
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".ms-renderer")].map(item=>item.innerText)'),
      ['Cue',...Array(9).fill('launch-stock'),'Cue']);
    assert.equal((await api(endpoint)).hash,original.hash);
    assert.equal((await readFile('calls.jsonl','utf8')).trim().split('\n').map(row=>JSON.parse(row)).filter(c=>!c.status).length,1);
    console.log('Kept the planned opening and title, rendered nine engine shots and sent just one model request.');
  });
}
