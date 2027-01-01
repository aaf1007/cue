// Run in an isolated Cue profile. Only the native folder chooser is simulated.
// --github additionally reviews a public, immutable package without installing it.
// --repository exercises discovery from a public repository's default branch.
import assert from 'node:assert/strict';
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {cueRequest,desktopSample,makeCueRoot,pressText,startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const staged = !process.argv.includes('--packaged');
const path = '/api/desktop/skills';
const dialog = '.cue-skills';
const q = selector=>'document.querySelector('+JSON.stringify(selector)+')';
const item = dialog+' button[data-focus="quiet-story"]';
const enabled = dialog+' [aria-label="Use quiet-story"]';
const consent = dialog+' input[required]';
const brief = '[aria-label="Describe your video"]';
let page;
const open = ()=>pressText(page,'.cue-nav-list button','Skills');
const click = text=>pressText(page,dialog+' button',text);
const state = ()=>cueRequest(page,path);
const wait = text=>page.waitFor(q(dialog)+'?.innerText.includes('+JSON.stringify(text)+')',{what:text,timeout:30000});

async function launch() {
  page = await startCue({root,staged,headless:process.argv.includes('--headless')});
  // Each relaunch gets a new page. Small runner displays otherwise collapse
  // the sidebar into the drawer while the test is exercising its buttons.
  await page.viewport(1240,760);
}

async function folder(line) {
  const text = '---\nname: quiet-story\ndescription: Quiet cinematic stories.\nlicense: MIT\nallowed-tools: Read\naccess: transcript\n---\n'
    +line+'\nSee [pacing](pacing.md).';
  const files = [{path:'SKILL.md',text},{path:'pacing.md',text:'Respect pauses.'},{path:'tools.js',text:'unused'}];
  await page.evaluate('window.nextFolder='+JSON.stringify({folder:'Stories',files}));
}

try {
  await launch();
  await open();
  await wait('No skills installed yet');
  const discover = process.argv.includes('--repository');
  if (discover || process.argv.includes('--github')) {
    const revision = '5c9de60baca51136548053dd3eb51c107647adef';
    await page.press(dialog+' [aria-label="GitHub repository or skill folder"]');
    const repo = 'https://github.com/SiddDevZ/launch-video-skill';
    await page.type(discover ? repo : repo+'/tree/'+revision+'/skills/launch-video');
    await click('Review link');
    await wait('Written guides only');
    const commit = await page.evaluate(q(dialog+' code')+'.innerText');
    if (discover) assert.match(commit,/^[a-f0-9]{40}$/);
    else assert.equal(commit,revision);
    assert.match(await page.evaluate(q(dialog)+'.textContent'),/references\/interview\.md/);
    await click('Cancel');
    assert.deepEqual(await state(),[]);
    console.log('ok    Reviewed GitHub guides, omitted executable workflow and cancellation',commit);
  }

  // Use the regular file preview endpoint with our fixture bytes. All review
  // tokens, updates, stored versions, routing and diffs use the shipped app.
  await page.evaluate('(() => {const send=window.fetch.bind(window);window.fetch=(url,init)=>'+
    'url!=="/api/desktop/skills/folder" ? send(url,init) : !window.nextFolder ? Response.json({cancelled:true}) : '+
    'send("/api/desktop/skills/preview",{...init,body:JSON.stringify(window.nextFolder)})})()');
  await click('Choose folder…');
  await wait('No skills installed yet');
  await folder('Open with a wide shot.');
  await click('Choose folder…');
  await wait('Review quiet-story');
  const review = await page.evaluate(q(dialog)+'.innerText');
  for (const detail of ['MIT','Read','transcript','pacing.md','tools.js','Respect pauses.']) assert.ok(review.includes(detail),detail);
  await click('Install skill');
  assert.deepEqual(await state(),[]);
  await folder('Open on a detail.');
  await page.press(consent);
  await click('Install skill');
  await wait('installed and on');
  const [first] = await state();
  const file = root+'/userData/state/skills.json';
  const repaired = await readFile(file);
  assert.match(first.instructions,/wide shot/);
  assert.doesNotMatch(first.instructions,/detail|unused/);
  assert.deepEqual(first.omitted,['tools.js']);
  console.log('ok    Explicit consent, reviewed version retained despite a change at the source');

  await page.press(enabled);
  await wait('off. It stays installed.');
  await page.press(item);
  await click('Choose an updated folder…');
  await wait('Changed instructions');
  assert.match(await page.evaluate(q(dialog+' pre del')+'.textContent'),/wide shot/);
  assert.match(await page.evaluate(q(dialog+' pre ins')+'.textContent'),/detail/);
  await page.press(consent);
  await click('Update skill');
  await wait('updated and still off');
  const [updated] = await state();
  assert.equal(updated.enabled,false);
  assert.notEqual(updated.version,first.version);
  await page.close();
  await launch();
  await page.press(brief);
  await page.type('Make this quiet and cinematic.');
  const trigger = q('.nv-options [aria-label^="Skills"]');
  assert.match(await page.evaluate(trigger+'.ariaLabel'),/Auto/);
  await open();
  await page.press(item);
  await click('Roll back…');
  await wait('Changed instructions');
  assert.match(await page.evaluate(q(dialog+' pre del')+'.textContent'),/detail/);
  assert.match(await page.evaluate(q(dialog+' pre ins')+'.textContent'),/wide shot/);
  assert.equal((await state())[0].version,updated.version);
  await click('Roll back');
  await wait('Rolled back quiet-story');
  await click('Done');
  assert.deepEqual(await state(),[{...first,enabled:false}]);
  await page.press(enabled);
  await wait('is on.');
  await page.key('Escape');
  await page.waitFor(trigger+'.ariaLabel.includes("quiet-story")');
  await open();
  await page.press(item);
  await click('Remove…');
  await click('Remove skill');
  await wait('No skills installed yet');
  await page.key('Escape');
  await page.waitFor(trigger+'.ariaLabel.includes("Auto")');
  assert.deepEqual(await state(),[]);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Update, relaunch, rollback diff, disable, re-enable, automatic selection and removal');

  // A damaged optional library must not block built-in direction. Simulate
  // the file being repaired externally before the user opens Skills again.
  await page.close();
  const bin = root+'/.local/bin';
  await mkdir(bin,{recursive:true});
  const cli = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(bin+'/claude','#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  await writeFile(root+'/reply.json',JSON.stringify({reply:{text:'Open on the first take.',
    operations:[{op:'addClip',id:'first',src:'source1',in:0,out:2}]}}));
  await writeFile(file,'{');
  await launch();
  await pressText(page,'.cue-app-notice button','Continue');
  await page.choose('.nv-add',desktopSample(root));
  await page.press(brief);
  await page.type('Make a first cut.');
  await page.press('.nv-disclosure button');
  // A cold local scene analysis can outlast the default 15-second UI wait.
  await page.waitFor('!!document.querySelector(".cue-message-context pre, .cue-message-context [role=alert]")',
    {timeout:45000,what:'first-cut preview after footage analysis'});
  const prompt = await page.evaluate(q('.cue-message-context pre')+'?.textContent');
  assert.ok(prompt,await page.evaluate(q('.cue-message-context')+'.innerText'));
  assert.doesNotMatch(prompt,/Respect pauses|Open with a wide shot/);
  await page.press('[aria-label="Message Cue"]');
  await page.key('Enter');
  await page.waitFor('__studio.edit.clips.length===1 && !__studio.dirty && !__studio.saving');
  const sent = (await readFile(root+'/calls.jsonl','utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(c=>!c.status);
  assert.deepEqual(sent.map(c=>c.input.trim()),[prompt.trim()]);
  assert.equal(await readFile(file,'utf8'),'{');
  await writeFile(file,repaired);
  await open();
  await wait('quiet-story');
  assert.deepEqual(await state(),[first]);
  console.log('ok    Built-in review and cut despite a damaged library. File preserved and manager reopened after repair');
} catch (error) {
  if (page) console.error(await page.evaluate(q(dialog)+'?.innerText.slice(0,350)').catch(()=>''));
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
