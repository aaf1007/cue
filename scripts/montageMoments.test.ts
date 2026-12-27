import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(os.tmpdir(),'cue-moments-'));
process.env.STUDIO_REPO = root;
process.env.STUDIO_STATE = path.join(root,'.state');
const {clearStart, recordingMoments} = await import('../server/montageMoments.ts');
const {shotRhythm} = await import('../server/shotRhythm.ts');
after(()=>rm(root,{recursive:true,force:true}));

test('a blurry lead-in may be skipped, while a shaky last frame is a poor closing image', () => {
  const opts = {from:0,length:30,slack:90,ordinal:1,count:1,fps:30,closing:true};
  assert.equal(clearStart(undefined,opts),45);
  assert.equal(clearStart([...Array(22).fill(1),...Array(18).fill(0)],opts),90);
  assert.ok(clearStart([...Array(30).fill(0),...Array(10).fill(1)],opts)<=60);
});

test('locally decoded measurements avoid a blank hold and ignore protected or unavailable recordings', async () => {
  const project = 'test';
  const folder = path.join(root,'videos',project,'raw');
  await mkdir(folder,{recursive:true});
  const src='raw/held.mp4';
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',
    "smptebars=size=192x108:duration=4:rate=30,drawbox=c=black:t=fill:enable='between(t,1,3)'",
    '-c:v','libx264',path.join(folder,'held.mp4')]);
  const source = {src,duration:4};
  const signal = AbortSignal.timeout(10000);
  for (const flags of [{missing:true},{protected:true},{unverified:true},{duration:90}]) {
    assert.equal((await recordingMoments(project,[{...source,...flags}],signal)).size,0);
  }
  await assert.rejects(recordingMoments(project,[source],AbortSignal.abort()),{name:'AbortError'});
  const moments = await recordingMoments(project,[source,{src:'raw/absent.mov',duration:1}],signal);
  assert.deepEqual([...moments.keys()],[src]);
  const {windows:[shot]} = shotRhythm({fps:30,media:[source],moments,preserveOrder:true,reference:{fps:30,shots:[{frames:20}]}});
  assert.ok(shot.in>=3 && shot.out<=4);
});

test('choosing clearer moments cannot reorder, duplicate or shorten any beat', () => {
  for (const fps of [23.976,24,25,30,60]) {
    for (const clips of [1,2,3,17,30,80]) {
      const media = [{src:'raw/one.mp4',duration:12.235},{src:'raw/two.mp4',duration:11.53}];
      const shots = Array.from({length:clips},(_,i)=>({frames:4+(i%7)}));
      const moments = new Map(media.map(({src})=>[src, Array.from({length:122},(_,i)=>i%5)]));
      const input = {fps,media,reference:{fps:30,shots}};
      const plan = shotRhythm({...input,moments});
      assert.deepEqual(plan.windows.map(s=>[s.src,s.frames]),shotRhythm(input).windows.map(s=>[s.src,s.frames]));
      for (const take of media) {
        let end = 0;
        for (const shot of plan.windows.filter(s=>s.src===take.src)) {
          assert.ok(shot.in>=end && shot.out<=take.duration);
          assert.equal(Math.round((shot.out-shot.in)*fps),shot.frames);
          end=shot.out;
        }
      }
    }
  }
});
