// Local team timeline, invitation and round-trip through the packaged editor.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {exportDesktopCut} from './desktop-motion.mjs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeCueRoot,pressText,startCue} from './desktop-test.mjs';

const root=await makeCueRoot();
const bin=path.join(root,'.local/bin');
const shots=await mkdtemp(path.join(tmpdir(),'cue-teams-'));
const log=path.join(root,'calls.jsonl');
const calls=async()=> (await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(call=>!call.status);
const saveScript=script=>writeFile(path.join(root,'reply.json'),JSON.stringify(script));
const field='textarea[aria-label="Message team"]';
const state='JSON.parse(localStorage.getItem("cue.teams.v1")).teams[0]';
let page;
async function launch() {
  page=await startCue({root,headless:true,staged:!process.argv.includes('--packaged')});
  await page.viewport(1320,815);
  await pressText(page,'.cue-nav-link','Teams');
}
const click=text=>pressText(page,'button',text);
const wait=text=>page.waitFor('document.body.innerText.includes('+JSON.stringify(text)+')',{timeout:15000,what:text});
const snap=async name=>writeFile(path.join(shots,name+'.png'),await page.screenshot());
const model=async (name,id)=>{
  await page.press('button[aria-label="Model for '+name+'"]');
  await page.press('.cue-model-menu:popover-open button[value="'+id+'"]');
};
const say=async text=>{
  await page.press(field);
  await page.type(text);
  await click('Send');
};
const output=value=>page.evaluate(`(()=>{
  const select=(document.querySelector('dialog[open]')??document).querySelector('select[aria-label="Team output"]');
  select.value=${JSON.stringify(value)};
  select.dispatchEvent(new Event('change',{bubbles:true}));
})()`);

try {
  await mkdir(bin,{recursive:true});
  await writeFile(log,'');
  const cli=await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(bin,'codex'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  await launch();
  await wait('Create a team');
  await snap('welcome');
  await click('Create a team');
  await page.press('input[aria-label="Team name"]');
  await page.type('Field notes');
  await model('Director','gpt-6.3-astra');
  await model('Editor','gpt-6-luna');
  const visible=await page.evaluate('document.querySelector("dialog footer").getBoundingClientRect().bottom<=document.querySelector("dialog").getBoundingClientRect().bottom');
  assert.ok(visible,'The team form must keep its actions on screen.');
  assert.ok(await page.evaluate(`document.querySelector('dialog input[type=number]').closest('label').nextElementSibling
    .getBoundingClientRect().bottom<=document.querySelector('dialog footer').getBoundingClientRect().top`),'Threshold text should fit above the controls.');
  await snap('setup');
  await click('Create team');
  await wait('Field notes');
  assert.equal((await calls()).length,0);
  const draft={title:'Small worlds',shots:[{text:'Who left these tracks?',seconds:2},
    {text:'Look at the tail marks',seconds:3},{text:'A river otter',seconds:2}]};
  const invite={name:'Hook',instructions:'Test the first line for clarity and curiosity.'};
  await saveScript({byGuidance:[
    {contains:'"name":"Director","instructions":',reply:{text:'Start on the tracks. @Editor, save the answer for the end.',invite}},
    {contains:'"name":"Editor","instructions":',reply:{text:'Three short beats. Keep the reveal for the final two seconds.',draft}},
  ]});
  await output('review');
  await say('Make a short video about an otter. Let people guess the animal.');
  await wait('Create project');
  const sent=await calls();
  assert.equal(sent.length,2);
  assert.ok(sent[0].args.includes('gpt-6.3-astra') && sent[1].args.includes('gpt-6-luna'));
  assert.ok(sent.every(call=>!call.files.length && !call.images.length));
  assert.match(sent[1].input,/Start on the tracks/);
  assert.doesNotMatch(sent[1].input,/Test the first line/);
  assert.equal(await page.evaluate(state+'.settings.bots.length'),2);
  const videos=()=>page.evaluate('fetch("/api/desktop/library").then(r=>r.json()).then(x=>x.videos)');
  assert.deepEqual(await videos(),[]);
  await snap('chat');
  await click('Review bot');
  assert.equal(await page.evaluate('document.querySelector("dialog .cue-model-trigger").value'),'gpt-6.3-astra');
  await snap('invitation');
  await page.key('Escape');
  assert.equal(await page.evaluate(state+'.settings.bots.length'),2);
  await click('Review bot');
  await model('Hook','gpt-6-luna');
  await click('Approve and add');
  assert.equal(await page.evaluate(state+'.settings.bots.length'),3);
  assert.equal((await calls()).length,2);
  await click('Create project');
  await wait('Open video');
  await snap('project');
  const [video]=await videos();
  assert.ok(video && video.title===draft.title);
  console.log('Two chosen models, explicit invitation, and a separate, approved project. No footage or extra model call.');
  await click('Open video');
  await page.waitFor('window.__studio?.edit?.scenes?.length===3');
  const saved=await page.evaluate('__studio.edit.scenes.map(s=>[s.from,s.frames])');
  assert.deepEqual(saved,[[0,60],[60,90],[150,60]]);
  await page.evaluate('__studio.player.seekTo(26)');
  await page.waitFor('__studio.frame===26 && document.querySelector(".player-wrap [data-motion-scene]")?.getAttribute("viewBox")==="0 0 1080 1920"');
  await snap('editor');
  assert.equal(await page.evaluate('document.querySelector(".cue-desktop").dataset.view'),'timeline');
  assert.ok(await page.evaluate('!!document.querySelector(".cue-timeline.side-video .tl-motion")'));
  if (process.argv.includes('--export')) {
    const movie=await exportDesktopCut(page,'/api/project/'+video.id,path.join(root,'videos',video.id));
    const size=108*192*3;
    const rgb=execFileSync(path.resolve('dist/desktop/tools/ffmpeg'),['-nostdin','-v','error','-i',movie,
      '-vf','scale=108:192:flags=area','-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:size*211});
    assert.equal(rgb.length,size*210);
    for (let frame=0;frame<210;frame++) {
      const [r,g,b]=rgb.subarray(frame*size,frame*size+3);
      assert.ok(frame<60 ? b>180 && r<70 : frame<150 ? r>230 && g>200 : r<60 && g<70,'Wrong card at frame '+frame);
    }
    for(const frame of [26,99,180]) {
      const base=frame*size;
      const pixels=[];
      for(let y=45;y<147;y++) for(let x=0;x<108;x++) {
        if (Math.abs(rgb[base+(y*108+x)*3]-rgb[base])>90) pixels.push(x);
      }
      assert.ok(pixels.length>55 && Math.abs(Math.min(...pixels)+Math.max(...pixels)-107)<9,'Missing or off-center text at '+frame);
    }
    console.log('Verified all 210 exported card frames and centered text on each shot.');
  }
  await page.press('.tl-motion button[aria-label="Shot 1 · Who left these tracks?"]');
  await page.waitFor('!!document.querySelector(".cue-motion-inspector select")');
  await page.evaluate(`(()=>{
    const layer=document.querySelector('.cue-motion-inspector select');
    layer.value='line-0';
    layer.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await page.waitFor('!!document.querySelector(".cue-motion-inspector .mi-full input")');
  const textBox='.cue-motion-inspector .mi-full input';
  await page.press(textBox);
  await page.key('a',4,['selectAll']);
  await page.type('Whose');
  await page.key('Enter');
  await pressText(page,'.motion-summary button','Check changes');
  await wait('Apply changes');
  await snap('editing');
  await pressText(page,'.motion-summary button','Apply changes');
  const edited='window.__studio?.edit?.scenes?.[0].layers[0].text==="Whose" && !__studio.dirty && !__studio.saving';
  await page.waitFor(edited,{timeout:15000});
  const stored=JSON.parse(await readFile(path.join(root,'videos',video.id,'edit.json'),'utf8'));
  assert.equal(stored.scenes[0].layers[0].text,'Whose');
  assert.deepEqual(page.errors,[]);
  await page.close();
  page=undefined;
  await launch();
  await wait('Open video');
  await click('Open video');
  await page.waitFor(edited,{timeout:15000});
  await page.press('button[aria-label="Back to Field notes"]');
  await wait('Open video');
  assert.equal(await page.evaluate(state+'.settings.bots.length'),3);
  assert.equal((await videos()).length,1);
  assert.equal((await calls()).length,2);
  await page.viewport(1024,680);
  await snap('narrow');
  console.log('Changed a title with the motion inspector and reopened the saved edit after a full relaunch.');
  const gate=path.join(root,'hold');
  await writeFile(gate,'');
  await saveScript({reply:{text:'Must not appear.'},gate:'hold'});
  await say('@Hook evaluate the first line');
  for(let i=0;i<180 && (await calls()).length<3;i++) await delay(50);
  assert.equal((await calls()).length,3);
  await click('Stop');
  await rm(gate);
  await wait('Stopped.');
  assert.equal(await page.evaluate(state+'.rounds.at(-1).lines.length'),0);
  assert.equal((await calls()).length,3);
  console.log('Stopped a targeted request without saving a reply or calling a second bot.');
  const restartLate=async()=>{
    assert.deepEqual(page.errors,[]);
    await page.close();
    page=undefined;
    const file=path.join(root,'browser-storage.json');
    const storage=JSON.parse(await readFile(file,'utf8'));
    const data=JSON.parse(storage['cue.teams.v1']);
    data.teams[0].routine.next=Date.now()-14*86400000;
    storage['cue.teams.v1']=JSON.stringify(data);
    await writeFile(file,JSON.stringify(storage));
    await launch();
  };
  await page.evaluate('document.documentElement.dataset.theme="dark"');
  await click('Schedule');
  await page.evaluate(`(()=>{
    const repeat=document.querySelector('select[aria-label="Repeat"]');
    repeat.value=(new Date().getDay()+1)%7;
    repeat.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await page.press('textarea[aria-label="Recurring brief"]');
  await page.type('@Editor Draft a weekly wildlife video.');
  await output('create');
  await wait('1 call per round');
  await wait('Each run saves a new video');
  await snap('schedule');
  await click('Enable schedule');
  await wait('Edit schedule');
  assert.equal((await calls()).length,3);

  await saveScript({reply:{text:'The next wildlife episode is ready.',draft:{...draft,title:'Weekly wildlife'}}});
  await restartLate();
  await page.waitFor(state+'.rounds.at(-1).scheduled && '+state+'.rounds.at(-1).done',{timeout:20000});
  const next=()=>page.evaluate(state+'.routine.next>Date.now()');
  assert.equal(await next(),true);
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  const resumed=await calls();
  assert.equal(resumed.length,4);
  assert.ok(resumed.at(-1).args.includes('gpt-6-luna'));
  assert.match(resumed.at(-1).input,/Draft a weekly wildlife video/);
  assert.doesNotMatch(resumed.at(-1).input,/Start on the tracks/);
  assert.deepEqual((await videos()).map(item=>item.title).sort(),[draft.title,'Weekly wildlife']);
  await page.evaluate('document.documentElement.dataset.theme="dark"');
  const atEnd='(()=>{const log=document.querySelector(".team-history");return log.scrollHeight-log.clientHeight-log.scrollTop<3;})()';
  await page.viewport(870,700);
  await page.waitFor(atEnd,{timeout:3000,what:'latest scheduled output after resizing'});
  await snap('scheduled');
  for (const width of [630,1200,760,950,650,1280,630]) {
    await page.viewport(width,width>900?820:610);
    await page.waitFor(atEnd,{timeout:3000,what:'latest message at width '+width});
  }
  assert.ok(await page.evaluate('document.documentElement.scrollWidth<=innerWidth && document.querySelector(".team-send").scrollWidth<=document.querySelector(".team-send").clientWidth'));
  await snap('compact');
  await page.evaluate(`(()=>{
    const log=document.querySelector('.team-history');
    log.addEventListener('scroll',()=>{log.dataset.moved='yes';},{once:true});
    log.scrollTop=0;
  })()`);
  await page.waitFor('document.querySelector(".team-history[data-moved]") && !'+atEnd);
  await page.viewport(670,630);
  assert.equal(await page.evaluate(atEnd),false,'Keep the reading position when viewing earlier replies.');
  console.log('One missed round, one chosen model, one new video. No replay of earlier weeks or conversation.');
  await click('Pause all');
  await wait('Resume all');
  await restartLate();
  await wait('Resume all');
  assert.equal(await next(),false);
  await click('Resume all');
  await wait('Pause all');
  assert.equal(await next(),true);
  await click('Edit schedule');
  await click('Turn off');
  await page.waitFor('!'+state+'.routine');
  assert.equal((await calls()).length,4);
  console.log('Pause persisted through relaunch. Resuming skipped the backlog. Turning off removed the schedule.');
  const switchTo=async name=>{
    await page.evaluate(`(()=>{
      const select=document.querySelector('[aria-label="Current team"]');
      select.value=[...select.options].find(option=>option.text===${JSON.stringify(name)}).value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
  };
  const unsent=()=>page.evaluate('document.querySelector('+JSON.stringify(field)+').value');
  await page.press(field);
  await page.type('@Hook rework this');
  await page.press('.team-reply .team-quote');
  const quoted=await unsent();
  assert.match(quoted,/＠Editor/);
  assert.equal(await page.evaluate('document.querySelector(".team-send [aria-expanded]").innerText.trim()'),'1 call');
  await page.press('[aria-label="New team"]');
  await page.press('[aria-label="Team name"]');
  await page.type('Trail reports');
  await click('Create team');
  await wait('What should we make?');
  assert.equal(await unsent(),'');
  await page.press(field);
  await page.type('A separate brief');
  assert.equal(await page.evaluate('document.querySelector(".team-start button").disabled'),true);
  const containsFirstChat='document.querySelector(".team-history").innerText.includes("Weekly wildlife")';
  assert.equal(await page.evaluate(containsFirstChat),false);
  await switchTo('Field notes');
  await page.waitFor(containsFirstChat);
  assert.equal(await unsent(),quoted);
  await page.press('[aria-label="Edit team"]');
  await click('Clear chat…');
  await click('Cancel');
  await page.waitFor('!document.querySelector("dialog[open]") && '+containsFirstChat);
  await page.press('[aria-label="Edit team"]');
  await click('Clear chat…');
  await click('Clear chat');
  await wait('What should we make?');
  assert.equal(await page.evaluate('document.querySelectorAll(".team-member").length'),3);
  assert.equal((await videos()).length,2);
  await switchTo('Trail reports');
  assert.equal(await unsent(),'A separate brief');
  assert.equal((await calls()).length,4);
  await page.press('[aria-label="Edit team"]');
  await model('Director','gpt-6-luna');
  await click('Save team');
  await saveScript({reply:{text:'Start with a trail map.'}});
  await say(' @Director only.');
  await wait('Start with a trail map.');
  const final=await calls();
  assert.equal(final.length,5);
  assert.match(final.at(-1).input,/A separate brief/);
  assert.doesNotMatch(final.at(-1).input,/tracks|otter|wildlife|@Hook|Field notes/i);
  console.log('Drafts and provider prompts stayed with their group. Quotes added no callers. Cleared one chat, kept both videos.');
  await say('A brief for both accounts');
  await wait('@Editor needs Claude to be signed in. No brief was sent.');
  assert.equal((await calls()).length,5);
  console.log('A missing second provider stopped the group before sending any part of the brief.');
  await click('Ask for a bot');
  await page.waitFor('document.activeElement===document.querySelector('+JSON.stringify(field)+')');
  assert.equal(await unsent(),'@Director Suggest a new bot to ');
  assert.equal((await calls()).length,5);
  await saveScript({reply:{text:'A caption specialist can check readability.',invite:{name:'Captions',instructions:'Keep subtitles short and legible.'}}});
  await page.type('help me with subtitles.');
  await snap('request');
  await click('Send');
  await wait('Invite @Captions?');
  const requests=await calls();
  assert.equal(requests.length,6);
  assert.match(requests.at(-1).input,/@Director Suggest a new bot to help me with subtitles/);
  assert.ok(requests.at(-1).args.includes('gpt-6-luna'));
  await click('Decline');
  await wait('Invitation declined');
  assert.equal(await page.evaluate(state+'.settings.bots.length'),2);
  assert.equal((await calls()).length,6);
  console.log('Requested a specialist from one bot and declined it. No extra calls or members.');
  assert.deepEqual(page.errors,[]);
} catch(error) {
  if (page) {
    await snap('failure').catch(()=>{});
    console.error(await page.evaluate('document.body.innerText.slice(-1400)').catch(()=>''),page.errors);
  }
  throw error;
} finally {
  await page?.close().catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:5});
  console.log('Screenshots',shots);
}
