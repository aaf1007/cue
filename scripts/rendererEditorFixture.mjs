// Exercise the chat renderer against the staged service and a temporary library.
// Use the real package reader, substituting only the native folder dialog.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {desktopControls,pressText} from './desktop-test.mjs';
import {checkPackageChoices} from './rendererPackageFixture.mjs';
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
  const drafts=[];
  const route=async(path,{method,postData})=>{
    if (path==='/api/desktop/motion/engine-run') approvals.push(JSON.parse(postData).approve);
    if (path==='/api/desktop/skills/folder') return post('skills/preview',{folder:'launch-video',files});
    const result=await api(path,{method,body:postData && JSON.parse(postData)});
    if (result?.after) drafts.push(result.after);
    return result;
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
    assert.match(text,/editable layers/i);
    assert.match(await page.evaluate(q('.ms-strip button')+'?.ariaLabel'),/Guide opening/);
    assert.equal(await page.evaluate('!!'+q('.mc-draft')),false);
    assert.deepEqual(approvals,[false,true]);
    await capture(page,'guided');
    await page.press('.ms-strip button:nth-child(4)');
    await page.waitFor(q('.ms-strip button:nth-child(4)')+'.ariaPressed==="true"');
    assert.equal(await page.evaluate(q(panel)+'.innerText'),text);
    assert.equal((await api(endpoint)).hash,original.hash);
    await chat('Render preview');
    await page.waitFor('document.querySelectorAll(".ms-renderer").length===11',{timeout:45000});
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".ms-renderer")].map(item=>item.innerText)'),
      ['Cue',...Array(9).fill('launch-stock'),'Cue']);
    assert.equal((await api(endpoint)).hash,original.hash);
    assert.equal((await readFile('calls.jsonl','utf8')).trim().split('\n').map(row=>JSON.parse(row)).filter(c=>!c.status).length,1);
    console.log('Kept the planned opening and title, rendered nine engine shots and sent just one model request.');
    const mixed=drafts.at(-1);
    await page.press('.ms-strip button:nth-child(4)');
    await page.press('.cue-motion-thread '+field);
    await page.type('Use the skill’s version for the opening.');
    await chat('Review change');
    await wait(page,panel);
    assert.match(await page.evaluate(q(panel)+'.innerText'),/Shot 1 ·/);
    await chat('Render preview');
    const choice='select[aria-label="Shot renderer"]';
    await page.waitFor(q(choice)+'?.value==="skill:launch-video"');
    await capture(page,'override');
    const override=drafts.at(-1);
    assert.deepEqual(override.scenes[0].rendering.preference,override.scenes[0].rendering.by);
    assert.equal(override.scenes[0].rendering.by.id,'launch-stock');
    assert.deepEqual(override.scenes.slice(1),mixed.scenes.slice(1));
    assert.deepEqual(override.sounds,mixed.sounds);
    assert.equal((await api(endpoint)).hash,original.hash);
    await pressText(page,'.mc-draft button','Undo change');
    await page.waitFor(q('.ms-strip button:nth-child(4)')+'.ariaPressed==="true"');
    assert.equal(await page.evaluate(q('.ms-renderer')+'.innerText'),'Cue');
    await page.press('.ms-strip button:first-child');
    await page.evaluate('const picker='+q(choice)+';picker.value="skill:launch-video";picker.dispatchEvent(new Event("change",{bubbles:true}))');
    await wait(page,panel);
    await chat('Render preview');
    await page.waitFor(q(choice)+'?.value==="skill:launch-video"');
    assert.deepEqual(drafts.at(-1),override);
    await pressText(page,'.mc-draft button','Keep draft');
    await page.waitFor('__studio.undoDepth===1 && !__studio.dirty && !__studio.saving');
    const saved=(await api(endpoint)).edit;
    assert.deepEqual(saved.scenes[0].rendering,override.scenes[0].rendering);
    assert.deepEqual(saved.sounds,mixed.sounds);
    console.log('Changed only the opening, undid the preview, reproduced it with the picker and saved one edit.');
  });

  const kept=await api(endpoint);
  const pin=kept.edit.scenes[0].rendering.preference;
  const recover='[aria-label="Missing shot engine"]';
  const regenerate=async(page,chat)=>{
    await page.press(inChat+field);
    await page.type('Regenerate the opening');
    await page.press('[aria-label="Review motion brief"]');
    await chat('Review change');
    await wait(page,recover);
  };
  await post('skills',{action:'remove',id:pin.skill});
  const beforeRemoval=approvals.length;
  await session(async(page,chat)=>{
    await regenerate(page,chat);
    assert.match(await page.evaluate(q(recover)+'.innerText'),/launch-stock 1.0.0/);
    await capture(page,'missing');
    await chat('Keep current shot');
    assert.equal((await api(endpoint)).hash,kept.hash);
    await chat('Regenerate shot');
    await chat('Preview with Cue');
    await wait(page,'.mc-draft');
    const fallback=drafts.at(-1);
    assert.equal(fallback.scenes[0].rendering.by,'cue');
    assert.deepEqual(fallback.scenes[0].rendering.preference,pin);
    assert.deepEqual(fallback.scenes.slice(1),kept.edit.scenes.slice(1));
    assert.deepEqual(fallback.sounds,kept.edit.sounds);
    assert.equal(approvals.length,beforeRemoval);
    assert.equal((await api(endpoint)).hash,kept.hash);
    await capture(page,'temporary');
    await pressText(page,'.mc-draft button','Keep draft');
    await page.waitFor('__studio.undoDepth===1 && !__studio.dirty && !__studio.saving');
    assert.deepEqual((await api(endpoint)).edit.scenes[0].rendering.preference,pin);
    console.log('Reopened without the engine, declined once and kept a temporary Cue version without losing the saved preference.');
  });

  await session(async(page,chat)=>{
    await regenerate(page,chat);
    await chat('Reinstall skill');
    await pressText(page,'.cue-skills button','Choose folder…');
    await page.press('.cue-skills input[required]');
    await pressText(page,'.cue-skills button','Include engine');
    await wait(page,'.cue-skills [role="switch"]');
    await page.press('.cue-skills [aria-label="Close"]');
    assert.equal(approvals.length,beforeRemoval);
    await chat('Review engine');
    await wait(page,panel);
    assert.match(await page.evaluate(q(panel+' pre')+'.textContent'),/Acorn/);
    assert.doesNotMatch(await page.evaluate(q(panel)+'.innerText'),/fill any unsupported/);
    await chat('Render preview');
    await wait(page,'.mc-draft');
    assert.deepEqual(drafts.at(-1).scenes[0],kept.edit.scenes[0]);
    await pressText(page,'.mc-draft button','Keep draft');
    await page.waitFor('__studio.undoDepth===1 && !__studio.dirty && !__studio.saving');
    assert.deepEqual((await api(endpoint)).edit,kept.edit);
    console.log('Reinstalled via Skills, reviewed one shot and restored the original compiled artwork and timing.');
  });

  await session(async(page,chat)=>{
    await page.press(inChat+field);
    await page.type('Regenerate the opening');
    await page.press('[aria-label="Review motion brief"]');
    await page.press('.motion-kit summary');
    await page.press('.motion-kit input[maxlength="64"]');
    await page.evaluate('document.activeElement.select()');
    await page.type('Hazel');
    assert.equal(await page.evaluate('document.activeElement.value'),'Hazel');
    await chat('Review change');
    await wait(page,panel);
    const [input]=JSON.parse(await page.evaluate(q(panel+' pre')+'.textContent'));
    assert.equal(input.brand,'Hazel');
    assert.equal(input.accent,kept.edit.scenes[0].rendering.kit.accent);
    await chat('Cancel');
    assert.equal((await api(endpoint)).hash,kept.hash);
    console.log('Reopened, changed the proposed brand without losing saved settings and cancelled before rendering.');
  });

  await post('skills',{action:'disable',id:pin.skill});
  await session(async(page,chat)=>{
    await regenerate(page,chat);
    assert.match(await page.evaluate(q(recover)+'.innerText'),/skill is off/);
    await chat('Keep current shot');
    await page.press('[aria-label="Advanced controls"]');
    const select='.motion-controls select[aria-label="Shot renderer"]';
    await wait(page,select);
    await page.evaluate('const picker='+q(select)+';picker.value="auto";picker.dispatchEvent(new Event("change",{bubbles:true}))');
    await wait(page,'.motion-summary');
    await capture(page,'auto');
    await pressText(page,'.motion-summary button','Apply changes');
    const saved=depth=>page.waitFor('__studio.undoDepth==='+depth+' && !__studio.dirty && !__studio.saving');
    await saved(1);
    const reset=(await api(endpoint)).edit;
    assert.deepEqual(reset.scenes[0].layers,kept.edit.scenes[0].layers);
    assert.equal(reset.scenes[0].rendering.preference,undefined);
    assert.deepEqual(reset.scenes[0].rendering.by,pin);
    for (const [keys,depth,expected] of [[4,0,kept.edit],[12,1,reset],[4,0,kept.edit]]) {
      await page.evaluate('document.activeElement.blur()');
      await page.key('z',keys);
      await saved(depth);
      assert.deepEqual((await api(endpoint)).edit,expected);
    }
    console.log('Disabled the engine, switched back to Auto in Controls and verified undo and redo on disk.');
  });

  await post('skills',{action:'remove',id:pin.skill});
  const requests=await readFile('calls.jsonl','utf8');
  const runs=approvals.length;
  await session(async(page,chat)=>{
    await page.press(inChat+field);
    await page.type('Keep the motion, change the background to blue.');
    await page.press('[aria-label="Review motion brief"]');
    await chat('Try locally');
    await wait(page,'.mc-draft');
    await pressText(page,'.mc-draft button','Keep draft');
    await page.waitFor('__studio.undoDepth===1 && !__studio.dirty && !__studio.saving');
    const saved=await api(endpoint);
    const expected=structuredClone(kept.edit);
    expected.scenes[0].background='#2563eb';
    assert.deepEqual(saved.edit,expected);
    assert.equal(approvals.length,runs);
    assert.equal(await readFile('calls.jsonl','utf8'),requests);
    await page.evaluate('__studio.player.play();true');
    await page.waitFor('__studio.frame>5');
    await page.evaluate('__studio.player.pause();true');
    await writeFile('kept.json',JSON.stringify({id,hash:saved.hash,frames:60}));
    console.log('Recolored and played the saved motion without the skill or a provider. All other scene data stayed identical.');
  });
  await checkPackageChoices(api,files);
}
