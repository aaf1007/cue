import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compileFilm, motionPrompt} from '../server/motionDirector.ts';
import {filmShots, localFilm} from '../server/motionFilm.ts';
import {defaultMotion} from '../shared/motionBrief.ts';
import {allLayers, validateTimeline} from '../shared/motionTimeline.ts';
import {sceneAssets, scenePose} from '../shared/scene.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {emptyEdit, timelineFrames} from '../shared/types.ts';

const edit = {...emptyEdit(),texts:[],clips:[]};
const brief = {...defaultMotion('Make a launch film'),brand:'Studio',copy:'Cut a story.',logo:'pictures/mark-1234abcd.png'};
const pictures = ['pictures/frame-abc12345.png','pictures/video-5412aaaa.png'];
const signal = new AbortController().signal;
function board(segments:number) {
  return toStoryboard({fps:30,audio:'silent',onsets:[],shots:Array.from({length:segments},(_,index)=>({
    fromFrame:index*6,frames:index===segments-1?54:6,brightness:.4,chroma:.7,warmth:.4,motion:0,
    palette:['#102345'],sampleFrame:index*6+2,confidence:.9,
  }))});
}
const storyboard = board(27);

for (const [width,height] of [[1920,1080],[2160,3840],[256,256],[1440,320],[2,4]]) {
  test('the launch montage holds its center with distinct artwork at '+width+' × '+height,()=>{
    const input = {edit,brief:{...brief,format:{width,height}},storyboard};
    const {after} = localFilm(input);
    validateTimeline(after);
    assert.equal(timelineFrames(after),210);
    assert.deepEqual(localFilm(input).after,after);
    const panels = after.scenes!.slice(0,-1);
    assert.equal(new Set(panels.map(scene=>scene.name)).size,26);
    for (const scene of panels) {
      const mark = scene.layers.find(layer=>layer.id==='mark')!;
      for (const at of [0,.5,1]) {
        const pose = scenePose(mark,at);
        assert.deepEqual([pose.x,pose.y],[width/2,height/2]);
      }
      const words = allLayers(scene.layers).flatMap(layer=>layer.type==='text'?[layer.text]:[]);
      assert.ok(words.every(word=>[brief.brand,brief.copy].includes(word)));
    }
    assert.equal(after.scenes!.at(-1)!.name,'End title');
  });
}

test('one product image per open slot, skipping repeated sources, the mark and pictures already used by the agent',async()=>{
  const input = {edit,brief:{...brief,pictures:[...pictures,pictures[0],brief.logo]},storyboard};
  const reply = {scenes:[{shot:14,name:'Close up',layers:[{type:'image',id:'product',src:'image1',width:808,height:556}]}]};
  const {after} = await compileFilm(input,reply,signal);
  const uses = after.scenes!.flatMap(scene=>sceneAssets(scene));
  for (const picture of pictures) assert.equal(uses.filter(src=>src===picture).length,1);
  assert.equal(uses.filter(src=>src===brief.logo).length,after.scenes!.length);
  assert.equal(after.scenes![13].name,'Close up');
  assert.equal(after.scenes!.filter(scene=>scene.name==='Product view').length,1);
});

test('every launch shot except the last can have original procedural artwork',async()=>{
  const input = {edit,brief,storyboard};
  assert.doesNotMatch(motionPrompt(input),/up to eight shots/i);
  const scenes = filmShots(input).slice(0,-1).map(({index})=>({shot:index+1,name:'Custom '+index,
    layers:[{id:'slice',type:'circle',r:75,x:'w*t',y:'h*.2',fill:'#abfe27'}]}));
  const {after} = await compileFilm(input,{scenes},signal);
  assert.equal(after.scenes!.filter(scene=>!!scene.source).length,26);
  assert.equal(after.scenes![25].name,'Custom 25');
  assert.equal(after.scenes![26].name,'End title');
});

test('a long, densely cut storyboard stays within the saved timeline budget',()=>{
  const input = {edit,brief:{...brief,seconds:27.2,pictures},storyboard:board(128)};
  const {after} = localFilm(input);
  assert.equal(after.scenes!.length,128);
  validateTimeline(after);
});
