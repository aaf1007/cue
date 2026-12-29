import assert from 'node:assert/strict';
import test from 'node:test';
import {aspect, formatForSize, validFormat, videoPresetIds, videoSize} from '../shared/videoFormat.ts';
import {defaultMotion, motionSize, outputFormat, readMotionBrief} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import {resizeVideo} from '../shared/resizeVideo.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';

test('a new canvas preserves the underlying clips, words, sounds and design coordinates', () => {
  const edit = {...emptyEdit(), clips:[{id:'a',src:'raw/a.mov',in:1,out:2}]};
  const next = resizeVideo(edit,'feed');
  assert.equal(next.problem,undefined);
  assert.deepEqual(next.edit,{...edit,width:1080,height:1350});
  assert.equal(next.edit.clips,edit.clips);
  assert.equal(resizeVideo(edit,'portrait').edit,edit);
  assert.equal(resizeVideo(edit,{width:721,height:480}).edit,edit);
});

test('local and inherited partial privacy masks block a frame change', () => {
  const clip = {id:'clip',src:'raw/test.mp4',in:0,out:1};
  const edit = {...emptyEdit(),clips:[{...clip,blur:[{x:0,y:0,w:.5,h:.5}]}]};
  const masked = resizeVideo(edit,'landscape');
  assert.match(masked.problem!,/protect|mask/i);
  assert.equal(masked.edit,edit);
  const rules = sourceRulesForEdit(edit);
  const sibling = {...edit,clips:[clip]};
  assert.equal(resizeVideo(sibling,'landscape',rules).edit,sibling);
  const covered = {...edit,clips:[{...clip,blur:[{x:0,y:0,w:1,h:1}]}]};
  assert.equal(resizeVideo(covered,'landscape',rules).edit.width,1920);
});

for (const format of videoPresetIds) test('round-trip the '+format+' preset', () => {
  const size = videoSize(format);
  assert.ok(validFormat(size));
  assert.equal(formatForSize(size),format);
  assert.deepEqual(videoSize(formatForSize(size)),size);
});

test('custom size is exact and invalid dimensions cannot enter a motion request', () => {
  const brief = defaultMotion('Animate the type on a 720 × 1280 canvas.');
  assert.deepEqual(motionSize(emptyEdit(),readMotionBrief(brief)),{width:720,height:1280});
  assert.equal(aspect({width:720,height:1280}),'9:16');
  assert.equal(aspect(videoSize('wide')),'21:9');
  for (const width of [-2,0,3,2.5,Infinity,NaN,'720',8194,null]) {
    assert.throws(() => readMotionBrief({...brief,format:{width,height:720}}));
  }
  for (const invalid of ['constructor','__proto__',false,[],null,{},'custom',{width:100,height:200,scale:2}]) {
    assert.ok(!validFormat(invalid));
  }
  const edit = {...emptyEdit(),clips:[{src:'raw/a.mov',id:'one',in:0,out:1}]};
  assert.deepEqual(motionSize(edit,brief),{width:edit.width,height:edit.height});
});

for (const [message,format] of [
  ['Turn my 16:9 cut into a 4:5 feed clip','feed'],
  ['Move a square across a 21:9 video','wide'],
  ['Start with 640x480 and adapt to 9:16','portrait'],
  ['Make a 4K vertical video','portrait4k'],
  ['Use 4:3 in the final clip','classic'],
  ['Export 16:9 at 1280 by 720 px',{width:1280,height:720}],
  ['Use a square on the horizon',undefined],
] as const) test('recognize the destination in “'+message+'”', () => {
  assert.deepEqual(outputFormat(message),format);
});
