import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit, totalFrames, type EditDoc} from '../shared/types.ts';
import {deleteClip, duplicateClip, normalizeEdit, orderEdit, splitClip, textSpan} from '../shared/texts.ts';
import {playedSounds} from '../shared/sounds.ts';
import {addComment, commentFrame} from '../shared/comments.ts';
import {soundtrackClip} from '../shared/soundtrack.ts';
import type {MotionScene} from '../shared/scene.ts';

const scene: MotionScene = {id:'opening', name:'Opening', version:1, from:0, frames:210,
  layers:[{type:'logo',id:'mark',size:160}]};
const edit:EditDoc = {...emptyEdit(),scenes:[scene],sounds:[{id:'tick',src:'click',start:1}]};

test('a scene-only cut controls preview, export, titles, music, sounds and comments', () => {
  assert.equal(totalFrames(edit),210);
  assert.equal(textSpan(edit,edit.texts[1])?.from,165);
  assert.equal(playedSounds(edit)[0]?.from,30);
  assert.equal(soundtrackClip({...edit,soundtrack:{name:'test',src:'test',duration:9}})?.out,7);
  const commented = addComment(edit,'note',{text:'here'},150);
  assert.equal(commentFrame(commented,commented.comments![0]),150);
  const saved = JSON.parse(JSON.stringify(orderEdit(edit)));
  assert.deepEqual(normalizeEdit(saved),{edit:saved,warnings:[]});
});

test('a clip anchor survives a split and duplicate, follows reordering and leaves with the clip', () => {
  const first = {...edit,clips:[{id:'a',src:'source',in:0,out:4}],scenes:[{...scene,clip:'a',from:65,frames:10}]};
  const split = splitClip(first,'a',60,'b',({id})=>id+'-copy');
  assert.deepEqual(split.scenes,[{...first.scenes[0],clip:'b',from:5}]);
  const copy = duplicateClip(split,'b','c',({id})=>id+'-copy');
  assert.deepEqual(copy.scenes?.map(s=>[s.id,s.clip]),[['opening','b'],['opening-copy','c']]);
  assert.deepEqual(deleteClip(copy,'b').scenes?.map(s=>s.clip),['c']);
});

test('standalone shots extend footage, overlays never extend a cut past the last clip', () => {
  const shot = {...edit,clips:[{id:'shot',src:'footage',in:0,out:1}]};
  assert.equal(totalFrames(shot),210);
  assert.equal(totalFrames({...shot,scenes:[{...scene,clip:'shot'}]}),30);
  assert.equal(totalFrames(emptyEdit()),1);
});
