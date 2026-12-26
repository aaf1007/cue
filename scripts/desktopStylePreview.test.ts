import assert from 'node:assert/strict';
import {test} from 'node:test';
import {previewShots, previewEdit} from '../src/desktop/stylePreview.ts';
import {STARTER_STYLES} from '../shared/desktopStyle.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {motionPlan} from '../shared/texts.ts';
import type {EditDoc, MediaInfo} from '../shared/types.ts';

const file: MediaInfo = {
  duration: 4, width:1080,height:1920,hdr:false, rotation:0, src:'raw/clip.mov',proxy:'proxies/clip.mp4',thumb:null,
};
const doc: EditDoc = {
  version:2, fps:30, width:1080, height:1920,
  clips:[{id:'one',src:file.src,in:1,out:3},{id:'two',src:file.src,in:0,out:2}],
  texts:[{id:'line',kind:'caption',clip:'two',text:'I see it'}, {id:'hidden',hidden:true,kind:'caption',text:'secret'}],
};
test('compare the same selected cut shot and visible caption without leaking other details', () => {
  const shots = previewShots(doc, [file]);
  assert.equal(shots[1].from, 60);
  assert.equal(shots[1].file, file);
  const views = STARTER_STYLES.map(style => previewEdit({style,shot:shots[1],edit:doc,phrase:'sample'}));
  for (const view of views) {
    assert.deepEqual(view.texts.map(t => t.text), ['I see it']);
    assert.deepEqual(view.clips.map(c=>[c.src,c.in,c.out]), doc.clips.map(c=>[c.src,c.in,c.out]));
  }
});
for (const media of [[], [{...file,missing:true}], [{...file,protected:true}], [{...file,proxy:'../bad.mp4'}],
  [{...file,src:'raw/wrong.mov'}], [{...file,duration:1}]]) {
  test('no preview from missing or restricted source ' + JSON.stringify(media), () => {
    assert.deepEqual(previewShots(doc, media), []);
  });
}
test('a mask disallows other uses of the same recording and same-stem aliases', () => {
  const cut = {...doc, clips:[{...doc.clips[0],src:'raw/CLIP.mp4',blur:[{x:0,y:0,w:.4,h:.4}]},doc.clips[1]]};
  assert.deepEqual(previewShots(cut, [file]), []);
});
test('sample media and words are deterministic, isolated from the cut and editable', () => {
  const options = {style:{...STARTER_STYLES[0],design:yellowLoop},edit:doc,phrase:'Hello again'};
  const view = previewEdit(options);
  assert.deepEqual(view, previewEdit(options));
  assert.doesNotMatch(JSON.stringify(view), /secret|I see it|clip.mov/);
  assert.equal(view.texts[0].text,'Hello again');
  assert.equal(motionPlan(view).drawings.size, 1);
  assert.equal(previewEdit({...options,phrase:'Other words'}).texts[0].text, 'Other words');
});

test('do not open a mismatched proxy or a file belonging to a different project', () => {
  assert.deepEqual(previewShots(doc,[{...file,proxy:'proxies/other.mp4'}]), []);
  assert.deepEqual(previewShots(doc,[{...file,projectId:'other'}],'here'), []);
});

test('preview an instance clock without injecting the destination transcript into sample mode', () => {
  const timing = {relativeTo:'caption' as const,offset:0,duration:1.2};
  const target = {captionId:'line',first:1,count:1,timing};
  const style = {...STARTER_STYLES[0],design:yellowLoop};
  const sample = previewEdit({edit:doc,style,phrase:'Another morning',target});
  assert.deepEqual(sample.texts[0].originalMotion?.design.timing,timing);
  assert.equal(sample.texts[0].text,'Another morning');
  const live = previewEdit({edit:doc,style,phrase:'Another morning',target,shot:previewShots(doc,[file])[1]});
  assert.equal(live.texts[0].originalMotion?.anchor.first,1);
  assert.equal(live.texts[0].text,'I see it');
  assert.deepEqual(live.preset?.design?.timing,yellowLoop.timing);
});
