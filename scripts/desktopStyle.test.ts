import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  STARTER_STYLES, applyDesktopStyle, pinDesktopStyle, styleGuidance, styleNewItems, validateDesktopStyle,
  withCaptionDrawing, type DesktopStyle,
} from '../shared/desktopStyle.ts';
import {yellowLoop} from '../shared/motionExamples.ts';
import {bindMotion, resolveMotion} from '../shared/originalMotion.ts';
import type {EditDoc, TextItem} from '../shared/types.ts';
import {loadStyles, saveStyle} from '../src/desktop/styleBook.ts';

const source: TextItem = {
  id: 'private-caption', text: 'private words', kind: 'caption', clip: 'private-shot',
  note: 'private note', follow: {type: 'highlight', at: [0, 0.47]},
};
source.originalMotion = {...bindMotion(source, yellowLoop, {first: 0, count: 2, fps: 30}), split: {origin: 4421, clip: 30, caption: 16}};
const personal: DesktopStyle = {
  ...STARTER_STYLES[0], id: 's-' + crypto.randomUUID(), title: 'One take', grade: 'film', instructions: 'Leave room for breath.',
};
const drawn = withCaptionDrawing(personal, source);
const cut: EditDoc = {
  version: 2, fps: 30, width: 1080, height: 1920, notes: 'Keep my brief',
  clips: [{id: 'a', src: 'raw/one.mp4', in: 1, out: 6, speed: 1.2, effects: {move: {type: 'shake'}}}],
  texts: [
    {id: 'line', kind: 'caption', clip: 'a', text: 'Choose this phrase instead', follow: {type: 'highlight', at: [0, .5, .9, 1.2]}},
    {id: 'other', kind: 'caption', text: 'No word times', clip: 'a'},
    {id: 'untouched', kind: 'picture', text: '', src: 'pictures/personal.jpg'},
  ],
};
const target = {captionId: 'line', first: 1, count: 2};

test('the six starters have stable identities and valid defaults', () => {
  assert.deepEqual(STARTER_STYLES.map(s => s.id), ['bold','clean','serif','typewriter','pixel','handwritten']);
  STARTER_STYLES.forEach(validateDesktopStyle);
});

test('save only the validated design, rebind to local words and timing, keep the pinned design independent', () => {
  assert.doesNotMatch(JSON.stringify(drawn), /private|origin|anchor|fingerprint|split|follow|4421/);
  assert.deepEqual(drawn.design, source.originalMotion!.design);
  assert.notEqual(drawn.design, source.originalMotion!.design);
  const before = structuredClone(cut);
  const applied = applyDesktopStyle(cut, drawn, target);
  const instance = applied.texts[0].originalMotion!;
  assert.equal(instance.split, undefined);
  const motion = resolveMotion(applied.texts[0], 30)!;
  assert.deepEqual(motion.words.map(w => w.word), ['this','phrase']);
  assert.equal(motion.from, 15);
  assert.equal(applied.texts[1].originalMotion, undefined);
  assert.deepEqual(applied.texts[2], cut.texts[2]);
  assert.deepEqual(applied.clips[0], {...cut.clips[0], effects: {...cut.clips[0].effects, look: {type: 'film'}}});
  assert.equal(applied.notes, cut.notes);
  assert.equal(applied.texts[0].font, drawn.font);
  assert.match(styleGuidance(applied), /Leave room for breath/);
  assert.doesNotMatch(styleGuidance(applied), /layers|raw\/|private|Choose this/);
  instance.design.layers[0].width = 17;
  assert.deepEqual(applied.preset, drawn);
  assert.notEqual(applied.preset!.design, drawn.design);
  assert.deepEqual(cut, before);
});

test('new videos pin an unbound design, then default only new items without overwriting explicit changes', () => {
  const empty = pinDesktopStyle({...cut, clips: [], texts: []}, drawn);
  assert.deepEqual(empty.clips, []);
  assert.deepEqual(empty.texts, []);
  const first = styleNewItems(empty, {...empty, clips: cut.clips, texts: [{...cut.texts[0], color:'#123456'}]});
  assert.equal(first.texts[0].color, '#123456');
  assert.equal(first.texts[0].font, drawn.font);
  assert.equal(first.texts[0].originalMotion, undefined);
  assert.equal(first.clips[0].effects?.look?.type, 'film');
  const revised = {...first, texts:[{...first.texts[0], font: undefined}], clips:cut.clips};
  assert.deepEqual(styleNewItems(first, revised), revised);
  assert.equal(styleGuidance(cut), '');
});

for (const choice of [undefined, {...target, captionId:'other'}, {...target, captionId:'gone'}, {...target, first: 4}, {...target, count:0}]) {
  test('reject missing motion anchors or timing ' + JSON.stringify(choice), () => {
    const before = structuredClone(cut);
    assert.throws(() => applyDesktopStyle(cut, drawn, choice), /caption|words|timing|count/i);
    assert.deepEqual(cut, before);
  });
}
for (const patch of [
  {id:'../video'}, {src:'raw/recording.mov'}, {title:' '}, {instructions:'Get https://example.com/data'},
  {version:1.5}, {font:'url(/tmp/font)'}, {grade:'bogus'}, {scale:Infinity}, {y:-1}, {enter:'bounce'},
  {color:'red'}, {highlight:'#abc'}, {pacing:'never'}, {design:source.originalMotion}, {design:{...yellowLoop,text:'hidden'}},
  {design:{...yellowLoop,layers:[{...yellowLoop.layers[0], src:'/tmp/movie.mp4'}]}},
]) {
  test('reject untrusted style field ' + JSON.stringify(patch).slice(0, 65), () => {
    assert.throws(() => validateDesktopStyle({...drawn,...patch}));
  });
}
function memory() {
  return {
    json:null as string|null,
    getItem(){return this.json},
    setItem(_key:string,value:string){this.json=value},
  };
}
test('append versions without changing prior snapshots or allowing stale saves', () => {
  const store = memory();
  const saved = saveStyle(drawn, store);
  const second = {...drawn,version:2,title:'A new name'};
  saveStyle(second, store);
  assert.equal(saved[0].title, drawn.title);
  assert.deepEqual(loadStyles(store), [second,...STARTER_STYLES]);
  assert.ok(store.json?.includes(drawn.title));
  assert.throws(() => saveStyle(second, store), /changed/i);
  assert.throws(() => saveStyle(STARTER_STYLES[0], store));
});
for (const json of ['{', '{}', '[{}]', JSON.stringify([{...drawn,version:2}]), JSON.stringify([{...drawn, text:'private'}])]) {
  test('corrupt style storage cannot be overwritten ' + json.slice(0, 40), () => {
    const store = {...memory(), json};
    assert.throws(() => loadStyles(store), /read/i);
    assert.throws(() => saveStyle(drawn, store), /read/i);
    assert.equal(store.json, json);
  });
}
test('storage failure is explicit', () => {
  assert.throws(() => saveStyle(drawn, {...memory(),setItem(){throw new Error('quota')}}), /save/i);
});

test('using caption timing on an untimed destination changes only the instance', () => {
  const timing = {relativeTo:'caption' as const,offset:.2,duration:1.2};
  const applied = applyDesktopStyle(cut, drawn, {captionId:'other',first:0,count:2,timing});
  assert.deepEqual(applied.texts[1].originalMotion?.design.timing, timing);
  assert.equal(resolveMotion(applied.texts[1],cut.fps)?.from,6);
  assert.deepEqual(applied.preset?.design?.timing, yellowLoop.timing);
  assert.equal(applied.texts[0].originalMotion, undefined);
});

test('reject hidden source, hidden destination and a drawing outside its new caption', () => {
  assert.throws(() => withCaptionDrawing(personal,{...source,hidden:true}), /visible caption/);
  assert.throws(() => applyDesktopStyle({...cut,texts:[{...cut.texts[0],hidden:true}]},drawn,target), /visible caption/);
  assert.throws(() => applyDesktopStyle(cut, drawn, {...target,timing:{relativeTo:'caption',offset:8,duration:1}}),/outside/);
});
