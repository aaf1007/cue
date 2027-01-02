// All three package shapes use the same import dialog and editor. Folder
// contents stand in for the native chooser. No skills touch the host library.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {desktopControls,pressText} from './desktop-test.mjs';
import {withLaunchEditor} from './launchEditorFixture.mjs';

const guide=[{path:'SKILL.md',text:'---\nname: Sunlight\ndescription: Calm logo animation\n---\nKeep the movement gentle.'}];
const engine=[{path:'cue-engine.json',text:JSON.stringify({
  id:'mosaic',version:'1.0.0',api:1,operation:'render-shot',permissions:[],
  source:'({width,height})=>({name:"Round tile",layers:[{type:"circle",id:"tile",r:50,x:width/2,y:height/2,fill:"#3366cc"}]})',
})}];
const host='.cue-motion-thread ';
const access='[aria-label="Review engine access"]';
const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';

export async function checkPackageChoices(api,hybrid) {
  const post=(route,body)=>api('/api/desktop/'+route,{method:'POST',body});
  const {id:projectId}=await post('projects',{title:'Independent skill choices'});
  const folders=[{folder:'sunlight',files:guide},{folder:'mosaic',files:engine},{folder:'launch-video',files:hybrid}];
  const approvals=[];
  const route=async(path,{method,postData})=>{
    if (path==='/api/desktop/skills/folder') return post('skills/preview',folders.shift());
    const body=postData && JSON.parse(postData);
    if (path==='/api/desktop/motion/engine-run') approvals.push(body.approve);
    return api(path,{method,body});
  };
  const open=async(title,check)=>{
    const {id}=await post('videos',{title,projectId,mediaIds:[],style:'bold',format:{width:640,height:360}});
    const endpoint='/api/project/'+id;
    const original=await api(endpoint);
    await withLaunchEditor(api,{id,projectId,route},async browser=>{
      const page=desktopControls(browser);
      const chat=text=>pressText(page,host+'button',text);
      const start=async text=>{
        await page.press('.cue-chat:not(.cue-motion-thread) textarea[aria-label="Message Cue"]');
        await page.type(text);
        await page.press('[aria-label="Review motion brief"]');
        await page.waitFor(q(host+'.mc-actions')+'?.offsetWidth>0');
      };
      try {
        await check({page,chat,start});
        assert.equal((await api(endpoint)).hash,original.hash);
      } catch (error) {
        console.error((await page.evaluate('document.body.innerText')).slice(-1200));
        throw error;
      }
    });
  };
  const requests=await readFile('calls.jsonl','utf8');
  await open('Guide and engine',async({page,chat,start})=>{
    await page.press('[aria-label^="Skills ·"]');
    await pressText(page,'.direction-menu:popover-open button','Add a skill…');
    for (const [id,button] of [['sunlight','Install skill'],['mosaic','Install engine'],['launch-video','Include engine']]) {
      await pressText(page,'.cue-skills button','Choose folder…');
      await page.waitFor(q('.cue-skills input[required]')+'?.offsetWidth>0');
      assert.equal(await page.evaluate('!!'+q('.cue-engine-sample')),id!=='sunlight');
      if (id==='mosaic') {
        assert.doesNotMatch(await page.evaluate(q('.cue-skills')+'.innerText'),/Round tile|Guides only/);
        await pressText(page,'.cue-skills button','Run on sample');
        await page.waitFor(q('.cue-engine-sample [data-motion-layer="tile"] circle')+'?.getAttribute("r")==="50"');
        assert.equal(await page.evaluate(q('.cue-skills input[required]')+'.checked'),false);
      }
      await page.press('.cue-skills input[required]');
      await pressText(page,'.cue-skills button',button);
      await page.waitFor(q('.cue-skills [data-focus="'+id+'"]')+'?.offsetWidth>0');
    }
    await page.press('.cue-skills [aria-label="Close"]');
    await start('Animate a sunlight logo');
    await chat('Review draft');
    const guidance=q('[aria-label="Review motion request"]');
    await page.waitFor(guidance+'?.offsetWidth>0');
    assert.match(await page.evaluate(guidance+'.textContent'),/Keep the movement gentle/);
    assert.equal(await page.evaluate('!!'+q(access)),false);
    await chat('Back to chat');
    await page.press(host+'[aria-label^="Skills ·"]');
    await page.press('.direction-menu:popover-open [data-lead="mosaic"]');
    await page.key('Escape');
    await chat('Review engine');
    await page.waitFor(q(access)+'?.offsetWidth>0');
    const [input]=JSON.parse(await page.evaluate(q(access+' pre')+'.textContent'));
    assert.deepEqual(Object.keys(input).sort(),['count','fps','frames','height','seed','shot','width']);
    await chat('Render preview');
    await page.waitFor(q('.ms-renderer')+'?.innerText==="mosaic"');
    await page.press(host+'[aria-label^="Skills ·"]');
    await page.press('.direction-menu:popover-open [data-lead="sunlight"]');
    await page.key('Escape');
    await page.press(host+'textarea[aria-label="Message Cue"]');
    await page.type('Use the skill’s version for this shot');
    await chat('Review change');
    await page.waitFor('!!'+q(host+'[role="alert"]')+' || '+q('[aria-label="Shot renderer"]')+'?.value!=="auto"');
    assert.match(await page.evaluate(q(host+'[role="alert"]')+'?.innerText ?? ""'),/Sunlight.*guidance only/i);
    assert.equal(await page.evaluate(q('[aria-label="Shot renderer"]')+'.value'),'auto');
    assert.deepEqual(approvals,[true]);
    assert.equal(await readFile('calls.jsonl','utf8'),requests);
    console.log('Imported all three package types. Reviewed Markdown guidance, then chose the standalone engine without a model call.');
  });
  await open('Guided only',async({page,chat,start})=>{
    await start('Make a two second launch video for Acorn');
    await chat('Review draft');
    await chat('Send to Codex');
    await chat('Use Cue draft');
    await page.waitFor(q('.mc-draft')+'?.offsetWidth>0');
    assert.equal(await page.evaluate('document.querySelectorAll(".ms-strip button").length'),11);
    assert.match(await page.evaluate(q('.ms-strip button')+'.ariaLabel'),/Guide opening/);
    assert.deepEqual(approvals,[true,false]);
    console.log('Kept the guided draft in preview and declined the hybrid engine without saving.');
  });
  for (const {id} of await api('/api/desktop/skills')) await post('skills',{action:'remove',id});
}
