import {localMatch} from '../server/localMatch.ts';
import {measuredLine, validPattern} from '../shared/referencePattern.ts';
import {sourcePrivacyProblem, sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {recordingSources,validVisuals} from '../shared/visuals.ts';
import {referenceTimeline} from '../shared/visualRhythm.ts';
import {splitClip,normalizeEdit} from '../shared/texts.ts';
import {clipSpans} from '../shared/timing.ts';
import {applyDesktopStyle, STARTER_STYLES} from '../shared/desktopStyle.ts';
import {updateClip} from '../shared/captionTiming.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {InvalidSuggestion, planEdit} from '../server/assistantPlan.ts';
import {classifyText} from '../server/referenceCaption.ts';
import {editorPrivacy} from '../src/desktop/editorPrivacy.ts';
import {matchReference, referenceSummary, styleReference} from '../server/assistantStyle.ts';
import {defaultMatch, validMatch} from '../shared/referenceMatch.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import type {FinishedReference} from '../server/finishedReference.ts';

const reference: FinishedReference = {kind:'file', fps:30,
  shots:[13,32,27,33,17,40,48,25,40].map((frames, i) => ({
    frames, fromFrame:[0,13,45,72,105,122,162,210,235][i],
    chroma:21, motion:1, brightness:42, warmth:15, effects:{look:{type:'warm'}},
  }))};
const shot = {id:'voice',src:'raw/speaker.mov',in:0,out:38};
const edit:EditDoc = {...emptyEdit(), clips:[shot], texts:[]};
for (const kind of ['caption','title'] as const) {
  test('matched '+kind+' size is independent of output resolution', () => {
    const at = (size:number) => measuredLine({...edit,width:16*size,height:9*size},kind,{y:.4,height:.03});
    assert.deepEqual(at(240),at(120));
    assert.deepEqual(at(60),at(120));
  });
}
const plan = (operations:unknown[]) => planEdit({before:edit, operations, selection:null, policy:'Hybrid', media:[],
  reference, match:defaultMatch});

for (const captions of [0, 1, 38]) test('a fast montage cannot truncate a take with ' + captions + ' timed lines', () => {
  const before:EditDoc = {...edit, texts:Array.from({length:captions}, (_, i) =>
    ({id:'line'+i, kind:'caption', text:'…', clip:shot.id, start:i, dur:1}))};
  const result = matchReference(before, reference, ['shots','pacing']);
  assert.equal(result.clips[0].out, 38);
  assert.equal(result.clips[0].effects?.look?.type,'warm');
});
for (const set of [{in:1}, {out:5}, {speed:2}, {muted:true}, {volume:.2}]) {
  test('keep cuts rejects an indirect ' + Object.keys(set)[0] + ' change', () => {
    assert.throws(() => plan([{op:'clip',id:shot.id,set}]), InvalidSuggestion);
  });
}
test('only checked parts may be copied', () => {
  assert.ok(validMatch(defaultMatch));
  assert.ok(!validMatch({...defaultMatch,parts:['text','text']}));
  assert.ok(!validMatch({...defaultMatch,parts:['text','speed']}));
  const next = matchReference(edit,reference,['shots'],{keepCuts:true,parts:['text']});
  assert.deepEqual(next,edit);
  assert.equal(plan([{op:'matchReference',parts:['shots','pacing']}])?.automatic,false);
});

test('a constant headline stays distinct from subtitles, even when both are present', () => {
  const top = {width:.7, count:26, y:.245, height:.041, ink:[251,244,205]};
  const phrases = Array.from({length:6}, (_,i) => ({width:.35+i*.04,count:8+i,y:.56,height:.032,ink:[244,250,248]}));
  const solo = classifyText(phrases.map(() => [top]));
  assert.ok(solo.title);
  assert.equal(solo.caption,undefined);
  const both = classifyText(phrases.map(item => [top,item]));
  assert.ok(both.title && both.caption);
  const before:EditDoc = {...edit,texts:[{id:'headline',text:'Mine',kind:'title'},{id:'line',text:'Hello',kind:'caption'}]};
  const after = matchReference(before,{...reference,...both},['titles']);
  assert.equal(after.texts[0].y,both.title.y);
  assert.deepEqual(after.texts[1],before.texts[1]);
  assert.equal(after.texts[0].text,'Mine');
});

const main = {src:shot.src,duration:38,width:1080,height:1920,hdr:false,rotation:0,thumb:null,proxy:null};
const screen = {...main,src:'raw/Screen recording.mov',duration:10};

test('style requests and saved matches do not inherit local storyboard data or nested metadata', () => {
  const look = {type:'warm' as const,amount:.35,words:'Private words'};
  const move = {type:'push-in' as const,debug:'Private label'};
  const transition = {type:'dissolve' as const,dur:.25,src:'Private source'};
  const local = {...reference,audio:'present' as const,onsets:[0,4,7],privateName:'Private file',
    caption:{y:.45,height:.025,color:'#ffffaa',text:'Private line'},
    shots:reference.shots.map((shot,i) => ({...shot,sampleFrame:shot.fromFrame+1,confidence:.86,
      palette:['#123abc'],subjects:[],typeRegions:[],camera:{easing:'linear' as const,poses:[],confidence:.6},
      effects:{look,move},...(i && {transition})}))};
  const summary = referenceSummary(local);
  assert.equal(summary.kind,'file');
  assert.equal(summary.shotCount,reference.shots.length);
  assert.deepEqual(summary.caption,{y:.45,height:.025,color:'#ffffaa'});
  assert.equal(summary.shots[0].brightness,42);
  assert.equal(summary.shots[0].fromFrame,0);
  const original = {...edit,clips:[shot,{...shot,id:'second'}]};
  const {after,pattern} = localMatch({edit:original,reference:local,media:[main],match:defaultMatch,heard:{}});
  assert.ok(pattern && validPattern(pattern));
  assert.deepEqual(after.clips[0].effects,{look:{type:'warm',amount:.35},move:{type:'push-in'}});
  assert.deepEqual(after.clips[1].transition,{type:'dissolve',dur:.25});
  for (const projected of [summary,pattern,after]) {
    assert.doesNotMatch(JSON.stringify(projected),/Private|sampleFrame|palette|subjects|typeRegions|camera|confidence|onsets|"audio"/);
  }
  assert.equal(local.shots[0].effects.look.words,'Private words');
  assert.equal(local.onsets.length,3);
});

for (const fps of [24,30,60]) test('a short reference repeats at its measured pace across the full take at '+fps+' fps', () => {
  const pattern = {kind:'file' as const,fps,shots:[{frames:fps},{frames:fps}]};
  const {after} = localMatch({edit:emptyEdit(),reference:pattern,media:[main],match:defaultMatch,heard:{}});
  assert.equal(after.clips.length,1);
  const {visuals,id,...host} = after.clips[0];
  assert.deepEqual(host,{src:main.src,in:0,out:38});
  assert.deepEqual(visuals,Array.from({length:19},(_,i) => ({
    from:(2*i+1)*after.fps,frames:after.fps,kind:'punch',auto:true,
  })));
  const slower = {...pattern,shots:[{frames:3*fps},{frames:3*fps}]};
  const slow = matchReference(edit,slower,undefined,defaultMatch);
  assert.deepEqual(slow.clips[0].visuals?.map(v => v.from),[3,9,15,21,27,33].map(t => t*edit.fps));
});

test('a saved style and an agent pacing request use the same beats without cutting the narration', () => {
  const {after,pattern} = localMatch({edit:emptyEdit(),reference,media:[main],match:defaultMatch,heard:{}});
  const visuals = after.clips[0].visuals!;
  assert.ok(visuals.length > reference.shots.length && visuals.at(-1)!.from > 35*edit.fps);
  assert.ok(validVisuals(visuals));
  const saved = applyDesktopStyle(edit,{...STARTER_STYLES[1],pattern});
  assert.deepEqual(saved.clips[0].visuals,visuals);
  const agent = (out:number) => planEdit({before:emptyEdit(),selection:null,media:[main],reference,
    policy:'Review',match:defaultMatch,operations:[
      {op:'addClip',id:shot.id,src:main.src,in:0,out}, {op:'matchReference',parts:['pacing']},
    ]});
  assert.deepEqual(agent(main.duration)?.after.clips,[{...shot,visuals}]);
  assert.throws(() => agent(.43),/locked footage/);
  const disabled = matchReference(edit,reference,['pacing'],{keepCuts:true,parts:['shots']});
  assert.deepEqual(disabled,edit);
});

test('repeating a fractional frame interval does not accumulate drift or run past the final word', () => {
  const {cycle,beats} = referenceTimeline(edit,[13,16],24);
  assert.equal(cycle,36.25);
  assert.equal(beats[60].from,Math.round(30*cycle));
  assert.equal(beats.at(-1)!.from + beats.at(-1)!.len,38*edit.fps);
  const fast = {kind:'file' as const,fps:30,shots:[{frames:9},{frames:9}]};
  const visuals = matchReference(edit,fast,undefined,defaultMatch).clips[0].visuals!;
  assert.ok(visuals.length && validVisuals(visuals));
  assert.ok(visuals.every(v => v.frames >= 14 && v.from + v.frames <= 38*edit.fps));
});

test('multi-shot timelines keep proportional alignment and one-shot examples do not invent beats', () => {
  const multi = {...edit,clips:[shot,{...shot,id:'two'}]};
  assert.deepEqual(referenceTimeline(multi,[30,30],30).beats.map(v => v.from),[0,38*edit.fps]);
  assert.equal(referenceTimeline(edit,[30],30).beats.length,1);
  assert.equal(referenceTimeline(edit,[30,30]).cycle,38*edit.fps);
});

test('local first cut uses timed speech and only carries measurements into a reusable style',() => {
  const preview = localMatch({edit:{...edit,clips:[]},reference,media:[main,screen],match:defaultMatch,
    heard:{[shot.src]:[{from:1.91,to:2.3,text:'Welcome'},{from:12,to:12.2,text:'Back'}]}});
  assert.equal(preview.after.clips[0].out,38);
  assert.equal(preview.after.texts.length,2);
  assert.equal(preview.after.clips[0].visuals?.[0].from,57);
  assert.equal(preview.after.clips[0].visuals?.[0].kind,'punch');
  assert.equal(preview.referenceFps,reference.fps);
  assert.deepEqual(preview.after.texts.map(item => item.text),['Welcome','Back']);
  assert.ok(preview.pattern && validPattern(preview.pattern));
  assert.ok(!validPattern({...preview.pattern,shots:[{frames:1,src:main.src} as {frames:number}]}));
  assert.doesNotMatch(JSON.stringify(preview.pattern),/speaker|Welcome|brightness|fromFrame/);
  const style = {...STARTER_STYLES[1],pattern:preview.pattern};
  assert.ok(applyDesktopStyle(edit,style).clips[0].visuals?.length);
  assert.deepEqual(edit.clips[0],shot);
});

test('automatic inserts are opt-in, exclude private sources and keep host audio',() => {
  const match = {...defaultMatch,parts:['overlays' as const]};
  const next = matchReference(edit,reference,undefined,match,[main, {...screen,src:'raw/Private.mov',protected:true},screen]);
  const visuals = next.clips[0].visuals!;
  assert.ok(visuals.length && visuals.every(v => v.kind === 'screen' && v.src === screen.src));
  assert.ok(validVisuals(visuals));
  assert.deepEqual(recordingSources(next),new Set([main.src,screen.src]));
  assert.deepEqual(normalizeEdit(next).edit.clips,next.clips);
  const rules = sourceRulesForEdit({...edit,clips:[{...shot,src:screen.src,blur:[{x:0,y:0,w:1,h:1}]}]});
  assert.match(sourcePrivacyProblem(next,rules)!,/protected/);
  assert.equal(sourcePrivacyProblem(next,[]),null);
  const {visuals:_,...original} = next.clips[0];
  assert.deepEqual(original,shot);
});

test('insert operations use valid source and destination windows and carry offsets through a split',() => {
  const op = {op:'insert',id:shot.id,src:screen.src,kind:'broll',in:1,from:30,frames:90};
  const insert = (operations:unknown[]) => planEdit({before:edit, operations, selection:null,policy:'Hybrid',media:[main,screen]});
  const preview = insert([op])!;
  assert.equal(preview.automatic,false);
  const after = splitClip(preview.after,shot.id,60,'next',() => 'line');
  assert.deepEqual(clipSpans(after).map(s => s.clip.visuals?.[0]),[
    {from:30,frames:30,kind:'broll',src:screen.src,in:1},
    {from:0,frames:60,kind:'broll',src:screen.src,in:2},
  ]);
  const trimmed = updateClip(preview.after,shot.id,c => ({...c,in:2}));
  assert.deepEqual(trimmed.clips[0].visuals,after.clips[1].visuals);
  for (const patch of [{from:1.5},{from:1140},{in:9},{src:'raw/not-selected.mov'},{kind:'other'}]) {
    assert.throws(() => insert([{...op,...patch}]),InvalidSuggestion);
  }
  assert.throws(() => insert([op,op]),InvalidSuggestion);
  assert.throws(() => plan([op]),InvalidSuggestion);
});

test('an unlocked first cut uses every selected take in order and maps the opening and closing beats', () => {
  const media = [main,screen,{...main,src:'raw/three.mov'},{...main,src:'raw/four.mov'}];
  const {after} = localMatch({edit:emptyEdit(),media,reference,match:{keepCuts:false,parts:[]},heard:{}});
  assert.deepEqual(after.clips.map(c => c.src),media.map(m => m.src));
  assert.deepEqual(clipSpans(after).map(c => c.len),[13,33,40,40]);
  assert.ok(after.clips.every(c => !c.visuals && !c.effects));
});

test('matching again fills gaps around a manual insert and replaces only generated punch-ins',() => {
  const manual = {from:54,frames:90,kind:'broll' as const,src:screen.src,in:1};
  const before = {...edit,clips:[{...shot,visuals:[manual]}]};
  const choices = {keepCuts:true,parts:['rhythm' as const]};
  const a = matchReference(before,reference,undefined,choices);
  assert.ok(a.clips[0].visuals!.some(v => v.auto && v.kind === 'punch'));
  assert.ok(validVisuals(a.clips[0].visuals!));
  const b = matchReference(a,{...reference,shots:reference.shots.slice(0,1)},undefined,choices);
  assert.deepEqual(b,before);
  const measured = styleReference(before);
  assert.deepEqual(measured.shots.map(s => s.frames),[54,90,996]);
  assert.ok(!JSON.stringify(measured).includes(screen.src));
});

test('Script refuses to mount a player for an uncovered host or protected insert, and recovers after removal', () => {
  const mask = {x:0,y:0,w:1,h:1};
  const rules = (src:string) => sourceRulesForEdit({...edit,clips:[{...shot,src,blur:[mask]}]});
  const media = [main,screen];
  assert.ok(editorPrivacy(edit,media,rules(main.src)).problem);
  const unsafe = {...edit,clips:[{...shot,visuals:[{kind:'screen' as const,from:30,frames:40,in:0,src:screen.src}]}]};
  assert.match(editorPrivacy(unsafe,media,rules(screen.src)).problem!,/protected/);
  assert.ok(editorPrivacy(unsafe,[main],[]).problem);
  assert.equal(editorPrivacy(edit,media,rules(screen.src)).problem,null);
});

test('a caption-only Cue match resolves the other theme without changing titles or words', () => {
  const original:EditDoc = {...edit,style:'bold',texts:[{id:'example',kind:'caption',text:'Never copy',clip:shot.id,dur:1}]};
  const target:EditDoc = {...edit,style:'clean',texts:[
    {id:'mine',kind:'caption',text:'Keep me',clip:shot.id,dur:1,font:'Caveat',scale:2,color:'#001234'},
    {id:'title',kind:'title',text:'Title',color:'#112233'}]};
  const result = planEdit({before:target,reference:styleReference(original),operations:[{op:'matchReference'}],
    selection:null,policy:'Review',media:[main],match:{keepCuts:true,parts:['text']}})!.after;
  assert.equal(result.style,target.style);
  assert.deepEqual(result.texts[1],target.texts[1]);
  assert.equal(result.texts[0].font,'Montserrat');
  assert.equal(result.texts[0].color,'#ffffff');
  assert.equal(result.texts[0].text,'Keep me');
  assert.ok(result.texts[0].scale && result.texts[0].scale !== 2);
});

test('a saved measured style applies only the selected parts with each shot’s own strength', () => {
  const original:EditDoc = {...edit, clips:[shot,{...shot,id:'close'}],texts:[
    {id:'line',kind:'caption',text:'Keep position',y:.62}]};
  const pattern = {fps:30,choices:{keepCuts:true,parts:['shots' as const]},
    shots:[{frames:50,effects:{look:{type:'warm' as const,amount:.3}}},{frames:60,transition:{type:'dissolve' as const}}],
    caption:{height:.05,y:.45}};
  const result = applyDesktopStyle(original,{...STARTER_STYLES[1],grade:null,pattern});
  assert.deepEqual(result.clips[0],{...shot,effects:{look:{type:'warm',amount:.3}}});
  assert.deepEqual(result.clips[1],original.clips[1]);
  assert.deepEqual(result.texts,original.texts);
  assert.equal(result.style,original.style);
  assert.deepEqual(result.preset?.pattern?.choices,pattern.choices);
});

test('an agent can remove and replace an existing visual by its starting frame, subject to match choices',() => {
  const before = {...edit,clips:[{...shot,visuals:[{kind:'screen' as const,from:30,frames:40,in:0,src:screen.src}]}]};
  const remove = {op:'removeVisual',id:shot.id,from:30};
  const insert = {op:'insert',kind:'broll',id:shot.id,src:screen.src,from:30,frames:90,in:1};
  const run = (operations:unknown[],overlays:boolean) => planEdit({before,operations,selection:null,media:[main,screen],
    reference,policy:'Review',match:{keepCuts:true,parts:overlays ? ['overlays'] : ['text']}});
  assert.equal(run([remove,insert],true)?.after.clips[0].visuals?.[0].kind,'broll');
  assert.throws(() => run([remove],false),/unchecked style part/);
  assert.throws(() => run([{...remove,from:31}],true),InvalidSuggestion);
});

for (const operation of [
  {op:'clip',id:shot.id,set:{effects:{look:{type:'mono'}}}},
  {op:'text',id:'line',set:{color:'#abcdef'}},
  {op:'copyStyle',kind:'text',from:'line',to:['other']},
  {op:'style',style:'bold'},
]) test('unchecked parts stay locked through '+operation.op, () => {
  const before:EditDoc = {...edit,style:'clean',texts:[
    {id:'line',kind:'caption',text:'One',clip:shot.id,dur:1,color:'#112233'},
    {id:'other',kind:'caption',text:'Two',clip:shot.id,start:2,dur:1}]};
  const run = () => planEdit({before,operations:[operation],selection:null,media:[main],reference,policy:'Review',
    match:{keepCuts:true,parts:['rhythm']}});
  assert.throws(run,/unchecked style part/);
});

test('a caption-only cut can inherit the theme when titles are also enabled, without restyling other kinds',() => {
  const caption = {id:'a',kind:'caption' as const,text:'Mine',clip:shot.id,dur:1};
  const example = styleReference({...edit,style:'clean',texts:[caption]});
  const original:EditDoc = {...edit,style:'bold',texts:[caption]};
  const result = matchReference(original,example,['text'],defaultMatch);
  assert.equal(result.style,'clean');
  const label = {id:'label',kind:'label' as const,text:'Do not change',clip:shot.id};
  const labelled = matchReference({...original,texts:[caption,label]},example,['text'],defaultMatch);
  assert.equal(labelled.style,'bold');
  assert.deepEqual(labelled.texts[1],label);
  assert.equal(matchReference(original,example,['text'],{keepCuts:true,parts:['text']}).style,'bold');
});
