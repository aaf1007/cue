// Run after build:desktop. Both providers and all media use a disposable Cue home.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cueRequest,desktopSample,makeCueRoot,pressText,startCue,verifyNumberedShots} from './desktop-test.mjs';
import {runOfflineCheck} from './check-offline-render.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const aerial = process.argv.includes('--aerial');
const shareLabels = process.argv.includes('--share-labels');
if (shareLabels && !aerial) throw new Error('Use --aerial with --share-labels to verify subject labels.');
if (aerial && process.argv.includes('--export')) throw new Error('Use the numbered footage for frame and audio verification.');
const root = await makeCueRoot();
const staged = !process.argv.includes('--packaged');
const shots = await mkdtemp(path.join(tmpdir(),'cue-directing-'));
const bin = path.join(root,'.local/bin');
const q = sel=>'document.querySelector('+JSON.stringify(sel)+')';
const ready = '!!window.__studio?.edit && !__studio.dirty && !__studio.saving';
const preview = '.draft-stage';
let page;
const start = async ()=>{
  page = await startCue({root,staged,headless:process.argv.includes('--headless')});
  await page.viewport(1360,825);
};
const capture = async name=>writeFile(path.join(shots,name+'.png'),await page.screenshot());
const click = (selector,text)=>pressText(page,selector+' button',text);
const model = async reply=>writeFile(path.join(root,'reply.json'),JSON.stringify({reply}));
const calls = async()=> (await readFile(path.join(root,'calls.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(c=>!c.status);
const wait = text=>page.waitFor('document.body.innerText.includes('+JSON.stringify(text)+')',{timeout:12000,what:text});
const post = (url,body)=>cueRequest(page,'/api/desktop/skills'+url,{method:'POST',body});
const pitch = {text:'Let the last shot pay off the opening.',question:'Let the last shot ring out?',teaserShot:3,
  assumptions:['Keep the camera sound.'],operations:[1,2,3].map((n,i)=>({op:'addClip',id:'take'+n,src:'source'+n,in:0,out:[2,1,1][i]}))};
const screen = '.draft-screen .canvas';

// A moving 4K recording and two distinctly different landscape shots.
// The fake provider only knows source numbers. The local pitch must
// identify the pictures independently of the prompt and filenames.
function scenery(file,n) {
  const png = path.join(root,n+'.png');
  if (n) execFileSync('sips',['-s','format','png','/System/Library/Desktop Pictures/.thumbnails/Big Sur '+
    (n===1?'Road':'Coastline')+'.heic','--out',png],{stdio:'ignore'});
  const source = n ? ['-loop','1','-i',png] : ['-ss','15','-i','/System/Library/Wallpapers/.default/Golden Gate.mov'];
  execFileSync('ffmpeg',['-nostdin','-v','error',...source,'-t','2.8','-an','-vf','scale=960:540,setsar=1,fps=30',
    '-pix_fmt','yuv420p','-c:v','libx264',file]);
  return file;
}
try {
  await mkdir(bin,{recursive:true});
  const cli = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
  await writeFile(path.join(bin,'claude'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
  const main = aerial ? undefined : desktopSample(root);
  const recordings = [0,5,14].map((start,n)=>{
    const file = path.join(root,'Private-'+n+'.mp4');
    if (aerial) return scenery(file,n);
    execFileSync('ffmpeg',['-nostdin','-v','error',...(start ? ['-ss',String(start)] : []),'-i',main,'-t','2.8','-c','copy',file]);
    return file;
  });
  await start();
  const text = '---\nname: quiet-story\ndescription: Quiet cinematic storytelling.\n---\nStart from a specific moment. Preserve pauses.';
  const {token,skill} = await post('/preview',{folder:'Quiet',files:[{path:'SKILL.md',text}]});
  await post('',{action:'install',token});
  const brisk = await post('/preview',{folder:'Quick',files:[{path:'SKILL.md',
    text:'---\nname: punchy\ndescription: Fast energetic pacing.\n---\nTrim dead air.'}]});
  await post('',{action:'install',token:brisk.token});
  if (!aerial) {
    const pacing=await post('/catalog',{id:'pacing-check'});
    await post('',{action:'install',token:pacing.token,engineDigest:pacing.skill.engine.digest});
    const engine={api:1,id:'timing-test',version:'1.0.0',operation:'analyze-timing',permissions:['shot-lengths'],
      source:'({fps,frames})=>fps===30 && frames.join()==="45,30"?[{shot:2,flag:"faster"}]:[]'};
    const timing=await post('/preview',{folder:'Timing',files:[{path:'cue-engine.json',text:JSON.stringify(engine)}]});
    await post('',{action:'install',token:timing.token,engineDigest:timing.skill.engine.digest});
  }
  await page.close();
  await start();
  const gate = path.join(root,'pause');
  await writeFile(gate,'');
  await writeFile(path.join(root,'reply.json'),JSON.stringify({reply:pitch,gate:'pause'}));
  // Resize dismisses a tooltip. Let the emulated viewport finish its first
  // layout before moving onto the button, just as a creator would.
  const painted = () => page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
  await painted();
  const add = await page.point('.nv-add');
  await page.mouse('mouseMoved',add.x,add.y);
  const help = q('.cue-help-tip:popover-open');
  await page.waitFor(help+'?.innerText.includes("Add recordings")');
  await painted();
  assert.ok(await page.evaluate('((el)=>{const r=el.getBoundingClientRect();return el.checkVisibility() && r.width>100 && r.height>15 && r.top>0 && r.bottom<innerHeight})('+help+')'));
  await capture('help');
  await page.key('Escape');
  await page.waitFor('!'+help);
  await page.press('[aria-label="Describe your video"]');
  await page.key('Tab');
  await page.waitFor(help+'?.innerText.includes("Add recordings")');
  assert.ok(await page.evaluate('document.activeElement.matches(".nv-add") && document.activeElement.getAttribute("aria-describedby")==='+help+'.id'));
  await page.key('Escape');
  await page.waitFor('!'+help);
  assert.ok(await page.evaluate('document.activeElement.matches(".nv-add") && !document.activeElement.hasAttribute("aria-describedby") && document.activeElement.title.includes("Add recordings")'));
  await page.choose('.nv-add',recordings);
  await wait('Private-2.mp4');
  await page.press('.nv-options button[aria-label^="Editing mode"]');
  await page.press('.direction-menu:popover-open button:nth-of-type(2)');
  await page.press('[aria-label="Describe your video"]');
  await page.type(aerial?'Make a quiet cinematic story in 16:9.':'Make a quiet cinematic story.');
  if (shareLabels) await page.press('.nv-disclosure input');
  await wait('quiet-story');
  await capture('new');
  let reviewed;
  if (shareLabels) {
    await page.press('.nv-disclosure button');
    const outgoing = q('.cue-message-context pre')+'?.textContent';
    const labels = '[aria-label="Scene labels"]';
    await page.waitFor(outgoing+'?.includes("bridge")');
    assert.ok(await page.evaluate(q(labels)+'.checked'));
    assert.match(await page.evaluate(outgoing),/Preserve pauses/);
    await capture('review');
    await page.press(labels);
    await page.waitFor(outgoing+' && !'+outgoing+'.includes("bridge")');
    const redacted = JSON.parse((await page.evaluate(outgoing)).trim().split('\n').at(-1));
    assert.ok(redacted.edit.sources.every(source=>!('observations' in source)));
    await page.press('.cue-context-reset');
    await page.press('[aria-label="Message context"]');
    await page.waitFor('!!'+outgoing);
    assert.equal(await page.evaluate(q(labels)+'.checked'),false);
    assert.doesNotMatch(await page.evaluate(outgoing),/observations":|\bbridge\b|\bocean\b/i);
    await page.press(labels);
    await page.waitFor(outgoing+'?.includes("bridge")');
    reviewed = await page.evaluate(outgoing);
    assert.equal((await calls()).length,0);
    await page.press('[aria-label="Message Cue"]');
    await page.key('Enter');
  } else await page.press('.nv-create');
  await page.waitFor(q('.cue-work-overlay')+'?.innerText.includes("Waiting for Claude Code")');
  await capture('working');
  await rm(gate);
  await wait(pitch.question);
  await page.waitFor(q('.cue-question p')+'?.innerText === '+JSON.stringify(pitch.question));
  assert.equal(await page.evaluate('getComputedStyle(' + q('.cue-question .cue-primary') + ').color'),
    'rgb(255, 255, 255)', 'The answer label uses white ink on the default blue accent');
  const transcript = await page.evaluate(q('.cue-chat-thread')+'.innerText');
  assert.equal(transcript.split(pitch.question).length, 2, 'The open question appears once, with its answer buttons');
  assert.ok(transcript.includes(pitch.text), 'The reply survives moving the question into its card');
  await page.waitFor(q(screen+' video')+'?.readyState>=2 && document.querySelectorAll(".draft-stage .shot-card").length===3');
  const draftPoster = '.cue-recent [aria-current="page"] .cue-nav-poster video';
  await page.waitFor(q(draftPoster)+'?.readyState >= 2', {what:'Composited opening in the active Recent row'});
  await capture('a');
  assert.equal(await page.evaluate(q('.cue-work-state')+'.innerText'),'Preview · Keep to save');
  assert.equal(await page.evaluate('!!'+q('.cue-export-button')+'?.offsetWidth'),false);
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),[]);
  assert.match((await calls())[0].input,/Preserve pauses/);
  const initial = (await calls())[0].input;
  if (reviewed) {
    assert.equal(initial.trim(),reviewed.trim());
    console.log('ok    Review first, revoke, reset, choose labels again. Only the final reviewed prompt was sent.');
  }
  assert.doesNotMatch(initial,/Private-|Golden Gate|Coastline|\.mp4/);
  if (aerial) {
    await wait('3 recognized');
    const text = await page.evaluate(q('.cue-chat-answer')+'.innerText');
    assert.match(text,/bridge/i);
    assert.match(text,/ocean/i);
    if (shareLabels) {
      const sources = JSON.parse(initial.trim().split('\n').at(-1)).edit.sources;
      for (const [i,subject] of ['bridge','road','ocean'].entries()) {
        assert.ok(sources[i].observations.some(o=>o.labels.includes(subject)),subject);
      }
    }
    console.log('ok    Local bridge and ocean pitch, labels '+(shareLabels?'included by request':'kept on device'));
  }
  if (!shareLabels) assert.doesNotMatch(initial,/observations":|\bbridge\b|\bocean\b/i);
  assert.deepEqual((await calls())[0].images,[]);
  assert.equal(JSON.parse((await calls())[0].input.trim().split('\n').at(-1)).edit.sources.length,3);
  await click(preview,'Opening B');
  await page.waitFor(q(screen+' video')+'?.readyState>=2 && '+q(preview+' footer')+'?.innerText.includes("Shot 3")');
  await page.press(preview+' [aria-label="Lock shot 1"]');
  await page.waitFor(q(preview+' [aria-label="Unlock shot 1"]')+' && '+q(preview+' header button')+'.disabled');
  await capture('b');
  await page.press('[aria-label="Play preview"]');
  await page.waitFor(q('[aria-label="Preview playhead"]')+'.valueAsNumber>3');
  await page.press('.draft-stage .shot-card:nth-child(2) .shot-jump');
  await page.waitFor(q('[aria-label="Preview playhead"]')+'.valueAsNumber===60');
  await page.waitFor(q('.cue-chat .cue-target-still video')+'?.readyState >= 2', {what:'Preview shot in the message composer'});
  await model({text:'More time for the middle shot.',operations:[{op:'clip',id:'clip2',set:{out:1.5}}]});
  await page.press(screen);
  await page.press('.comment-box textarea');
  await page.type('Let this shot breathe.');
  await capture('pin');
  await page.key('Enter',4);
  await wait('More time for the middle shot.');
  await wait('Compare previous');
  assert.deepEqual(await page.evaluate('__studio.edit.clips'),[]);
  assert.equal((await calls()).length,2);
  assert.match((await calls())[1].input,/Edit only clip2/);
  assert.match((await calls())[1].input,/Preserve these shots exactly.*clip1/);
  assert.ok(await page.evaluate('!!'+q(preview+' [aria-label="Unlock shot 1"]')));
  await wait('Pinned at 0:02.00');
  assert.equal(await page.evaluate('document.body.innerText.includes("into the cut,")'),false);
  assert.equal(await page.evaluate('document.querySelectorAll(".draft-ruler i").length'),1);
  await capture('revised');
  await click(preview,'Keep');
  await page.waitFor(ready+' && __studio.edit.clips.length===3 && !!'+q('[aria-label="Unlock shot 1"]'));
  assert.equal(await page.evaluate('!!'+q(draftPoster)),false,'Keeping the cut releases the draft poster');
  const kept = await page.evaluate('__studio.edit');
  assert.equal(kept.clips[0].visuals[0].src,kept.clips[2].src);
  assert.equal(kept.clips[1].out,1.5);
  assert.equal(await page.evaluate('__studio.undoDepth'),1);
  assert.deepEqual(page.errors,[]);
  await page.waitFor(q('.cue-work-state')+'?.innerText.includes("Applied") && !!'+q('.cue-export-button')+'?.offsetWidth');
  await page.waitFor('[...document.querySelectorAll(".shot-picture")].filter(el=>el.checkVisibility() && el.querySelector("video")?.readyState>=2).length>=3');
  await capture('kept');
  if (!aerial) {
    const count=(await calls()).length;
    await page.press('.cue-direction-bar button[aria-label^="Skills"]');
    assert.equal(await page.evaluate('!!'+q('[data-lead="timing-test"]')),false);
    assert.match(await page.evaluate(q('.direction-menu:popover-open [data-lead="pacing-check"]')+'.innerText'),/Written guide only in chat/);
    await click('.direction-menu:popover-open','Check pacing…');
    const dialog='.cue-timing-dialog';
    await page.press(dialog+' summary');
    await wait('60, 45, 30');
    const tool=q(dialog+' select');
    assert.equal(await page.evaluate(tool+'.value'),'pacing-check');
    const picker=await page.evaluate(`(() => {
      const field=${tool}, style=getComputedStyle(field);
      const available=field.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom);
      return {textFits:available>=parseFloat(style.lineHeight),arrow:style.appearance!=='none' || style.backgroundImage!=='none'};
    })()`);
    assert.deepEqual(picker,{textFits:true,arrow:true});
    await click(dialog,'Run check');
    await wait('No pacing flags for these shots.');
    await page.evaluate(tool+'.focus()');
    await page.key('t');
    await page.waitFor(tool+'.value==="timing-test" && !'+q(dialog+' .cue-timing-notes'));
    await page.evaluate(q(dialog+' input')+'.focus()');
    await page.key('ArrowUp');
    await page.waitFor(q(dialog+' code')+'.innerText==="45, 30"');
    await click(dialog,'Run check');
    await wait('Pace picks up');
    await capture('timing');
    await page.press(dialog+' [title="Jump to shot 3"]');
    await page.waitFor('!'+q(dialog)+' && __studio.frame===105');
    assert.deepEqual(await page.evaluate('__studio.edit'),kept);
    assert.equal(await page.evaluate('__studio.undoDepth'),1);
    assert.equal((await calls()).length,count);
    await post('',{action:'remove',id:'timing-test'});
    await post('',{action:'remove',id:'pacing-check'});
    console.log('ok    Checked shots 2–3 in isolation, jumped to frame 105 with no edit, undo or provider request');
  }
  const tracks = '.cue-video-bar [aria-label="Show tracks"]';
  await page.key('Tab');
  await page.evaluate(q(tracks)+'.focus()');
  await page.waitFor(help+'?.innerText.includes("trim and reorder")');
  await page.key('Escape');
  await page.press('[aria-label="Decisions and locks"]');
  await page.waitFor(q('.cue-decisions')+'?.innerText.includes("Opening B")');
  await capture('choices');
  await page.key('Escape');
  await page.press('[aria-label="New chat"]');
  await page.waitFor('!'+q('.cue-chat-answer')+' && '+q('.cue-question')+'?.innerText.includes("ring out")');
  await model({text:'Keep the last note of camera sound.'});
  await click('.cue-question','You decide');
  await wait('Keep the last note of camera sound.');
  const choice = (await calls()).at(-1).input;
  assert.match(choice,/Let the last shot ring out/);
  assert.doesNotMatch(choice,/Preserve pauses|Let this shot breathe|Let the last shot pay off/);
  await page.waitFor('!!'+q('[aria-label="Editing mode · Direct with me"]'));
  if (!aerial) {
    const compose = '[aria-label="Message Cue"]';
    await model({text:'Try a quicker middle.',question:'Cut on the second beat?',
      operations:[{op:'clip',id:'clip2',set:{out:1.2}}]});
    await page.press(compose);
    await page.type('Try another rhythm for the middle.');
    await page.key('Enter');
    await wait('Cut on the second beat?');
    await page.press(preview+' .shot-card:nth-child(2) .shot-jump');
    await wait('Shot 2 only');
    await model({text:'Also changed another shot.',operations:[{op:'clip',id:'clip3',set:{muted:true}}]});
    await page.press(compose);
    await page.type('Let this breathe.');
    await page.key('Enter');
    await wait('goes beyond the selected shot');
    assert.match((await calls()).at(-1).input,/Edit only clip2/);
    await click(preview,'Discard');
    await page.waitFor('!'+q(preview));
    assert.deepEqual(await page.evaluate('__studio.edit'),kept);
    assert.equal(await page.evaluate(q(compose)+'.value'),'Let this breathe.');
    await page.press(compose);
    await page.key('a',4,['selectAll']);
    await page.key('Backspace');
    await page.press('[aria-label="Decisions and locks"]');
    await page.waitFor('!!'+q('.cue-decisions'));
    assert.doesNotMatch(await page.evaluate(q('.cue-decisions')+'.innerText'),/second beat/);
    await page.key('Escape');
    console.log('ok    Another shot refused, draft text kept, question retired on Discard');
  }
  await model({text:'All set. The locked teaser and the camera audio stay.'});
  await click('.cue-question','Handle the rest');
  await wait('All set.');
  await page.waitFor('!!'+q('[aria-label="Editing mode · Quick draft"]'));
  assert.match((await calls()).at(-1).input,/Preserve these shots exactly.*clip1/);
  assert.deepEqual(await page.evaluate('__studio.edit'),kept);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Three recordings, automatic lead, A/B playback, scoped pin revision and one Keep');
  // The same prompt, cut and fake provider. Only the selected guidance differs.
  const workflows = [[skill,'Preserve pauses',1.9],[brisk.skill,'Trim dead air',1.1]];
  const byGuidance = workflows.map(([workflow,contains,out])=>({contains,reply:{
    text:'Timing from '+workflow.name+'.',operations:[{op:'clip',id:'clip2',set:{out}}],
  }}));
  await writeFile(path.join(root,'reply.json'),JSON.stringify({byGuidance}));
  const results = [];
  for (const [workflow,contains,out] of workflows) {
    await page.press('[aria-label="New chat"]');
    await page.press('.cue-direction-bar button[aria-label^="Skills"]');
    await page.press('.direction-menu:popover-open button[data-lead="'+workflow.id+'"]');
    await click('.direction-menu:popover-open','Preview unlocked shots');
    const message = '[aria-label="Message Cue"]';
    await page.waitFor(q(message)+'.value.includes("unlocked shots")');
    await page.press(message);
    await page.key('Enter');
    await wait('Timing from '+workflow.name+'.');
    await wait('Compare saved');
    await page.waitFor(q(preview+' .shot-card:nth-child(2) .shot-meta')+'?.innerText.includes("'+out+'s")');
    const input = (await calls()).at(-1).input;
    assert.ok(input.includes(contains));
    assert.ok(!input.includes(contains===byGuidance[0].contains?byGuidance[1].contains:byGuidance[0].contains));
    results.push(JSON.parse(input.trim().split('\n').at(-1)));
    assert.deepEqual(await page.evaluate('__studio.edit'),kept);
    await click(preview,'Compare saved');
    await page.waitFor(q(preview+' .shot-card:nth-child(2) .shot-meta')+'?.innerText.includes("1.5s")');
    await click(preview,'Discard');
    await page.waitFor('!'+q(preview));
    assert.deepEqual(await page.evaluate('__studio.edit'),kept);
    assert.equal(await page.evaluate('__studio.undoDepth'),1);
  }
  assert.deepEqual(results[0],results[1]);
  if (!aerial) {
    // Hold the cut, message, model reply and permissions fixed. A built-in
    // preview should be as playable and reversible as a specialist's.
    const message = 'Preview a slower middle beat for review.';
    const question = 'Leave room for the footstep?';
    await model({text:'I held the middle shot longer.',question,assumptions:['Keep source sound.'],
      operations:[{op:'clip',id:'clip2',set:{out:1.7}}]});
    const contexts = [];
    for (const direct of [true,false]) {
      await page.press('.cue-direction-bar button[aria-label^="Editing mode"]');
      await page.press('.direction-menu:popover-open button:nth-of-type('+(direct?2:1)+')');
      for (const specialist of [true,false]) {
        await page.press('[aria-label="New chat"]');
        await page.press('.cue-direction-bar button[aria-label^="Skills"]');
        await page.press('.direction-menu:popover-open button:nth-of-type(2)');
        if (specialist) await page.press('.direction-menu:popover-open [role="checkbox"][title="Quiet cinematic storytelling."]');
        await page.key('Escape');
        await page.press('[aria-label="Message Cue"]');
        await page.type(message);
        await page.key('Enter');
        await wait('I held the middle shot longer.');
        const input = (await calls()).at(-1).input;
        assert.equal(input.includes('Preserve pauses'),specialist);
        assert.equal(input.includes('"role":"specialist"'),specialist);
        assert.equal(input.includes('Direct with me.'),direct);
        assert.match(input,/Preserve these shots exactly.*clip1/);
        contexts.push(JSON.parse(input.trim().split('\n').at(-1)));
        await page.waitFor(q(preview+' .shot-card:nth-child(2) .shot-meta')+'?.innerText.includes("1.7s")',
          {what:(direct?'Direct':'Quick')+' playable preview '+(specialist?'with a specialist':'using Cue alone')});
        assert.equal(await page.evaluate('document.body.innerText.includes('+JSON.stringify(question)+')'),direct);
        assert.deepEqual(await page.evaluate('__studio.edit'),kept);
        await click(preview,'Discard');
        await page.waitFor('!'+q(preview));
        assert.deepEqual(await page.evaluate('__studio.edit'),kept);
        assert.equal(await page.evaluate('__studio.undoDepth'),1);
      }
    }
    for (const context of contexts) assert.deepEqual(context,contexts[0]);
    console.log('ok    Quick and Direct, Cue alone and the same specialist, identical context and four reversible previews');
  }
  for (const [workflow] of workflows) await post('',{action:'remove',id:workflow.id,version:workflow.version});
  const {videos:[video]} = await cueRequest(page,'/api/desktop/library');
  const count = (await calls()).length;
  await page.close();
  await rm(path.join(bin,'claude'));
  await start();
  await page.waitFor(ready+' && __studio.edit.clips.length===3');
  assert.deepEqual(await page.evaluate('__studio.edit'),kept);
  assert.deepEqual(await cueRequest(page,'/api/desktop/skills'),[]);
  await page.waitFor('!!'+q('[aria-label="Editing mode · Quick draft"]')+' && !!'+q('[aria-label="Unlock shot 1"]'));
  await page.press('[aria-label="Decisions and locks"]');
  await page.waitFor(q('.cue-decisions')+'?.innerText.includes("Opening B")');
  await page.key('Escape');
  console.log('ok    Two distinct workflows on one saved cut, compare, discard and relaunch without skills or a provider');
  if (!aerial) {
    await wait('Check again');
    const beforeCheck=await page.evaluate('__studio.undoDepth');
    await click('.cue-nav-list','Skills');
    await click('.cue-skills','Browse starter skills');
    await page.press('[data-focus="starter/pacing-check"]');
    await click('.cue-skills','Review installation');
    await wait('Include analyzer');
    await click('.cue-skills','Run on sample');
    await wait('Quick flash');
    await wait('Long hold');
    await page.press('dialog footer input[type=checkbox]');
    await click('.cue-skills','Include analyzer');
    await wait('is installed and on');
    await page.key('Escape');
    await page.press('.cue-direction-bar button[aria-label^="Skills"]');
    await click('.direction-menu:popover-open','Check pacing…');
    await click('.cue-timing-dialog','Run check');
    await wait('No pacing flags for these shots.');
    await capture('offline-check');
    await click('.cue-timing-dialog','Done');
    await click('.cue-nav-list','Skills');
    await page.press('[data-focus="pacing-check"]');
    await click('.cue-skills','Remove…');
    await click('.cue-skills','Remove skill');
    await wait('is removed');
    await page.key('Escape');
    assert.equal((await calls()).length,count);
    assert.equal(await page.evaluate('__studio.undoDepth'),beforeCheck);
    assert.deepEqual(await page.evaluate('__studio.edit'),kept);
    assert.deepEqual(await cueRequest(page,'/api/desktop/skills'),[]);
    console.log("ok    Installed and removed the local timing tool in the UI without a provider or project change");
  }
  if (process.argv.includes('--export')) {
    const file = await exportDesktopCut(page,'/api/project/'+video.id,path.join(root,'videos',video.id));
    const timing = [
      {frames:30,channel:2,hz:420},{frames:30,channel:0,hz:420},
      {frames:45,channel:1,hz:640},{frames:30,channel:2,hz:850},
    ];
    verifyNumberedShots(file,timing);
    console.log('ok    All 135 exported frames and 135 intervals of original audio match the chosen teaser and revised pacing');
    const hash = await page.evaluate('__studio.savedHash');
    assert.deepEqual(page.errors,[]);
    await page.close();
    page = undefined;
    await writeFile(path.join(root,'cut.json'),JSON.stringify({id:video.id,hash}),{flag:'wx'});
    await runOfflineCheck(root,staged,['directed']);
    const output = await readFile(path.join(root,'verified'),'utf8');
    assert.equal(output,'out/Offline export.mp4');
    verifyNumberedShots(path.join(root,'videos',video.id,output),timing);
    console.log('ok    Same saved cut reopened and exported with outbound IP blocked in the standalone worker');
  }
  for (const call of (await calls()).slice(1)) {
    assert.deepEqual(call.images,[]);
    assert.doesNotMatch(call.input,/observations":|\bbridge\b|\bocean\b/i);
  }
  assert.equal((await calls()).length,count);
  assert.deepEqual(page?.errors ?? [],[]);
} catch (error) {
  if (page) {
    console.error(await page.evaluate('document.body.innerText.slice(-1500)').catch(()=>''),page.errors);
    await capture('failure').catch(()=>{});
  }
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
  console.log('Screenshots',shots);
}
