import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit, timelineFrames} from '../shared/types.ts';
import {localFilm} from '../server/motionFilm.ts';
import {motionChoices, motionDecisions, tryMotionChoice} from '../src/desktop/motionChoices.ts';

const brief = {...defaultMotion('Make a seven second launch video.'),brand:'Juniper'};
const edit = {...emptyEdit(),sounds:[{id:'old',src:'tick',start:0,volume:.6}]};

test('the brand-only opening is reversible, editable and holds timing across a new sound mix',()=>{
  const result = localFilm({brief,edit});
  const {after} = result;
  const [opening,sound] = motionChoices(edit,result,brief);
  assert.equal(opening.kind,'opening');
  assert.equal(sound.kind,'sound');
  assert.match(opening.pitch,/initial/);
  const clean = tryMotionChoice(after,opening,'B');
  assert.deepEqual(clean.scenes![0].layers.filter(l=>!l.hidden).map(l=>l.id),['mark']);
  assert.deepEqual(clean.scenes!.slice(1),after.scenes!.slice(1));
  assert.equal(clean.sounds,after.sounds);
  assert.deepEqual(tryMotionChoice(clean,opening,'A'),after);
  clean.scenes![0].locked=true;
  assert.throws(()=>tryMotionChoice(clean,opening,'A'),/Unlock/);
  const soft = tryMotionChoice(clean,sound,'B');
  assert.equal(soft.scenes,clean.scenes);
  assert.equal(timelineFrames(soft),timelineFrames(after));
  assert.deepEqual(soft.sounds![0],edit.sounds[0]);
  assert.equal(soft.sounds![1].volume,after.sounds![1].volume!*.4);
  assert.deepEqual(tryMotionChoice(soft,sound,'B'),soft);
  assert.deepEqual(tryMotionChoice(soft,sound,'A'),clean);
  const saved = motionDecisions([{...opening,answer:'B'},{...sound,answer:'B',delegated:true}],'abc');
  assert.equal(saved[0].answer,'Just the initial');
  assert.equal(saved[1].explanation,sound.pitch);
  assert.doesNotMatch(JSON.stringify(saved),/layers|artwork":|levels/);
});

for (const intent of ['Make a silent launch film','Make a launch film with softer sounds']) {
  test('skip known audio choices for '+intent,()=>{
    const request = {...brief,message:intent};
    const result = localFilm({brief:request,edit});
    assert.deepEqual(motionChoices(edit,result,request).map(c=>c.kind),['opening']);
  });
}
