// A local reference preview can become an explicit, still-free request.
import assert from 'node:assert/strict';
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {desktopSample,makeCueRoot,pressText,startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const bin = path.join(root,'.local/bin');
const q = selector=>'document.querySelector('+JSON.stringify(selector)+')';
const message = 'Make a first cut and keep my narration in full.';
const modelCalls = async ()=>(await readFile(path.join(root,'calls.jsonl'),'utf8')).trim()
  .split('\n').map(line=>JSON.parse(line)).filter(item=>!item.status);
let page;
try {
  await mkdir(bin,{recursive:true});
  const cli = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(bin,'claude'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  const recording = desktopSample(root);
  const reference = path.join(root,'Private reference.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-i',recording,'-t','6','-an','-c','copy',reference]);
  await writeFile(path.join(root,'reply.json'),JSON.stringify({reply:{text:'Keep the long take. Echo the shorter beats over it.',
    question:'Is the last punch too fast?',operations:[
      {op:'addClip',id:'main',src:'source1',in:0,out:17},{op:'matchReference'},
    ]}}));
  page = await startCue({root,staged:!process.argv.includes('--packaged'),headless:process.argv.includes('--headless')});
  await page.viewport(1270,800);
  await page.choose('.nv-add',recording);
  await page.press('[aria-label="Describe your video"]');
  await page.type(message);
  await page.choose('.nv-reference',reference);
  await page.waitFor(q('.nv-example span')+'?.innerText==="Private reference.mp4"');
  await page.press('.nv-inner .cue-match-controls label input');
  await page.press('.nv-create');
  await page.waitFor('!!'+q('.edit-studio .studio-panel'),{timeout:30000});
  await page.press('.studio-panel [aria-label^="Editing mode"]');
  await page.press('.direction-menu:popover-open button:nth-of-type(2)');
  await pressText(page,'.edit-studio button','Review with Cue');
  const summary = q('.cue-reference-summary');
  const prompt = q('.cue-message-context pre');
  async function review() {
    await page.waitFor(summary+' && '+prompt+'?.textContent.includes("Direct with me")',{timeout:30000});
    const body = await page.evaluate(prompt+'.textContent');
    assert.doesNotMatch(body,/Private reference|Numbered source|\.mp4|\/Users\//);
    assert.equal(await page.evaluate(q('.cue-message-context .cue-match-controls input')+'.checked'),false);
    assert.equal(await page.evaluate(q('[aria-label="Reference stills"]')+'.checked'),false);
    const data = JSON.parse(body.trim().split('\n').at(-1));
    assert.equal(data.request,message);
    assert.equal(data.edit.sources.length,1);
    assert.equal(data.reference.shots.length,3);
    assert.equal(data.attachedFrames,undefined);
    assert.deepEqual(await modelCalls(),[]);
    return body;
  }
  await review();
  await page.press('.cue-direction-bar button[aria-label^="Skills"]');
  await page.press('.direction-menu:popover-open button:nth-of-type(2)');
  await pressText(page,'.cue-composer button','Review reference');
  const body = await review();
  await page.press('[aria-label="Message Cue"]');
  await page.key('Enter');
  await page.waitFor('!!'+q('dialog.cut-review.reference-pair'),{timeout:25000});
  const calls = await modelCalls();
  assert.equal(calls.length,1);
  assert.equal(calls[0].input.trim(),body.trim());
  assert.deepEqual(calls[0].images,[]);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),[]);
  await pressText(page,'dialog.cut-review button','Apply');
  await page.waitFor('__studio.edit.clips.length===1 && !__studio.dirty && !__studio.saving');
  const clip = await page.evaluate('__studio.edit.clips[0]');
  assert.equal(clip.out,17);
  assert.ok(clip.src.includes('Numbered source'));
  assert.equal(await page.evaluate('__studio.undoDepth'),1);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Direct review retains the brief, reference and choices across a skill switch. One send, no stills, full narration.');
} catch (error) {
  if (page) console.error(await page.evaluate('document.body.innerText.slice(-1500)').catch(()=>''),page.errors);
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
