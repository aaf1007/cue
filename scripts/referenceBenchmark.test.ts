import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {link, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {benchmark, summarizeCuts} from './referenceBenchmark.ts';

test('one detection can match only one annotation, and matches cannot cross files', () => {
  const groups = summarizeCuts([
    {kind:'montage',expected:[3,5],actual:[4]},
    {kind:'montage',expected:[],actual:[5]},
    {kind:'talking-head',expected:[12],actual:[10]},
    {kind:'screen',expected:[8,14],actual:[8,15]},
  ]);
  assert.deepEqual(groups.map(row => [row.hits,row.missed,row.extra,row.passed]),
    [[1,1,1,false],[0,1,1,false],[2,0,0,true]]);
  assert.equal(groups[0].precision,.5);
  assert.equal(groups[0].recall,.5);
  assert.equal(groups[2].meanError,.5);
  assert.equal(groups[2].maxError,1);
});

test('require both 95 percent thresholds and actual annotations in all three groups', () => {
  const expected = Array.from({length:20},(_,i) => i*3+1);
  const rows = summarizeCuts([
    {kind:'montage',expected,actual:[...expected.slice(1),120]},
    {kind:'screen',expected:[],actual:[]},
  ]);
  assert.equal(rows[0].precision,.95);
  assert.equal(rows[0].recall,.95);
  assert.deepEqual(rows.map(row => row.passed),[true,false,false]);
  const weak = summarizeCuts([
    {kind:'montage',expected,actual:[...expected,120,150]},
    {kind:'screen',expected,actual:expected.slice(2)},
  ]);
  assert.ok(weak.every(row => !row.passed));
});

test('local annotations accept relative paths, reject duplicate files and keep paths out of reports', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'cue-annotations-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = 'Private subject.mp4';
  const movie = path.join(dir,file);
  const manifest = path.join(dir,'annotations.json');
  const filter = 'color=red:s=160x90:r=30:d=0.4[a];color=blue:s=160x90:r=30:d=0.6[b];[a][b]concat=n=2:v=1:a=0';
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',filter,'-c:v','libx264',movie]);
  const first = {kind:'montage',file,cuts:[12]};
  await writeFile(manifest,JSON.stringify([first]));
  const result = await benchmark(manifest);
  assert.equal(result[0].hits,1);
  assert.equal(result[0].meanError,0);
  assert.deepEqual(result.map(row => row.passed),[true,false,false]);
  assert.doesNotMatch(JSON.stringify(result),/Private|\.mp4|cue-annotations/);
  await link(movie,path.join(dir,'alias.mp4'));
  await writeFile(manifest,JSON.stringify([first,{...first,file:'alias.mp4',kind:'screen'}]));
  await assert.rejects(benchmark(manifest),/same video/);
  for (const cuts of [[0],[1.5],[18,12],[12,12],[30]]) {
    await writeFile(manifest,JSON.stringify([{...first,cuts}]));
    await assert.rejects(benchmark(manifest),/cut frames/);
  }
});
