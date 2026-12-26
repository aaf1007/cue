import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit, type Clip, type MediaInfo} from '../shared/types.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {editorPrivacy} from '../src/desktop/editorPrivacy.ts';
import {cutUrls, mediaUrl} from '../src/api.ts';

const shot: Clip = {id:'a', src:'raw/interview.mp4', in:0, out:4};
const edit = {...emptyEdit(), clips:[shot]};
const covered = {...edit, clips:[{...shot, blur:[{x:.2,y:.4,w:.2,h:.12,from:1,to:2}]}]};
const file: MediaInfo = {src:shot.src, width:1080, height:1920, duration:5, hdr:false, rotation:0,
  thumb:'thumbs/interview.jpg', proxy:'proxies/interview.mp4', revision:'a b'};
const rules = sourceRulesForEdit(covered);

test('a pending refresh or a missing historical file cannot create a player', () => {
  const pending = editorPrivacy(edit, [file], undefined);
  assert.ok(pending.problem);
  assert.deepEqual(pending.media, []);
  for (const media of [[], [{...file, missing:true}]]) {
    const result = editorPrivacy(edit,media,[]);
    assert.match(result.problem!, /recording|footage/i);
    assert.equal(result.repair, null);
  }
});
test('the first local mask clears auxiliary previews before a save', () => {
  const result = editorPrivacy(covered, [file], []);
  assert.equal(result.problem, null);
  assert.equal(result.media[0].thumb, null);
  assert.equal(result.media[0].protected, true);
  assert.deepEqual(result.rules, rules);
  assert.equal(file.protected, undefined);
  assert.equal(file.thumb, 'thumbs/interview.jpg');
  assert.equal(mediaUrl('v1', file), '/media/v1/proxies/interview.mp4?v=a%20b');
  assert.equal(cutUrls('v1',covered,result.media)[shot.src], mediaUrl('v1',file));
  assert.equal(cutUrls('v1',covered,result.media,{desktop:true})[shot.src], mediaUrl('v1',file) + '&view=cut');
});
test('uncovered frames block the player until the creator applies an undoable repair', () => {
  const unsafe = editorPrivacy(edit, [file], rules);
  assert.match(unsafe.problem!, /protected footage/);
  assert.ok(unsafe.repair);
  assert.equal(editorPrivacy(unsafe.repair.edit, [file], rules).problem,null);
  assert.equal(shot.blur, undefined);
  assert.equal(editorPrivacy({...edit,clips:[{...shot,in:2}]}, [file], rules).problem,null);
});
test('a repeated shot with no mask stays hidden for any local or saved rule', () => {
  const next = {...covered, clips:[...covered.clips,{...shot,id:'b'}]};
  assert.match(editorPrivacy(next, [file], []).problem!, /Shot 2/);
  const bad = editorPrivacy({...edit, clips:[{...shot,blur:[{x:0,y:0,h:0,w:0}]}]}, [file], []);
  assert.ok(bad.problem);
  assert.deepEqual(bad.media, []);
});
