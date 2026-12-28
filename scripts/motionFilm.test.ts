import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEdit, timelineFrames, type EditDoc} from '../shared/types.ts';
import {validate} from '../server/validate.ts';
import {scenePose} from '../shared/scene.ts';
import {playedSounds} from '../shared/sounds.ts';
import {allLayers, sceneSpans, validateTimeline} from '../shared/motionTimeline.ts';
import {backgroundRequest, defaultMotion, readMotionBrief, resolveTarget, speechFrame, suggestedMotionParts} from '../shared/motionBrief.ts';
import {maxReferenceStills,toStoryboard} from '../shared/storyboard.ts';
import {filmShots, localFilm} from '../server/motionFilm.ts';

const blank: EditDoc = {...emptyEdit(),texts:[], width:1920,height:1080};
const starts = [0,4,7,10,13,16,19,23,27,31,36,44,58,73,100,135,170];
const storyboard = toStoryboard({fps:30,audio:'present',onsets:starts,shots:starts.map((fromFrame,i) => ({
  fromFrame,frames:(starts[i+1] ?? 210)-fromFrame,brightness:.4,chroma:.8,warmth:.2,motion:0,
  palette:['#212123','#ffaa00'],sampleFrame:fromFrame+1,confidence:.8,
}))});
const brief = defaultMotion('Make a seven-second launch video for Cue in the style of this reference, using my brand kit.');
const make = () => localFilm({edit:blank,brief,storyboard});

for (const [count,notice] of [
  [1,'2 selected product pictures are missing from this draft.'],
  [2,'One selected product picture is missing from this draft.'],
  [3,undefined],
] as const) test('a '+count+'-shot launch accounts for each selected picture',()=>{
  const pictures = ['pictures/phone-1234abce.png','pictures/desk-1234abcf.png'];
  const shots = Array.from({length:count},(_,i)=>({...storyboard.shots[i],fromFrame:70*i,frames:i===count-1?210-70*i:70}));
  const draft = localFilm({edit:blank,brief:{...brief,pictures},storyboard:{...storyboard,shots}});
  assert.equal(draft.after.scenes?.length,count);
  assert.deepEqual(draft.warnings,notice ? [notice] : []);
});

for (const [message,match] of [
  ['I want the same coloring as the test video.',true],
  ['Match the colours of this reference.',true],
  ['Use the Dusk reference palette, including its blue.',true],
  ['Keep its colours.',true],
  ['No voiceover, but use the same color palette as the attached video.',true],
  ['Use my own logo with the same pacing and coloring as in the test video.',true],
  ['Copy the colours from the reference.',true],
  ['Do not use the reference palette.',false],
  ['Use the pacing, but don’t match its colors.',false],
  ["You can’t use the reference colors.",false],
  ['Use our colors rather than the same colors as the reference.',false],
  ['Match the reference colors? No, use ours.',false],
  ['Use the same colors as the example app.',false],
  ['I want the same colors as our logo.',false],
  ['Say “match the colors” in green.',false],
  ['Make this in the style of the reference.',false],
] as const) test('prefill only requested color measurements for “'+message+'”',()=>{
  assert.equal(defaultMotion(message).parts.includes('palette'),match);
  assert.deepEqual(defaultMotion(message).stills,[]);
  assert.deepEqual(suggestedMotionParts(message,['timing']),match ? ['timing','palette'] : ['timing']);
});

for (const [background,ink] of [['#090b0f','#ffffff'],['#ffffff','#000000'],['#10a65f','#000000']]) {
  test('a matched launch ends on '+background+' with contrasting type and mark',()=>{
    const shots = storyboard.shots.map((shot,i)=>i===starts.length-1 ? {...shot,palette:[background]} : shot);
    const matched = {...brief,copy:'Cut by feel.',parts:[...brief.parts,'palette' as const]};
    const {after} = localFilm({edit:blank,brief:matched,storyboard:{...storyboard,shots}});
    validate(after);
    const end = after.scenes!.at(-1)!;
    assert.equal(end.background,background);
    assert.deepEqual(end.layers.map(layer=>layer.fill),[ink,ink,ink]);
    assert.equal(make().after.scenes!.at(-1)!.background,'#12151b');
  });
}

test('merging cuts on the same output frame keeps later shots paired with their own measurements', () => {
  const shots = [0,3,30].map((fromFrame,i)=>({...storyboard.shots[i],fromFrame,frames:[3,27,30][i]}));
  const short = {...defaultMotion('Animate a circle'),seconds:.2};
  const result = filmShots({edit:blank,brief:short,storyboard:{...storyboard,shots}});
  assert.deepEqual(result.map(shot=>[shot.start,shot.reference?.fromFrame]),[[0,0],[3,30]]);
});

for (const [message,brand] of [
  ['Make a seven-second launch video for Northwind Labs in the style of this reference.', 'Northwind Labs'],
  ['Make a logo reveal for “café du jour” with my photos.', 'café du jour'],
  ['Animate a product trailer for Mōri & Co. Use blue.','Mōri & Co'],
  ['Use this launch film. Brand: Field Notes. End on the logo.','Field Notes'],
  ['Make a launch video for YouTube Shorts.', 'Your brand'],
  ['Make a launch film for my new app.', 'Your brand'],
  ['A launch film for two seconds with a slow ending.', 'Your brand'],
  ['Make a Cue launch film.', 'Cue'],
  ['Create a Northwind Labs launch video.', 'Northwind Labs'],
  ['Make a launch film for my app called Limón.', 'Limón'],
] as const) test('prefill the editable brand from “'+message+'”',()=>{
  assert.equal(defaultMotion(message).brand,brand);
});

test('compose an editable, accurately timed release film with a legible hold and distinct original ticks', () => {
  const result = make();
  const {after} = result;
  validate(after);
  assert.equal(timelineFrames(after),210);
  assert.deepEqual(sceneSpans(after).map(({from})=>from),starts);
  assert.deepEqual(playedSounds(after).filter(item=>item.from<30).map(item=>item.from),starts.slice(1,9));
  assert.equal(after.clips.length,0);
  assert.equal(new Set(after.sounds?.map(s=>s.id)).size,after.sounds?.length);
  assert.ok(after.scenes!.at(-1)!.frames>=15);
  assert.ok(after.scenes!.at(-1)!.layers.some(layer=>layer.type==='text' && layer.text==='Cue'));
  assert.ok(new Set(after.scenes!.map(scene=>scene.name)).size>=3);
  for (const scene of after.scenes!.slice(0,-1)) {
    const mark = allLayers(scene.layers).find(layer=>layer.id==='mark')!;
    assert.equal(scenePose(mark,.5).x,960);
    assert.equal(scenePose(mark,.5).y,540);
  }
  assert.deepEqual(make().after,after);
  assert.deepEqual(blank.clips,[]);
});

for (const message of [
  'Change only shot seven’s background to blue.', 'Make shot seven blue.',
  'Could you make the seventh shot blue?', 'Set scene #7 to #2563eb.',
]) test('isolated change preserving the mark and neighboring locks · '+message, () => {
  const original = make().after;
  original.scenes![5].locked = true;
  original.scenes![6].layers.find(layer=>layer.id==='mark')!.locked = true;
  assert.equal(resolveTarget(original,message)?.scene,original.scenes![6].id);
  const changed = localFilm({edit:original,brief:{...brief,mode:'revise',message}}).after;
  assert.equal(changed.scenes![6].background,'#2563eb');
  const expected = structuredClone(original);
  expected.scenes![6].background='#2563eb';
  assert.deepEqual(changed,expected);
  assert.throws(() => localFilm({edit:original,brief:{...brief,mode:'revise',message:'Set shot 6 background to red'}}), /lock/i);
});

test('a request for a layer or a compound change never takes the whole-shot color shortcut',()=>{
  assert.equal(backgroundRequest('Make this shot red.'),'only');
  for (const text of ['Make shot 7 longer','Change the logo in shot 7 to black.','Make this shot wider and blue.',
    'Set shot 7 to blue and the logo to red.', 'Make the seventh shot’s logo cream.', 'Do not make shot seven blue.']) {
    assert.equal(backgroundRequest(text),'none',text);
  }
});

test('attach a route to the word under the playhead and keep the source, masks and audio intact', () => {
  const edit:EditDoc = {...blank,clips:[{src:'file',id:'take',in:1,out:6,speed:2,volume:.2,blur:[{x:0,y:0,w:1,h:1}]}]};
  const frame = speechFrame(edit,{file:[{from:2,to:2.5,text:'Vancouver!'}]},'Vancouver');
  assert.equal(frame,15);
  const route = {...defaultMotion('Draw a route across the map when I say Vancouver.'),at:frame!,mode:'overlay' as const};
  const {after} = localFilm({edit,brief:route});
  validate(after);
  assert.deepEqual(after.clips,edit.clips);
  assert.equal(timelineFrames(after),75);
  assert.equal(after.scenes![0].clip,'take');
  assert.equal(sceneSpans(after)[0].from,15);
  assert.ok(after.scenes![0].layers.some(layer=>layer.type==='path'));
});

test('a graphic can be made with no assets, provider, preset footage or captions', () => {
  const {after} = localFilm({edit:blank,brief:defaultMotion('Turn the bars in my logo into a waveform, then a skyline.')});
  validate(after);
  assert.ok(after.scenes![0].layers.length>10);
  assert.ok(after.scenes![0].layers.some(layer=>layer.keys?.length));
  assert.equal(after.texts.length,0);
  assert.equal(playedSounds(after).length,0);
});

test('reject bad references, repeated IDs, unapproved sources and uncontrolled dimensions', () => {
  const stills = Array.from({length:maxReferenceStills},(_,n)=>n);
  assert.deepEqual(readMotionBrief({...brief,stills}).stills,stills);
  assert.throws(()=>readMotionBrief({...brief,stills:[...stills,stills.length]}));
  assert.throws(()=>readMotionBrief({...brief,stills:[0,0]}));
  assert.throws(()=>readMotionBrief({...brief,logo:'file:///secret'}));
  assert.throws(()=>readMotionBrief({...brief,seconds:Infinity}));
  const {after} = make();
  assert.throws(()=>validateTimeline({...after,scenes:[after.scenes![0],after.scenes![0]]}),/ID/);
  assert.throws(()=>validateTimeline({...after,scenes:[{...after.scenes![0],clip:'missing'}]}),/missing/);
});

test('spoken revisions use the chronological shot numbers on the filmstrip',()=>{
  const original = make().after;
  const edit = {...original,scenes:original.scenes!.toReversed()};
  for (const [message,index] of [['Change only shot seven’s background',6],['second scene',1],['the ending',-1],
    ['make the final mark larger',-1],['the middle shot',Math.floor(edit.scenes.length/2)]]) {
    assert.equal(resolveTarget(edit,String(message))?.scene,original.scenes!.at(Number(index))!.id,String(message));
  }
  assert.throws(()=>resolveTarget(edit,'shot 134',{scene:edit.scenes[0].id}),/exists/);
  assert.throws(()=>resolveTarget({...blank,scenes:original.scenes!.slice(0,3)},'shot twelve',{scene:edit.scenes[0].id}),/exists/);
});

test('rapid cuts use a short single attack and keep the separate two-stage mouse click intact',async()=>{
  const {makeSound} = await import('../server/soundMaker.ts');
  const sounds = make().after.sounds!;
  assert.ok(sounds.every(sound=>sound.src==='tick'));
  const tick=makeSound('tick');
  const click=makeSound('click');
  assert.ok(tick.length<=44+4*48_000*.05);
  assert.ok(click.length>44+4*48_000*.1);
  assert.ok(tick.equals(makeSound('tick')));
});

for (const [message,seconds,format] of [
  ['Make three two-second shots in portrait',6,'portrait'],
  ['Make three two-second animated shots in portrait',6,'portrait'],
  ['Make a square animation for 3.5s',3.5,'square'],
  ['A seven-second launch video in 16:9',7,'landscape'],
  ['Make four three-second silent shots',12,'project'],
  ['Make two 3-second scenes in 9:16',6,'portrait'],
  ['Make a short transition',7,'project'],
] as const) test('brief defaults for '+message,()=>{
  const brief=defaultMotion(message);
  assert.deepEqual([brief.seconds,brief.format],[seconds,format]);
});
