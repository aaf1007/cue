import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {referenceSheets} from '../server/referenceSheets.ts';
import {toStoryboard} from '../shared/storyboard.ts';

const board = toStoryboard({fps:30,shots:[0,8,16].map(fromFrame=>({
  fromFrame,frames:8,brightness:1,chroma:0,warmth:0,motion:0,
}))});
const signal = new AbortController().signal;
const images = ['red','green','blue'].map(color=>({
  description:'private label',reference:true as const,
  jpeg:execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c='+color+':s=64x48',
    '-frames:v','1','-vcodec','mjpeg','-f','image2pipe','pipe:1']),
}));

test('motion attachments preserve individual stills and omit unselected timing',async()=>{
  const result = await referenceSheets({images,frames:[0,9,17],board,timing:false,signal});
  assert.deepEqual(result.samples.map(s=>s.jpeg),images.map(s=>s.jpeg));
  assert.match(result.guide,/Still 2 · shot 2/);
  assert.doesNotMatch(result.guide,/private|0\.300s/);
});

test('a partial last sheet uses only the approved frames in row order',async()=>{
  const frames = Array.from({length:14},(_,i)=>i);
  const {guide,samples} = await referenceSheets({images:frames.map(i=>images[i%3]),frames,board,timing:true,signal});
  assert.equal(samples.length,2);
  assert.ok(samples.every(s=>s.reference));
  assert.match(guide,/Sheet 2 · shot 2 at 0.300s/);
  const pixels = execFileSync('ffmpeg',['-v','error','-f','image2pipe','-i','pipe:0','-pix_fmt','rgb24','-f','rawvideo','-'],
    {input:samples[1].jpeg});
  const width = 3*64+8;
  assert.equal(pixels.length,width*(2*48+4)*3);
  for(const [i,channel] of [0,1,2,0,1,-1].entries()){
    const offset = ((Math.floor(i/3)*52+24)*width+i%3*68+32)*3;
    const rgb = Array.from(pixels.subarray(offset,offset+3));
    assert.deepEqual(rgb.map(c=>c>80),[0,1,2].map(c=>c===channel));
  }
});

test('failed or cancelled sheet preparation never offers a partial preview',async()=>{
  const input = {images,frames:[0,8,16],board,timing:true,signal};
  await assert.rejects(referenceSheets({...input,images:images.slice(1)}),/unavailable/);
  await assert.rejects(referenceSheets({...input,signal:AbortSignal.abort()}),{name:'AbortError'});
});
