import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit, totalFrames, type EditDoc} from '../shared/types.ts';
import {deleteClip, duplicateClip, normalizeEdit, orderEdit, splitClip, textSpan} from '../shared/texts.ts';
import {playedSounds} from '../shared/sounds.ts';
import {withAutoCaptions} from '../shared/captions.ts';
import {requireLocks} from '../shared/motionTimeline.ts';
import {selectionAvailable} from '../src/desktop/agentChat.ts';
import {addComment, commentFrame} from '../shared/comments.ts';
import {soundtrackClip} from '../shared/soundtrack.ts';
import type {MotionScene} from '../shared/scene.ts';

const scene: MotionScene = {id:'opening', name:'Opening', version:1, from:0, frames:210,
  layers:[{type:'logo',id:'mark',size:160}]};
const edit:EditDoc = {...emptyEdit(),scenes:[scene],sounds:[{id:'tick',src:'click',start:1}]};

for (const clips of [[], [{id:'take',src:'raw/take.mp4',in:0,out:1}]]) {
  test('voiceover captions and chat selections follow the graphics timeline with '+clips.length+' clips', () => {
    const voice = {id:'voice',src:'sounds/voice.wav',duration:2,start:5};
    const heard = {[voice.src]:[{from:0,to:1,text:'Closing'}]};
    const cut = withAutoCaptions({...edit,clips,texts:[],sounds:[voice]},heard,'lines',()=>'line');
    assert.equal(cut.texts.length,1);
    assert.equal(textSpan(cut,cut.texts[0])?.from,150);
    const request = {project:'v',conversation:'c',turn:'t',base:'saved',range:{from:150,to:210}};
    for (const selection of [{kind:'text',id:'line'},{kind:'sound',id:'voice'}] as const) {
      assert.ok(selectionAvailable(cut,{...request,selection}));
      assert.ok(!selectionAvailable(cut,{...request,selection,range:{from:150,to:211}}));
    }
  });
}

for (const lock of ['scene','layer']) {
  test('a locked '+lock+' follows a moved clip but cannot be trimmed away', () => {
    const clip = {id:'a',src:'raw/take.mp4',in:0,out:4};
    const overlay = {...scene,clip:'a',from:65,frames:20,locked:lock==='scene',
      layers:scene.layers.map(layer=>({...layer,locked:lock==='layer'}))};
    const original = {...edit,clips:[clip],scenes:[overlay]};
    for (const out of [2,2.5]) {
      assert.throws(()=>requireLocks(original,{...original,clips:[{...clip,out}]}),/unlock/i);
    }
    requireLocks(original,{...original,clips:[{...clip,id:'other'},clip]});
  });
}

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
