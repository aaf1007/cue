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
  const route=async(path,{method,postData})=>{
    if (path==='/api/desktop/skills/folder') return post('skills/preview',{folder:'launch-video',files});
    return api(path,{method,body:postData && JSON.parse(postData)});
  };
  await withLaunchEditor(api,{id,projectId,route},async browser=>{
    const page=desktopControls(browser);
    const click=text=>pressText(page,'.cue-skills button',text);
    const wait=selector=>page.waitFor(q(selector)+'?.offsetWidth>0');
    try {
      await page.press(inChat+'[aria-label^="Skills ·"]');
      await pressText(page,'.direction-menu:popover-open button','Add a skill…');
      await click('Choose folder…');
      await wait('.cue-skills input[required]');
      const dialog=await page.evaluate(q('.cue-skills')+'.innerText');
      await capture(page,'installation');
      assert.match(dialog,/Local engine · launch-stock 1.0.0/);
      assert.doesNotMatch(dialog,/input=>|globalThis/);
      await page.press('.cue-skills input[required]');
      await click('Guides only');
      await wait('.cue-skills [role="switch"]');
      assert.equal((await api('/api/desktop/skills'))[0].engine,undefined);
      await click('Choose folder…');
      await page.press('.cue-skills input[required]');
      await click('Install engine');
      await wait('.cue-skills [role="switch"]');
      assert.equal((await api('/api/desktop/skills'))[0].engine.id,'launch-stock');
      await page.press('.cue-skills [aria-label="Close"]');
      await page.press(inChat+field);
      await page.type('Make a two second launch video for Acorn');
      await page.press('[aria-label="Review motion brief"]');
      await wait('.cue-motion-thread');
      await capture(page,'brief');
      assert.equal((await api(endpoint)).hash,original.hash);
      console.log('Installed guides, added the reviewed engine on the same revision and opened the motion brief.');
    } catch (error) {
      await capture(page,'failure');
      console.error((await page.evaluate('document.body.innerText')).slice(-1200));
      throw error;
    }
  });
}
