// Run with a local pinned checkout and dist/desktop. No native windows or live providers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultMotion} from '../shared/motionBrief.ts';
import {selectSkills} from '../shared/skillRouting.ts';
import {makeCueRoot,stageCue} from './desktop-test.mjs';
import {offlineLaunch,verifyNetwork} from './desktopMetrics.ts';
import {startFixtureServer} from './desktopServerFixture.mjs';
import {launchFiles} from './prepareLaunchEngine.ts';
import {checkLaunchEditor} from './launchEditorFixture.mjs';

// Disconnect when shot two actually starts, after one complete result. This
// catches a partially published draft and avoids timing guesses on slow Macs.
async function interrupt(api,token) {
  const controller=new AbortController();
  const events=channel('child_process');
  let count=0, exit;
  const observe=({process:child})=>child.once('spawn',()=>{
    if (!child.spawnargs.some(arg=>arg.endsWith('/engineWorker.cjs')) || ++count!==2) return;
    exit=new Promise(resolve=>child.once('exit',(_,signal)=>resolve(signal)));
    controller.abort();
  });
  const body={token,approve:true};
  events.subscribe(observe);
  try {
    await assert.rejects(api('/api/desktop/motion/engine-run',
      {method:'POST',body,signal:controller.signal}),{name:'AbortError'});
    assert.equal(count,2);
    assert.ok(['SIGTERM','SIGKILL'].includes(await exit),'Expected cancellation to stop the active worker');
  } finally {
    events.unsubscribe(observe);
  }
  await assert.rejects(api('/api/desktop/motion/engine-run',{method:'POST',body}),/already used/);
}

async function compare(api) {
  const post = (route,body)=>api('/api/desktop/'+route,{method:'POST',body});
  const files=JSON.parse(await readFile('fixture.json','utf8'));
  const inspect=()=>post('skills/preview',{folder:'launch-video',files});
  const {token,skill}=await inspect();
  assert.equal(skill.engine.id,'launch-stock');
  const library=await post('skills',{action:'install',token});
  assert.equal(library[0].engine,undefined);
  const owner=await post('projects',{title:'Private project'});
  const {id}=await post('videos',{title:'Private cut',projectId:owner.id,mediaIds:[],style:'bold'});
  const endpoint='/api/project/'+id;
  const {hash:base,edit}=await api(endpoint);
  async function picture(name,filter) {
    const body=execFileSync(path.join(process.env.CUE_DESKTOP_ROOT,'tools/ffmpeg'),[
      '-nostdin','-v','error','-f','lavfi','-i',filter,'-frames:v','1','-c:v','png','-f','image2pipe','-']);
    return (await api(endpoint+'/pictures?name='+name+'.png',{method:'POST',body})).src;
  }
  const logo=await picture('Acorn','color=c=white:s=128x128,drawbox=x=32:y=32:w=64:h=64:c=0x141824:t=fill');
  const screen=await picture('Product','testsrc2=size=180x120');
  const message='Make a two second launch video for Acorn';
  const brief={...defaultMotion(message),format:{width:640,height:360},brand:'Acorn',copy:'Draw the day',
    accent:'#7354ec',logo,pictures:[screen]};
  const input={project:id,base,conversation:randomUUID(),brief};
  const review=()=>post('motion/engine-review',{...input,seed:19});
  await assert.rejects(review(),/No matching engine/);
  const skills=selectSkills(library,message,{lead:skill.id});
  const guide=await post('requests',{project:id,base,conversation:input.conversation,turn:randomUUID(),message,
    selection:null,model:'gpt-6-luna',policy:'Review',sharing:{details:true},motion:brief,skills});
  assert.ok(guide.prompt.includes(JSON.stringify(skill.instructions).slice(1,-1)));
  assert.doesNotMatch(guide.prompt,/launch-stock|Private project|Private cut|pictures\//);
  const reply={scenes:[{shot:1,name:'Guide artwork',background:'#ffeedd',
    layers:[{id:'sun',type:'circle',r:120,x:320,y:180,fill:'#225588'}]}]};
  await writeFile('reply.json',JSON.stringify({reply}));
  const {motion:guided}=await post('requests/'+guide.id+'/send');
  assert.equal(guided.after.scenes[0].name,'Guide artwork');
  const calls=await readFile('calls.jsonl','utf8');
  assert.equal(calls.trim().split('\n').map(line=>JSON.parse(line)).filter(c=>!c.status).length,1);

  const both=await inspect();
  await post('skills',{action:'install',replace:skill.id,token:both.token,engineDigest:both.skill.engine.digest});
  const declined=await review();
  await post('motion/engine-run',{token:declined.token,approve:false});
  await interrupt(api,(await review()).token);
  assert.deepEqual((await api(endpoint)).edit,edit);
  const checked=await review();
  assert.equal(checked.skill.version,skill.version);
  assert.equal(checked.engine.digest,skill.engine.digest);
  assert.deepEqual(checked.inputs[0].pictures,['logo','image1']);
  assert.doesNotMatch(JSON.stringify(checked),/pictures\/|Private|Make a two/);
  const rendered=await post('motion/engine-run',{token:checked.token,approve:true});
  const scenes=rendered.after.scenes;
  assert.equal(scenes[0].name,'Launch / bars');
  const timing=s=>[s.id,s.from,s.frames];
  assert.deepEqual(scenes.map(timing),guided.after.scenes.map(timing));
  assert.ok(scenes.every(s=>JSON.parse(s.source).engine.digest===checked.engine.digest));
  assert.deepEqual((await api(endpoint)).edit,edit);
  assert.equal(await readFile('calls.jsonl','utf8'),calls);
  console.log('Same kit and brief, six guides with a simulated response, then',scenes.length,'real engine shots.');

  const revision={...input,motionPreview:rendered.previewId,brief:{...brief,mode:'revise',
    message:'Keep the motion, change the background to blue.',target:{scene:scenes[0].id}}};
  const regenerate=()=>post('motion/engine-review',{...revision,skill:skill.id,seed:24,
    brief:{...revision.brief,message:'Regenerate just this shot',accent:'#ff6748'}});
  const single=await regenerate();
  assert.equal(single.inputs.length,1);
  assert.equal(single.inputs[0].shot,1);
  const replacement=await post('motion/engine-run',{token:single.token,approve:true});
  assert.notDeepEqual(replacement.after.scenes[0].layers,scenes[0].layers);
  assert.deepEqual(replacement.after.scenes.map(timing),scenes.map(timing));
  assert.deepEqual(replacement.after.scenes.slice(1),scenes.slice(1));
  assert.deepEqual(replacement.after.sounds,rendered.after.sounds);
  assert.deepEqual((await api(endpoint)).edit,edit);
  assert.equal(await readFile('calls.jsonl','utf8'),calls);
  const chat=await post('requests',{project:id,base,conversation:input.conversation,turn:randomUUID(),
    message:revision.brief.message,selection:null,model:'gpt-6-luna',policy:'Review',sharing:{details:true},
    motion:revision.brief,motionPreview:revision.motionPreview});
  assert.doesNotMatch(chat.prompt,/launch-stock|pictures\/|Private|pinned-modules/);
  await writeFile('reply.json',JSON.stringify({reply:{background:'#2563eb'}}));
  const {motion:viaChat}=await post('requests/'+chat.id+'/send');
  assert.equal(viaChat.after.scenes[0].background,'#2563eb');
  await post('skills',{action:'remove',id:skill.id});
  await assert.rejects(regenerate(),/No matching engine/);
  const local=await post('motion/draft',revision);
  assert.deepEqual(local.after,viaChat.after);
  assert.deepEqual(local.after.scenes[0].layers,scenes[0].layers);
  assert.deepEqual(local.after.scenes.slice(1),scenes.slice(1));
  assert.deepEqual(local.after.sounds,rendered.after.sounds);
  assert.deepEqual(await post('motion/draft',{...revision,check:local.scope}),{ok:true});
  await checkLaunchEditor(api,{id,original:edit,rendered:rendered.after,revised:viaChat.after,pictures:[logo,screen]});
  const kept=await api(endpoint);
  assert.deepEqual(kept.edit,local.after);
  await writeFile('kept.json',JSON.stringify({id,hash:kept.hash,frames:local.targets.frames}));
}

async function exportAfterRestart(api) {
  assert.deepEqual(await api('/api/desktop/skills'),[]);
  const {id,hash,frames}=JSON.parse(await readFile('kept.json','utf8'));
  const endpoint='/api/project/'+id;
  const saved=await api(endpoint);
  assert.equal(saved.hash,hash);
  assert.equal(saved.edit.scenes[0].background,'#2563eb');
  const post=(route,body)=>api(endpoint+route,{method:'POST',body,base:hash});
  const png=await post('/frame',{frame:0});
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[640,360]);
  const {status}=await post('/render',{filename:'Launch'});
  const deadline=Date.now()+150000;
  for (;;) {
    const current=await api(endpoint+'/render');
    assert.equal(current.id,status.id);
    if (current.stage==='done') break;
    assert.ok(!['cancelled','error'].includes(current.stage) && Date.now()<deadline,JSON.stringify(current));
    await delay(150);
  }
  const ffmpeg=path.join(process.env.CUE_DESKTOP_ROOT,'tools/ffmpeg');
  const pixels=execFileSync(ffmpeg,['-v','error','-i',path.join('videos',id,'out/Launch.mp4'),
    '-vf','scale=160:90','-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:8*1024*1024});
  const bytes=160*90*3;
  assert.equal(pixels.length,bytes*frames);
  const [r,g,b]=pixels;
  assert.ok(b>185 && g<150 && r<95,'Expected blue at top left');
  assert.notDeepEqual(pixels.subarray(0,bytes),pixels.subarray(-bytes));
  console.log('Removed engine, revised one shot, restored and reapplied the edit, restarted offline, decoded',frames,'frames.');
}

if (process.argv[2]==='--worker') {
  try {
    if (process.argv[3]==='reopen') await verifyNetwork();
    const api=await startFixtureServer();
    if (process.argv[3]==='compare') await compare(api);
    else if (process.argv[3]==='chat') await (await import('./rendererEditorFixture.mjs')).checkRendererChat(api);
    else await exportAfterRestart(api);
    process.parentPort.emit('message',{data:'shutdown'});
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else {
  if (!process.argv[2]) throw new Error('Provide the pinned launch-video repository path.');
  const files=[...await launchFiles(process.argv[2])].map(([path,text])=>({path,text}));
  const root=await makeCueRoot();
  try {
    const app=await stageCue(root);
    await writeFile(path.join(root,'fixture.json'),JSON.stringify(files));
    await mkdir(path.join(root,'.local/bin'),{recursive:true});
    const cli=await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
    await writeFile(path.join(root,'.local/bin/codex'),'#!'+process.execPath+'\n'+cli,{mode:0o700,flag:'wx'});
    // macOS disallows nested sandbox profiles. The provider keeps its own
    // profile during comparison. Reopen in a separate loopback-only process.
    const direct={command:process.execPath,args:[import.meta.filename,'--worker']};
    const offline=await offlineLaunch(direct.command,direct.args);
    for (const step of process.argv.includes('--chat') ? ['chat'] : ['compare','reopen']) {
      const {command,args}=step==='reopen' ? offline : direct;
      execFileSync(command,[...args,step],{cwd:root,stdio:'inherit',timeout:240000,env:{
        ...(step==='chat' && process.argv.includes('--screens') && {CUE_ENGINE_ARTIFACTS:path.resolve('.cue-review/engines')}),
        CUE_DESKTOP_ROOT:app,CUE_TEST_ROOT:root,STUDIO_REPO:root,STUDIO_STATE:path.join(root,'state'),
        STUDIO_CHROME:path.join(app,'browser/chrome-headless-shell'),
        HOME:root,TMPDIR:root,LANG:'en_US.UTF-8',PATH:path.join(app,'tools')+':/usr/bin:/bin',
      }});
    }
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
