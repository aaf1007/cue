// npm run build:desktop && node scripts/check-desktop-motion.mjs [--conversation] [--agent] [--export] [--screenshots]
// --launch-skill also reviews the public launch-video repository and installs
// the written guidance in the disposable profile. The provider stays mocked.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sleep} from './cdp.mjs';
import {cueRequest, inspectRequestImages, makeCueRoot, pressText, startCue} from './desktop-test.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const root = await makeCueRoot();
const evidence = await mkdtemp(path.join(tmpdir(),'cue-motion-check-'));
const publicSkill = process.argv.includes('--launch-skill');
const conversation = publicSkill || process.argv.includes('--conversation');
let launchInstructions;
const agent = conversation || process.argv.includes('--agent');
const screenshots = process.argv.includes('--screenshots');
const direct = conversation || process.argv.includes('--direct');
const kit = process.env.CUE_QA_KIT;
const unseen = process.argv.includes('--unseen');
const brand = unseen ? 'Northwind Labs' : 'Cue';
const opening = unseen ? [0,6,10,15,19,23,27,32,38] : [0,4,7,10,13,16,19,23,27];
const ready = '!!window.__studio?.edit && !__studio.dirty && !__studio.saving';
const dialog = 'dialog.motion-studio';
const brief = '[aria-label="Describe the motion"]';
const summary = '.motion-summary';
const prompt = conversation ? 'Recreate the Dusk demo for '+brand : 'Make a seven-second launch video for '+brand+' in the style of this reference, using my brand kit.';
const q = sel => 'document.querySelector('+JSON.stringify(sel)+')';
const exists = sel => '!!'+q(sel);
const value = (sel,v) => q(sel)+'?.value === '+JSON.stringify(v);
const ffmpeg = (args, input) => execFileSync('ffmpeg',['-nostdin','-v','error',...args],{input,maxBuffer:32*1024*1024});
const saved = async () => JSON.parse(await readFile(path.join(root,'videos',video.id,'edit.json'),'utf8'));
let page;
let video;

function fixture() {
  const reference = path.join(root,'Reference.mp4');
  const logo = path.join(root,'Product mark.png');
  const screen = path.join(root,'Screen.png');
  const starts = unseen ? [...opening,48,63,88,112,135,152,180] : [...opening,32,40,52,69,93,128,170];
  const colors = ['#4027bd','#f58a12','#037667','#69a2ff','#df2a79','#303128','#01f7ba','#ff304a'];
  if (unseen) colors.reverse();
  const parts = starts.map((frame,index) => {
    const duration = (starts[index+1]??210)-frame;
    const rgb = Buffer.from(colors[index%colors.length].slice(1),'hex');
    return Buffer.alloc(160*90*3*duration,rgb);
  });
  ffmpeg(['-f','rawvideo','-pix_fmt','rgb24','-s','160x90','-r','30','-i','pipe:0',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=7','-pix_fmt','yuv420p','-c:v','libx264','-c:a','aac',reference],Buffer.concat(parts));
  ffmpeg(['-f','lavfi','-i','color=c=white:s=120x120,drawbox=x=35:y=12:w=50:h=96:c=0xe34717:t=fill','-frames:v','1',logo]);
  ffmpeg(['-f','lavfi','-i','testsrc2=size=320x180','-frames:v','1',screen]);
  return {reference,logo,screen};
}

async function launch() {
  page = await startCue({root,staged:!process.argv.includes('--packaged'),headless:process.argv.includes('--headless')});
  await page.viewport(1440,855);
  console.log('Desktop',await page.evaluate('navigator.userAgent'));
}
async function capture(name) {
  if (screenshots) await writeFile(path.join(evidence,name+'.png'),await page.screenshot());
}
const button = (scope,label) => pressText(page,scope+' button',label);
async function fill(sel,text) {
  await page.press(sel);
  await page.key('a',4,['selectAll']);
  await page.send('Input.insertText',{text});
  await page.waitFor(value(sel,text));
}
async function openMotion() {
  await page.press('.studio-open');
  await button('.edit-studio nav','Motion');
  await page.waitFor(exists(dialog));
}
async function apply() {
  await button(summary,'Apply changes');
  await page.waitFor('!'+exists(dialog)+' && '+ready);
}
async function preview() {
  await button('.motion-generate','Preview locally');
  await page.waitFor(exists(summary),{timeout:45000,what:'local graphic review'});
}
async function installMock() {
  const dir = path.join(root,'.local/bin');
  await mkdir(dir,{recursive:true});
  const cli = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(dir,'codex'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
}
async function select(sel,option) {
  await page.evaluate(`{
    const item=${q(sel)};
    item.value=${JSON.stringify(option)};
    item.dispatchEvent(new Event('change',{bubbles:true}));
  }`);
  await page.waitFor(value(sel,option));
}

async function optIn() {
  await page.press('.cue-nav-footer .cue-nav-link');
  await button('.cue-settings-nav','Agent');
  await page.waitFor(q('.pref-providers [aria-label="Codex"]')+'?.innerText.includes("Signed in")');
  await page.press('.pref-providers [aria-label="Codex"]');
  await page.press('[aria-label="Allow frame sharing"]');
  await button('.cue-bar','Done');
  await page.waitFor(exists('.nv-page'));
}
const requests = async () => (await readFile(path.join(root,'calls.jsonl'),'utf8')).trim().split('\n')
  .map(line=>JSON.parse(line)).filter(item=>!item.status);
const reply = async (answer,gate) => writeFile(path.join(root,'reply.json'),JSON.stringify({reply:answer,gate}));
const outgoing = '.motion-outgoing';
const review = async () => {
  await button('.motion-generate','Review agent request');
  await page.waitFor(exists(outgoing+' pre'),{timeout:35000});
  return page.evaluate(q(outgoing+' pre')+'.textContent');
};
async function directChoices(original) {
  const options = '.motion-options';
  await page.waitFor(exists(options));
  assert.ok(await page.evaluate(q(options)+'.innerText.includes('+JSON.stringify(brand)+')'));
  await capture('brand');
  const art = '.ms-screen [data-motion-layer="mark"]';
  await button(options,'Just the logo');
  await page.waitFor(q(options+' [aria-pressed=true]')+'?.innerText==="Just the logo" && '+exists(art));
  assert.equal(await page.evaluate('!!'+q('.ms-screen [data-motion-layer^="rose"]')),false);
  await button(options,'Full scene');
  await page.waitFor(q(options+' [aria-pressed=true]')+'?.innerText==="Full scene"');
  await button(options,'Just the logo');
  await page.waitFor(q(options+' [aria-pressed=true]')+'?.innerText==="Just the logo"');
  await button(options,'Lock opening');
  await page.waitFor(q(options)+'?.innerText.includes("Softer") && '+exists('.ms-strip [aria-label^="Shot 1,"][aria-label$="locked"]'));
  await button(options,'You decide');
  await page.waitFor(q(options+' [aria-pressed=true]')+'?.innerText==="Softer"');
  await capture('sound');
  await button(options,'Handle the rest');
  await page.waitFor('!'+exists(options)+' && '+exists('.motion-studio [aria-label="Editing mode · Quick draft"]'));
  assert.deepEqual(await page.evaluate('__studio.edit'),original);
}

async function agentPreview(original,shots) {
  const artwork = {scenes:[{shot:1,name:'Wind rose',background:'#163337',params:{radius:85},layers:[
    {type:'circle',id:'rose',r:'radius',fill:'#fcbe2f',x:'w/2+250*cos(2*pi*(i/n+t))',y:'h/2+250*sin(2*pi*(i/n+t))',repeat:9},
  ]}]};
  await page.press('button[aria-label="Motion model"]');
  await page.press('.cue-model-menu:popover-open button[value="gpt-6.3-astra"]');
  if (unseen) {
    const trigger = 'button[aria-label="Motion model"]';
    const menu = '.cue-model-menu:popover-open';
    await page.press(trigger);
    await page.press(menu+' [aria-haspopup="menu"]');
    await page.waitFor(q(menu)+'?.ariaLabel==="Effort"');
    await page.waitFor('document.activeElement.matches(".cue-model-menu:popover-open [aria-checked=true]")');
    await page.key('End');
    await page.waitFor('document.activeElement.innerText==="Extra high"');
    await page.key('Enter');
    await page.waitFor(q(trigger)+'.innerText.includes("Extra high")');
    await page.press(trigger);
    await page.press(menu+' button[value="claude-opus-5-6"]');
    await page.waitFor(q(trigger)+'.value==="claude-opus-5-6"');
    assert.doesNotMatch(await page.evaluate(q(trigger)+'.innerText'),/Extra high/);
    await page.press(trigger);
    await page.press(menu+' button[value="gpt-6.3-astra"]');
    await page.waitFor(q(trigger)+'.innerText.includes("Extra high")');
  }
  const text = await review();
  if (unseen) assert.match(await page.evaluate(q(outgoing)+'.innerText'),/Extra high/);
  assert.ok(text.includes(prompt));
  if (direct) {
    assert.match(text,/Quick draft/);
    assert.match(text,/Introduce the brand with its real mark/);
  }
  assert.ok(!/pictures\/|\/Users\/|\.mp4|data:image|\.png|raw\//.test(text));
  const data = JSON.parse(text.split('\n').at(-1));
  assert.equal(data.measured.shots.length,shots);
  assert.equal(data.brand,brand);
  assert.ok(!data.measured.shots.some(item=>item.palette));
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),0);
  await button(outgoing,'Back to brief');
  await page.waitFor('!'+exists(outgoing));
  assert.deepEqual(await requests(),[]);
  const colors = '.mr-parts input[value="palette"]';
  const match = prompt+' I want the same coloring as the test video.';
  await fill(brief,match);
  await page.waitFor(q(colors)+'.checked');
  await page.press(colors);
  await fill(brief,match+' Keep the cuts.');
  assert.equal(await page.evaluate(q(colors)+'.checked'),false);
  await page.press(colors);
  await fill(brief,prompt);
  assert.equal(await page.evaluate(q(colors)+'.checked'),true);
  if (direct) {
    await page.press('.motion-brief [aria-label^="Editing mode"]');
    await page.press('.direction-menu:popover-open button:nth-of-type(2)');
  }
  const share = '.sb-share input';
  for (let i=0;i<6;i++) {
    await page.press(share);
    await page.waitFor(q(share)+'.checked');
    await page.press('[aria-label="Next reference shot"]');
  }
  await page.waitFor('!'+q(share)+'.disabled');
  assert.ok(await page.evaluate(q('.sb-share')+'.innerText.includes("6 selected")'));
  await button('.sb-share','Every shot · '+shots);
  await page.waitFor(q('.sb-share')+'.innerText.includes("'+shots+' selected")');
  await button('.sb-share','Motion detail · 128');
  await page.waitFor(q('.sb-share')+'.innerText.includes("128 selected")');
  await capture('coverage');
  const colorReview = await review();
  assert.ok(JSON.parse(colorReview.split('\n').at(-1)).measured.shots.every(shot=>shot.palette?.length));
  await page.waitFor('document.querySelectorAll(".motion-stills img").length===15');
  assert.match(await page.evaluate(q(outgoing)+'.innerText'),/128 reference stills in 15 sheets/);
  await capture('motion-sheets');
  await inspectRequestImages(page, '.motion-stills', capture);
  const permission = allowFrames => cueRequest(page,'/api/desktop/sharing',{method:'POST',body:{allowFrames,allowTranscript:false}});
  await permission(false);
  await permission(true);
  await button(outgoing,'Send to Codex');
  await page.waitFor(exists('.motion-status[role=alert]'));
  assert.deepEqual(await requests(),[]);
  assert.deepEqual(await page.evaluate('__studio.edit'),original);
  const gate=path.join(root,'hold');
  await writeFile(gate,'wait');
  await reply(artwork,'hold');
  await review();
  await button(outgoing,'Send to Codex');
  for (let i=0;i<150 && !(await requests()).length;i++) await sleep(50);
  assert.equal((await requests()).length,1,'Expected one held request');
  await button('.motion-status','Stop');
  await rm(gate);
  await page.waitFor('!'+exists(outgoing));
  assert.deepEqual(await page.evaluate('__studio.edit'),original);
  await reply(artwork);
  const sent = await review();
  if (direct) {
    assert.match(sent,/Direct with me/);
    assert.match(sent,/Introduce the brand with its real mark/);
  }
  const stills = await page.evaluate('[...document.querySelectorAll(".motion-stills img")].map(img=>img.src.split(",")[1])');
  assert.equal(stills.length,15);
  await button(outgoing,'Send to Codex');
  await page.waitFor(exists(summary),{timeout:45000});
  const calls = await requests();
  assert.equal(calls.length,2);
  assert.equal(calls[1].input.trim(),sent.trim());
  if (unseen) assert.equal(calls[1].args[calls[1].args.indexOf('--effort')+1],'xhigh');
  else assert.ok(!calls[1].args.includes('--effort'));
  assert.equal(calls[1].images.length,stills.length);
  stills.forEach((image,i)=>assert.ok(calls[1].images[i]===image,'Attachment '+(i+1)+' differs from the review'));
  assert.deepEqual(await page.evaluate('__studio.edit'),original);
  await page.waitFor(exists('.ms-strip [aria-label*="Wind rose"]'));
  await page.waitFor(q('.ms-detail')+'?.innerText.includes("Planned artwork")');
  assert.ok(await page.evaluate(q('.motion-checks')+'.innerText.includes("'+(shots-2)+' of '+shots+'")'));
  await button('.motion-checks','Inspect next shot');
  await page.waitFor(q('.ms-detail')+'?.innerText.includes("Fallback artwork") && '+value('[aria-label="Reference shot"]','1'));
  await page.press('[aria-label="Next reference shot"]');
  await page.waitFor(q('.ms-strip [aria-pressed=true]')+'?.ariaLabel.startsWith("Shot 3,")');
  await page.press('.ms-strip [aria-label^="Shot 1,"]');
  await page.waitFor(value('[aria-label="Reference shot"]','0')+' && '+q('.sb-stage video')+'?.readyState >= 2');
  await capture('agent');
  if (direct) await directChoices(original);
  await apply();
  const edit = await saved();
  assert.equal(edit.scenes[0].name,'Wind rose');
  assert.equal(edit.scenes[0].params.radius,85);
  assert.equal(edit.scenes.length,shots);
  assert.deepEqual(edit.clips,[]);
  assert.ok(!JSON.stringify(edit).includes('data:image'));
  console.log('ok    Revocation, 128 approved stills, stop in flight, clean retry, inspect and apply');
}

async function lockAndCancel(before) {
  await openMotion();
  assert.equal(await page.evaluate(q('.motion-kit .motion-fields input')+'.value'),brand,'Keep the approved brand after relaunch');
  await page.press('.ms-strip [aria-label^="Shot 1,"]');
  if (direct) await button('.cue-motion-inspector','Unlock scene');
  await select('.cue-motion-inspector select','mark');
  await button('.cue-motion-inspector','Lock layer');
  await button(summary,'Check changes');
  await page.waitFor(q(summary)+'?.innerText.includes("Apply changes")',{timeout:35000});
  await apply();
  const locked = await saved();
  const scene = locked.scenes[0];
  assert.equal(scene.layers.find(layer=>layer.id==='mark').locked,true);
  assert.deepEqual(locked.scenes.slice(1),before.scenes.slice(1));
  await openMotion();
  await page.press('.ms-strip [aria-label^="Shot 1,"]');
  await select('.cue-motion-inspector select','mark');
  await fill(brief,'Change only this layer to red.');
  await button('.motion-generate','Preview locally');
  await page.waitFor(q('.motion-status')+'?.innerText.match(/unlock/i)');
  await button('.cue-motion-inspector','Unlock layer');
  await page.key('Escape');
  await page.waitFor(q('[role="alert"]')+'?.innerText.includes("Discard")');
  await button('.motion-status','Keep editing');
  await page.key('Escape');
  await button('.motion-status','Discard changes');
  await page.waitFor('!'+exists(dialog));
  assert.deepEqual(await saved(),locked);
  console.log('ok    Manual layer lock, blocked revision, Escape, keep editing and discard');
}

async function reviewLaunchSkill() {
  const dialog = '.cue-skills';
  const repository = 'https://github.com/SiddDevZ/launch-video-skill';
  const shown = text=>page.waitFor(q(dialog)+'?.innerText.includes('+JSON.stringify(text)+')',{what:text,timeout:30000});
  await button('.cue-nav-list','Skills');
  await shown('No skills installed yet');
  await fill(dialog+' [aria-label="GitHub repository or skill folder"]',repository);
  await button(dialog,'Review link');
  await shown('Written guides only');
  const version = await page.evaluate(q(dialog+' code')+'.innerText');
  assert.match(version,/^[a-f0-9]{40}$/);
  await capture('launch-skill');
  await page.press(dialog+' input[required]');
  await button(dialog,'Install skill');
  await shown('installed and on');
  const [installed] = await cueRequest(page,'/api/desktop/skills');
  assert.equal(installed.version,version);
  assert.equal(installed.name,'launch-video');
  assert.ok(installed.instructions.length);
  assert.ok(installed.omitted.length);
  launchInstructions = installed.instructions;
  console.log('ok    Reviewed and installed launch-video in test profile',version,installed.instructions.length,'characters');
}

async function converse(built,shots) {
  const chat = '.cue-motion-thread';
  const input = chat+' [aria-label="Message Cue"]';
  const actions = '.mc-actions';
  const log = chat+' [role="log"]';
  const cut = '.mc-draft';
  const savedCut = await saved();
  const canClose = 'dispatchEvent(new Event("beforeunload", {cancelable:true}))';
  const shot = n=>'.ms-strip [aria-label^="Shot '+n+',"]';
  const gate = path.join(root,'hold');
  const sentCount = async n => {
    for (let i=0;i<200 && (await requests()).length<n;i++) await sleep(50);
    assert.equal((await requests()).length,n);
  };
  const contains = (sel,text) => q(sel)+'?.innerText.includes('+JSON.stringify(text)+')';
  const wait = text=>page.waitFor(contains(log,text),{timeout:35000,what:text});
  await wait(shots+' shots');
  await page.press('button[aria-label="Motion model"]');
  await page.press('.cue-model-menu:popover-open button[value="gpt-6.3-astra"]');
  await page.choose('.mc-assets button:first-child',kit?path.join(kit,'cue-mark.png'):built.logo);
  await wait('Logo added');
  await page.choose('.mc-assets button:last-child',kit?path.join(kit,'cue-editor.png'):built.screen);
  await wait('Images · 1');
  assert.ok(await page.evaluate('document.querySelectorAll(".mc-palette span").length')>=2);
  await capture('pitch');
  await fill(input,'Why does this shot work?');
  await page.waitFor(contains('.mc-scope','Reference shot 3'));
  await button(actions,'Review question');
  await page.waitFor(contains(outgoing,'Reference shot 3'));
  const focus = JSON.parse((await page.evaluate(q(outgoing+' pre')+'.textContent')).split('\n').at(-1));
  assert.equal(focus.referenceShot,3);
  assert.equal(focus.measured.shots[2].shot,3);
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),0);
  await capture('reference-question');
  await button(outgoing,'Back to chat');
  await button('.sb-share','Every shot · '+shots);
  await page.waitFor(contains('.sb-share',shots+' selected'));
  await fill(input,'Hold the final shot.');
  await page.press(chat+' [aria-label="Close draft"]');
  await page.waitFor('!'+exists(chat)+' && '+exists('[aria-label="Review motion brief"]'));
  assert.equal(await page.evaluate(q('.cue-composer textarea')+'.value'),prompt+'\nHold the final shot.');
  await page.press('[aria-label="Review motion brief"]');
  await page.waitFor(value(input,'Hold the final shot.'));
  await wait('Logo added');
  await wait('Images · 1');
  await wait(shots+' shots');
  await page.waitFor(contains('.sb-share','0 selected'));
  await fill(input,'');
  await button(log,'Match its colors');
  await wait('Keep the rhythm');
  await fill(input,'yeah');
  await page.key('Enter');
  await wait('name alone');
  await wait('I’ll cut on the same beats');
  assert.equal((await page.evaluate(q(log)+'.innerText')).split('I found '+shots+' shots').length,2);
  await capture('refinements');
  await fill(input,'No');
  await page.key('Enter');
  await wait('What should the line under the name say?');
  await fill(input,'Cut by feel.');
  await page.key('Enter');
  await wait('I’ll close on “Cut by feel.”');
  await capture('copy');
  await fill(input,'Let the last frame breathe.');
  await button('.sb-share','Motion detail · 128');
  await button(actions,'Review draft');
  await page.waitFor(exists(outgoing+' pre'),{timeout:35000});
  const sent = await page.evaluate(q(outgoing+' pre')+'.textContent');
  if (publicSkill) {
    assert.ok(sent.includes(JSON.stringify(launchInstructions)),'Use the exact reviewed guidance');
    assert.match(await page.evaluate(q(outgoing)+'.innerText'),/launch-video · lead/);
  } else assert.ok(sent.includes('Introduce the brand with its real mark'));
  const request = JSON.parse(sent.split('\n').at(-1));
  assert.equal(request.copy,'Cut by feel.');
  assert.equal(request.brand,brand);
  assert.equal(request.assets.length,2);
  assert.ok(request.measured.shots.every(shot=>shot.palette?.length));
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),15);
  assert.deepEqual(await requests(),[]);
  await capture('chat-review');
  await inspectRequestImages(page,'.motion-stills',capture);
  assert.deepEqual(await requests(),[]);
  await button(outgoing,'Back to chat');
  await page.waitFor(value(input,'Let the last frame breathe.'));
  await button(actions,'Review draft');
  await page.waitFor(exists(outgoing+' pre'),{timeout:35000});
  await writeFile(gate,'wait');
  await reply({scenes:[]},'hold');
  await button(outgoing,'Send to Codex');
  await sentCount(1);
  await button('.mc-progress','Stop');
  await rm(gate);
  await page.waitFor(value(input,'Let the last frame breathe.'));
  await button(actions,'Review draft');
  await page.waitFor(exists(outgoing+' pre'),{timeout:35000});
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),15);
  await reply({scenes:[{shot:1,name:'Wind rose',background:'#163337',layers:[
    {type:'circle',id:'rose',r:90,fill:'#fcbe2f',x:'w/2',y:'h/2'},
  ]}]});
  await button(outgoing,'Send to Codex');
  await wait('Just the logo');
  const generated = await requests();
  assert.equal(generated[0].images.length,15);
  assert.equal(generated[1].input.trim(),sent.trim());
  assert.equal(await page.evaluate('document.querySelectorAll(".ms-strip button").length'),shots);
  await capture('chat-draft');
  assert.equal(await page.evaluate(canClose),false,'Warn before quitting with an unaccepted draft');
  assert.ok(await page.evaluate(contains('.topbar-status','Preview')));
  await page.press('.ms-screen [aria-label="Play video"]');
  await page.waitFor('parseFloat('+q('.ms-top time')+'.innerText) > .65');
  await page.press('.ms-screen [aria-label="Pause video"]');
  await page.waitFor(exists('.ms-strip [aria-pressed=true][aria-current="time"]'));
  const watching = await page.evaluate(q('.ms-strip [aria-current="time"] .ms-index')+'.innerText');
  assert.notEqual(watching,'1');
  await page.waitFor(contains('.mc-scope','Shot '+watching+' ·'));
  await page.press(shot(1));
  // Let the editor release mouse-clicked controls before using the arrows.
  await page.evaluate('new Promise(done=>setTimeout(done,0))');
  assert.ok(await page.evaluate('!!document.activeElement.closest(".ms-strip")'),'Clicking a draft shot keeps the strip ready for arrow keys');
  await page.key('ArrowRight');
  await page.waitFor(contains('.mc-scope','Shot 2 ·'));
  await page.key('Home');
  await page.waitFor(contains('.mc-scope','Shot 1 ·'));
  await fill(input,'Keep these unsent words.');
  await page.press('.cue-nav-footer .cue-nav-link');
  await page.waitFor(exists('.mc-leave[open]'));
  await capture('leave');
  await button('.mc-leave','Keep editing');
  await page.waitFor(value(input,'Keep these unsent words.'));
  assert.deepEqual(await saved(),savedCut);
  await fill(input,'Just the logo');
  await page.key('Enter');
  await wait('Softer');
  await button(cut,'Lock shot');
  await fill(input,'Softer');
  await page.key('Enter');
  await wait('with “Softer”');
  await fill(input,'Make the background red.');
  await button(actions,'Try locally');
  await page.waitFor(contains('.cue-chat-error','Unlock'));
  await fill(input,'Why this background?');
  await button(actions,'Review question');
  await page.waitFor(exists(outgoing+' pre'));
  assert.match(await page.evaluate(q(outgoing+' pre')+'.textContent'),/Return only \{"text"/);
  await writeFile(gate,'wait');
  await reply({text:'The mark reads clearly on a dark field.',background:'#b03030'},'hold');
  await button(outgoing,'Send to Codex');
  await sentCount(3);
  await page.waitFor(contains('.topbar-status','Considering your question'));
  await page.press('.cue-nav-footer .cue-nav-link');
  await page.waitFor(exists('.mc-leave[open]'));
  await button('.mc-leave','Keep editing');
  await rm(gate);
  await wait('The mark reads clearly');
  await page.press(shot(3));
  await page.press('.mc-reference > summary');
  await page.waitFor(value('[aria-label="Reference shot"]','2'));
  await page.waitFor('!'+q('.sb-share input')+'?.disabled');
  assert.equal(await page.evaluate(exists('.sb-cuts')),false);
  await page.press('.sb-share input');
  await page.waitFor(contains('.sb-share','1 selected'));
  await page.press('.mc-reference > summary');
  await fill(input,'How could this shot stand out?');
  await button(actions,'Review question');
  await page.waitFor(contains(outgoing,'Shot 3 ·'));
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),1);
  const third = JSON.parse((await page.evaluate(q(outgoing+' pre')+'.textContent')).split('\n').at(-1));
  const advice = 'Shot 1 already sets the pace, so keep it. Change the background to blue here.';
  await reply({text:advice});
  await button(outgoing,'Send to Codex');
  await wait(advice);
  await button(log,'Ask a follow-up');
  await page.waitFor(contains('.mc-scope','Quoting last reply · Shot 3'));
  await fill(input,'Why?');
  await button(actions,'Review question');
  await page.waitFor(contains(outgoing,'Quoted reply'));
  const quoted = JSON.parse((await page.evaluate(q(outgoing+' pre')+'.textContent')).split('\n').at(-1));
  assert.equal(quoted.request,'Why?');
  assert.equal(quoted.suggestion,advice);
  assert.deepEqual(quoted.selection,third.selection);
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),0);
  await capture('follow-up');
  await button(outgoing,'Back to chat');
  await button(log,'Cancel follow-up');
  await page.waitFor(value(input,'Why?'));
  await button(actions,'Review question');
  await page.waitFor(contains(outgoing,'Shot 3 ·'));
  assert.equal(JSON.parse((await page.evaluate(q(outgoing+' pre')+'.textContent')).split('\n').at(-1)).suggestion,undefined);
  await button(outgoing,'Back to chat');
  await fill(input,'');
  await button(log,'Use this direction');
  await page.waitFor(contains('.mc-scope','Shot 3 ·'));
  await button(actions,'Review change');
  await page.waitFor(contains(outgoing,'Shot 3 ·'));
  const use = JSON.parse((await page.evaluate(q(outgoing+' pre')+'.textContent')).split('\n').at(-1));
  assert.equal(use.suggestion,advice);
  assert.equal(await page.evaluate('document.querySelectorAll(".motion-stills img").length'),0);
  assert.equal(use.request,'Use the suggested background.');
  assert.deepEqual(use.selection,third.selection);
  assert.ok(await page.evaluate(q(shot(1))+'.disabled'));
  await button(outgoing,'Back to chat');
  await fill(input,'Do that.');
  await button(actions,'Review change');
  await page.waitFor(contains(outgoing,'Shot 3 ·'));
  await reply({background:'#1452bb'});
  await button(outgoing,'Send to Codex');
  await page.waitFor(value(input,''));
  await page.press(shot(5));
  await fill(input,'Keep shot two as it is and change this shot’s background to #18a28e.');
  await page.waitFor(contains('.mc-scope','Shot 5 ·'));
  await button(actions,'Try locally');
  await page.waitFor(value(input,''));
  await fill(input,'Change shot thirteen’s background to #34aabb.');
  await page.waitFor(contains('.mc-scope','Shot 13 ·'));
  await button(actions,'Try locally');
  await page.waitFor(value(input,''));
  await fill(input,'Make shot seven #217790.');
  await button(actions,'Try locally');
  await wait('#217790');
  await capture('chat-revise');
  await page.press(shot(4));
  await button(cut,'Lock shot');
  await button(cut,'Undo change');
  await wait('restored the previous draft');
  assert.ok(await page.evaluate(exists(shot(4)+'[aria-label$="locked"]')));
  await fill(input,'Change shot four’s background to blue.');
  await button(actions,'Try locally');
  await page.waitFor(contains('.cue-chat-error','Unlock'));
  await fill(input,'Make shot seven’s background #217790.');
  await button(actions,'Review change');
  await page.waitFor(exists(outgoing+' pre'));
  await reply({background:'#217790'});
  await button(outgoing,'Send to Codex');
  await page.waitFor(contains('.mc-scope','Shot 7')+' && '+value(input,''));
  assert.deepEqual((await requests()).map(r=>r.images.length),[15,15,0,1,0,0]);
  assert.deepEqual(await saved(),savedCut);
  await button(cut,'Discard');
  await button(cut,'Keep editing');
  await fill(input,'Maybe a different ending');
  await button(cut,'Keep draft');
  await page.waitFor('!'+exists(chat)+' && '+ready);
  assert.equal(await page.evaluate(q('.cue-composer textarea')+'.value'),'Maybe a different ending');
  assert.equal(await page.evaluate(canClose),true,'Keeping the draft releases its quit warning');
  const {scenes} = await saved();
  assert.equal(scenes[6].background,'#217790');
  assert.equal(scenes[2].background,'#1452bb');
  assert.equal(scenes[3].locked,true);
  assert.equal(scenes[4].background,'#18a28e');
  assert.notEqual(scenes[1].background,'#18a28e');
  assert.equal(scenes[12].background,'#34aabb');
  assert.equal((await saved()).scenes[0].background,'#163337');
  await page.waitFor(contains('.cue-chat-thread','applied this draft'));
  console.log('ok    Chat pitch, 128 stills, review, draft, decisions, locked question, local and model revisions and Keep');
}

async function referenceStrip(shots) {
  const button = '.sb-strip button';
  const selected = '[aria-label="Reference shot"]';
  assert.equal(await page.evaluate('document.querySelectorAll(".sb-strip button").length'),shots);
  await page.waitFor('document.querySelectorAll(".sb-strip [data-ready]").length>=4');
  await page.press(button+':nth-child(3)');
  await page.waitFor(value(selected,'2'));
  await page.key('ArrowRight');
  await page.waitFor(value(selected,'3'));
  await page.key('End');
  await page.waitFor(value(selected,String(shots-1))+' && '+exists(button+':last-child [data-ready]'));
  await page.key('Home');
  await page.waitFor(value(selected,'0'));
  await page.press('[aria-label="Play reference"]');
  await page.waitFor(q('.sb-stage video')+'.currentTime>.4');
  await page.press('[aria-label="Pause reference"]');
  await page.waitFor(q('.sb-stage video')+'.paused');
  await page.press(button+':nth-child(3)');
  await page.waitFor(value(selected,'2')+' && !'+q('.sb-stage video')+'.seeking');
  assert.equal(await page.evaluate('document.querySelector(".sb-share input")?.checked ?? false'),false);
  console.log('ok    Local reference strip, last and first frame, playback and no sharing by navigation');
}

async function compose() {
  if (agent) await optIn();
  const built = fixture();
  const source = process.env.CUE_DUSK ?? built.reference;
  if (!conversation && (agent || !direct)) {
    await page.press('.nv-options button[aria-label^="Editing mode"]');
    await page.press('.direction-menu:popover-open button:first-of-type');
  }
  await fill('[aria-label="Describe your video"]',prompt);
  await page.choose('.nv-reference',source);
  await page.waitFor(exists('[aria-label="Remove reference"]'));
  const mode = conversation || (direct && !agent) ? 'Direct with me' : 'Quick draft';
  assert.ok(await page.evaluate(exists('.nv-options [aria-label="Editing mode · '+mode+'"]')));
  await page.press('.nv-create');
  await page.waitFor(exists('.cue-motion-thread'),{timeout:30000});
  await page.waitFor(exists('.motion-player [aria-label="Reference shot"]'),{timeout:45000});
  assert.equal(await page.evaluate(exists(dialog)),false);
  await page.waitFor(q('.sb-stage video')+'?.readyState >= 2');
  const library = await cueRequest(page,'/api/desktop/library');
  video = library.videos[0];
  const shots = await page.waitFor('document.querySelectorAll(\'[aria-label="Reference shot"] option\').length',{timeout:45000});
  assert.ok(shots>=opening.length,'Rapid cuts were lost');
  await referenceStrip(shots);
  await capture('conversation');
  if (conversation) await converse(built,shots);
  else await studioDraft(built,shots);
  return verifyDraft(shots,source);
}
async function studioDraft(built,shots) {
  await page.press('[aria-label="Advanced controls"]');
  await page.waitFor(exists(dialog),{timeout:30000});
  await page.waitFor(value(brief,prompt));
  await page.waitFor(exists('[aria-label="Next reference shot"]'),{timeout:45000});
  await page.press('[aria-label="Next reference shot"]');
  await page.waitFor(value('[aria-label="Reference shot"]','1'));
  await capture('storyboard');
  const field = '.motion-kit .motion-fields input:first-of-type';
  assert.equal(await page.evaluate(q(field)+'.value'),brand);
  if (unseen) {
    await fill(field,'Northwind Studio');
    await fill(brief,prompt+' Hold the title.');
    assert.equal(await page.evaluate(q(field)+'.value'),'Northwind Studio');
    await fill(field,brand);
  }
  await fill('.motion-kit input[placeholder="Optional closing line"]','Cut by feel.');
  await page.choose('.motion-kit .studio-actions button:first-child',kit?path.join(kit,'cue-mark.png'):built.logo);
  await page.waitFor(q('.motion-kit select')+'?.value.startsWith("pictures/")');
  await page.choose('.motion-kit .studio-actions button:last-child',kit?path.join(kit,'cue-editor.png'):built.screen);
  await page.waitFor(exists('.motion-pictures img'));
  await capture('setup');
  const original = await page.evaluate('__studio.edit');
  assert.deepEqual(original.clips,[]);
  if (agent) await agentPreview(original,shots);
  else {
    await preview();
    await capture('proposal');
    assert.equal(await page.evaluate('document.querySelectorAll(".ms-strip button").length'),shots);
    assert.deepEqual(await page.evaluate('__studio.edit'),original);
    if (direct) await directChoices(original);
    await apply();
  }
}
async function verifyDraft(shots,source) {
  await page.waitFor('__studio.edit.scenes?.length > 8 && '+ready);
  const after = await saved();
  assert.equal(after.scenes.length,shots);
  if (direct) {
    assert.equal(after.scenes[0].locked,true);
    assert.ok(after.scenes[0].layers.some(l=>l.hidden));
    assert.ok(after.sounds[0].volume < .28);
    assert.equal(await page.evaluate('__studio.undoDepth'),1);
    console.log('ok    Opening, lock and sound choices in one edit');
  }
  assert.deepEqual(after.scenes.slice(0,9).map(scene=>scene.from),opening);
  assert.ok(after.scenes.at(-1).frames>=15);
  assert.ok(after.scenes.at(-1).layers.some(layer=>layer.text===brand));
  assert.ok(after.scenes.at(-1).layers.some(layer=>layer.text==='Cut by feel.'));
  assert.equal(after.scenes.at(-1).from+after.scenes.at(-1).frames,210);
  assert.deepEqual(after.sounds.slice(0,8).map(sound=>Math.round(sound.start*30)),opening.slice(1));
  assert.deepEqual(after.clips,[]);
  assert.ok(!JSON.stringify(after).includes(path.basename(source)));
  assert.equal(after.width,1920);
  assert.equal(after.height,1080);
  console.log('ok   ',after.scenes.length,'shots with',after.sounds.length,'ticks on an empty timeline');
  return after;
}
async function revise(before) {
  await openMotion();
  assert.equal(await page.evaluate(q('.motion-kit .motion-fields input')+'.value'),brand,'Keep the approved brand for a revision');
  await fill(brief,'Change only shot seven’s background to blue.');
  await preview();
  await capture('revision');
  await apply();
  const expected = structuredClone(before);
  expected.scenes[6].background='#2563eb';
  assert.deepEqual(await saved(),expected);
  await page.key('z',4);
  await page.waitFor('__studio.edit.scenes?.[6].background!== "#2563eb" && '+ready);
  assert.deepEqual(await saved(),before);
  await page.key('z',12);
  await page.waitFor('__studio.edit.scenes?.[6].background=== "#2563eb" && '+ready);
  assert.deepEqual(await saved(),expected);
  assert.deepEqual(page.errors,[]);
  await page.close();
  await launch();
  await page.waitFor(ready+' && __studio.edit.scenes?.length > 8',{timeout:30000});
  assert.deepEqual(await page.evaluate('__studio.edit'),expected);
  if (direct) {
    await page.press('[aria-label="Decisions and locks"]');
    await page.waitFor(q('.cue-decisions')+'?.innerText.includes("Just the logo") && '+q('.cue-decisions')+'?.innerText.includes("Softer")');
    await page.key('Escape');
  }
  console.log('ok    Shot seven only, undo, redo, save and full relaunch');
  return expected;
}

async function drawOnMotion(edit) {
  await page.waitFor(exists('.cue-cut-head .tb-frame'));
  await page.evaluate('__studio.player.seekTo(195)');
  await page.waitFor('__studio.frame === 195');
  await button('.cue-cut-head','Draw');
  const pad = await page.point('.ink-frame');
  await page.drag(pad.x-50, pad.y, pad.x+50, pad.y+10);
  await page.waitFor(exists('.ink-pad path'));
  await button('.freehand','Done');
  await page.waitFor('__studio.edit.texts.some(t => t.kind === "drawing") && '+ready);
  const changed = await saved();
  const drawing = changed.texts.find(t => t.kind === 'drawing');
  assert.equal(drawing.clip,undefined);
  assert.equal(Math.round(drawing.start * edit.fps),195);
  assert.equal(Math.round(drawing.dur * edit.fps),15);
  assert.equal(drawing.ink.strokes.length,1);
  assert.deepEqual(changed.scenes,edit.scenes);
  await page.key('z',4);
  await page.waitFor('!__studio.edit.texts.some(t => t.kind === "drawing") && '+ready);
  assert.deepEqual(await saved(),edit);
  console.log('ok    Draw on a motion-only timeline, save and undo');
}

const width = 128;
const height = 72;
const samples = width*height*3;
function rgb(input,bytes) {
  return ffmpeg([...input,'-vf','scale='+width+':'+height+':flags=area','-pix_fmt','rgb24','-f','rawvideo','-'],bytes);
}

async function comparePreview(file,edit) {
  if (screenshots) await copyFile(file,path.join(evidence,'film.mp4'));
  const rgbFrames = rgb(['-i',file]);
  assert.equal(rgbFrames.length,samples*210,'MP4 length');
  const pcm = ffmpeg(['-i',file,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']);
  const peaks = Array.from({length:210},(_,f)=>{
    let max = 0;
    for(let i=f*3200; i<Math.min(pcm.length,(f+1)*3200); i+=2) max=Math.max(max,Math.abs(pcm.readInt16LE(i)));
    return max;
  });
  for(const frame of opening.slice(1)) {
    assert.ok(peaks[frame]>1000 || peaks[frame+1]>1000,'Missing original tick at frame '+frame);
  }
  assert.ok(Math.max(...peaks.slice(-12))<100,'Unexpected sound at the end');
  const checks = [...edit.scenes.map(scene=>scene.from),209];
  const errors = [];
  for(const f of checks) {
    const scene = edit.scenes.findLast(item=>item.from<=f);
    await page.evaluate('__studio.player.seekTo('+f+')');
    const svg = q('.player-wrap [data-motion-scene="'+scene.id+'"]');
    await page.waitFor('__studio.frame==='+f+' && !!'+svg);
    const box = await page.evaluate(`(async () => {
      const frame=${svg};
      await document.fonts.ready;
      await Promise.all([...frame.querySelectorAll('img')].map(img=>img.decode()));
      await new Promise(resolve=>setTimeout(resolve,40));
      const {x,y,width,height}=frame.getBoundingClientRect();
      return {x,y,width,height};
    })()`);
    assert.ok(box.width>200 && box.height>100);
    const png=await page.screenshot(box);
    const preview=rgb(['-f','image2pipe','-i','pipe:0'],png);
    const movie=rgbFrames.subarray(f*samples,(f+1)*samples);
    assert.equal(preview.length,samples);
    let error=0;
    for(let i=0;i<samples;i++) error+=Math.abs(preview[i]-movie[i]);
    errors.push(+(error/samples).toFixed(2));
    if(screenshots) await writeFile(path.join(evidence,'preview-'+f+'.png'),png);
  }
  console.log('Preview and export mean absolute RGB errors at cuts and final frame',JSON.stringify(errors));
  assert.ok(Math.max(...errors)<10,'Preview and export differ by more than 10 levels per channel');
  console.log('ok    Compared',checks.length,'frames, 8 opening ticks and a silent ending');
}

try {
  console.log('Profile',root,'evidence',evidence);
  await installMock();
  await launch();
  if (publicSkill) {
    await reviewLaunchSkill();
    await page.close();
    await launch();
  } else if (agent && direct) {
    const url = '/api/desktop/skills';
    const text = '---\nname: launch\ndescription: Brand reveal launch specialist.\n---\nIntroduce the brand with its real mark.';
    const {token} = await cueRequest(page,url+'/preview',{method:'POST',body:{folder:'brand',files:[{path:'SKILL.md',text}]}});
    await cueRequest(page,url,{method:'POST',body:{action:'install',token}});
    await page.close();
    await launch();
  }
  const original = await compose();
  const edit = await revise(original);
  await capture('reopened');
  await drawOnMotion(edit);
  if (process.argv.includes('--export')) {
    const file = await exportDesktopCut(page,'/api/project/'+video.id,path.join(root,'videos',video.id));
    console.log('Exported',file);
    await comparePreview(file,edit);
    assert.deepEqual(await saved(),edit);
  }
  if (agent) await lockAndCancel(edit);
  assert.deepEqual(page.errors,[]);
} catch (error) {
  if (page) {
    await writeFile(path.join(evidence,'failure.png'),await page.screenshot().catch(()=>Buffer.alloc(0)));
    console.error(await page.evaluate('document.body.innerText.slice(-2200)').catch(()=>''),page.errors);
  }
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true});
  if (!screenshots) await rm(evidence,{recursive:true,force:true});
}
