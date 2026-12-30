// npm run build:desktop && node scripts/check-export-retry.mjs 600 [--hd]
// Two cuts per second. All project files, media, and exports are disposable.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {parseArgs} from 'node:util';
import {execFileSync,spawn} from 'node:child_process';
import {readFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeCueRoot,stageCue} from './desktop-test.mjs';
import {offlineLaunch,sampleMemory,verifyNetwork} from './desktopMetrics.ts';
import {startFixtureServer} from './desktopServerFixture.mjs';

const {values:{hd,worker:isWorker},positionals}=parseArgs({allowPositionals:true,options:{
  hd:{type:'boolean'},worker:{type:'boolean'},
}});
assert.ok(positionals.length<=1,'Choose a duration in seconds and optionally --hd.');
const seconds=Number(positionals[0]??60);
const [width,height]=hd ? [1920,1080] : [160,90];
assert.ok(Number.isInteger(seconds) && seconds>=4 && seconds<=1800,'Choose 4 to 1800 seconds.');
const fps=30;
const ffmpeg=args=>execFileSync(path.join(process.env.CUE_DESKTOP_ROOT,'tools/ffmpeg'),
  ['-nostdin','-v','error',...args],{maxBuffer:seconds*16000+1024*1024});

function verify(file) {
  const output=execFileSync(path.join(process.env.CUE_DESKTOP_ROOT,'tools/ffprobe'),
    ['-v','error','-select_streams','v:0','-show_entries','stream=width,height,nb_frames,avg_frame_rate','-of','json',file],
    {encoding:'utf8'});
  const [stream]=JSON.parse(output).streams;
  assert.deepEqual([stream.width,stream.height],[width,height]);
  assert.equal(Number(stream.nb_frames),seconds*fps);
  assert.equal(stream.avg_frame_rate,fps+'/1');
  const pixels=ffmpeg(['-i',file,'-vf','scale=2:2:flags=area','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.equal(pixels.length,seconds*fps*12);
  for (let frame=0;frame<seconds*fps;frame++) {
    const blue=Math.floor(frame/(fps/2))%2;
    const [r,g,b]=pixels.subarray(frame*12);
    assert.ok(g<50 && (blue ? b-r : r-b)>150,'Wrong shot on frame '+frame);
  }
  const audio=ffmpeg(['-i',file,'-ac','1','-ar','8000','-f','s16le','-']);
  assert.ok(Math.abs(audio.length-seconds*16000)<1600,'Audio duration drifted');
  for (let shot=0;shot<seconds*2;shot++) {
    let crossings=0;
    // Count rising edges in the central 300 ms, away from AAC boundaries.
    for (let i=shot*4000+800;i<shot*4000+3200;i++) {
      if (audio.readInt16LE(i*2)<0 && audio.readInt16LE(i*2+2)>=0) crossings++;
    }
    assert.ok(Math.abs(crossings-(shot%2 ? 264 : 132))<6,'Wrong sound at shot '+(shot+1));
  }
}

async function exercise(api) {
  const post=(route,body,base)=>api(route,{method:'POST',body,base});
  const owner=await post('/api/desktop/projects',{title:'Export trial'});
  const sources=[];
  for (const [color,hz] of [['red',440],['blue',880]]) {
    const name=color+'.mp4';
    ffmpeg(['-f','lavfi','-i','color=c='+color+':s='+width+'x'+height+':r=30:d=1','-f','lavfi','-i',
      'sine=frequency='+hz+':sample_rate=48000:duration=1','-c:v','libx264','-c:a','aac',name]);
    sources.push(await post('/api/project/'+owner.id+'/import?scope=project&name='+name,await readFile(name)));
  }
  const {id}=await post('/api/desktop/videos',{projectId:owner.id,mediaIds:sources.map(s=>s.mediaId),title:'Test',style:'bold'});
  const url='/api/project/'+id;
  const dir=path.join('videos',id);
  const {edit,hash}=await api(url);
  const clips=Array.from({length:seconds*2},(_,i)=>({id:'shot-'+i,src:sources[i%2].src,in:0,out:.5}));
  const save=(clips,base)=>api(url+'/edit',{method:'PUT',body:{...edit,width,height,fps,clips},base});
  const first=await save(clips.slice(0,2),hash);
  const start=async base=>{
    const job=await post(url+'/render',{filename:'Story'},base);
    assert.ok(job.started);
    return job.status.id;
  };
  const wait=async (job,stage)=>{
    let milestone=0;
    const deadline=Date.now()+Math.max(120000,seconds*5000);
    while (Date.now()<deadline) {
      const status=await api(url+'/render');
      assert.equal(status.id,job);
      if (status.stage===stage && (stage!=='rendering' || status.progress>0)) return status;
      assert.ok(!['done','error','cancelled'].includes(status.stage),JSON.stringify(status));
      if (seconds>=60 && stage==='done' && status.progress>=milestone+.1) {
        milestone=Math.floor(status.progress*10)/10;
        console.log('Rendering',Math.round(status.progress*100)+'%');
      }
      await delay(stage==='rendering' ? 25 : 250);
    }
    throw new Error('Export did not reach '+stage);
  };
  const original=await wait(await start(first.hash),'done');
  const before=await readFile(path.join(dir,original.out));
  const {hash:base}=await save(clips,first.hash);
  const saved=await readFile(path.join(dir,'edit.json'));
  const interrupted=await start(base);
  const progress=await wait(interrupted,'rendering');
  const cancel=()=>post(url+'/render/'+interrupted+'/cancel',{});
  assert.ok((await cancel()).accepted);
  await wait(interrupted,'cancelled');
  const listed=async()=> (await api(url+'/exports')).exports.map(item=>item.file).sort();
  assert.deepEqual(await listed(),[original.out]);
  assert.deepEqual(await readFile(path.join(dir,original.out)),before);
  assert.deepEqual(await readFile(path.join(dir,'edit.json')),saved);
  console.log('Cancelled after progress',progress.progress,'and retained the original movie.');
  const startTime=performance.now();
  const retry=await start(base);
  assert.notEqual(interrupted,retry);
  assert.equal((await cancel()).accepted,false);
  const result=await wait(retry,'done');
  const retryMs=Math.round(performance.now()-startTime);
  assert.equal(result.out,'out/Story (2).mp4');
  assert.deepEqual(await listed(),[original.out,result.out].sort());
  assert.deepEqual(await readFile(path.join(dir,original.out)),before);
  assert.deepEqual(await readFile(path.join(dir,'edit.json')),saved);
  const jobs=(await api(url+'/render/history')).jobs;
  assert.deepEqual(jobs.map(j=>j.status.stage),['done','cancelled','done']);
  assert.ok((await readdir(path.join(dir,'.studio/exports'))).every(name=>name.endsWith('.json')));
  verify(path.join(dir,result.out));
  console.log(JSON.stringify({seconds,width,height,cuts:clips.length,frames:seconds*fps,audioIntervals:clips.length,retryMs}));
}

if (isWorker) {
  try {
    await verifyNetwork();
    await exercise(await startFixtureServer());
    process.parentPort.emit('message',{data:'shutdown'});
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else {
  const root=await makeCueRoot();
  try {
    const app=await stageCue(root);
    const {command,args}=await offlineLaunch(process.execPath,[import.meta.filename,String(seconds),'--worker',...(hd ? ['--hd'] : [])]);
    const worker=spawn(command,args,{cwd:root,stdio:'inherit',timeout:300000+seconds*6000,env:{
      CUE_DESKTOP_ROOT:app,CUE_TEST_ROOT:root,STUDIO_REPO:root,STUDIO_STATE:path.join(root,'state'),
      HOME:root,TMPDIR:root,LANG:'en_US.UTF-8',PATH:path.join(app,'tools')+':/usr/bin:/bin',
    }});
    const finished=once(worker,'exit');
    const measure=sampleMemory(process.pid);
    const [code,signal]=await finished;
    assert.equal(code,0,'Export trial failed '+(signal??code));
    console.log('Sampled process tree for the trial',JSON.stringify(measure()));
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
