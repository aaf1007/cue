import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brandPlaceholder, defaultMotion, isLaunchFilm, isMotionRequest} from '../shared/motionBrief.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {pitchReply, referenceColors, referenceQuestionShot, acceptsSuggestion, suggestedRevision, choiceReply, motionPitch, motionQuestion, refineMotionBrief} from '../src/desktop/motionConversation.ts';
import type {MotionChoice} from '../src/desktop/motionChoices.ts';

const brief = defaultMotion('Make a launch film for Cue.');
const board = toStoryboard({fps:30,shots:[0,5,10,15,30].map((fromFrame,i)=>({
  fromFrame,frames:[5,5,5,15,30][i],brightness:40,motion:2,warmth:20,chroma:10,palette:['#ffffff'],
}))});

test('a question follows the paused reference unless it names another shot or compares several',()=>{
  for (const [text,expected] of [
    ['What makes this shot work?',3],['Why does this work?',3],['What is happening here?',3],
    ['How does the last shot land?',5],['Why the opening shot?',1],['Why is shot four so short?',4],
    ['Compare shot 1 and shot 2 here',undefined],['What about the timing overall?',undefined],
  ] as const) assert.equal(referenceQuestionShot(text,board,3),expected,text);
});

test('the first pitch comes from the measured rhythm and skips questions already answered', () => {
  const pitch = motionPitch(brief,board);
  assert.match(pitch.idea,/5 shots in 2s.*4 start in the first second.*center/);
  assert.equal(pitch.part,'palette');
  const matched = refineMotionBrief(brief,'Match its colors');
  assert.ok(matched.parts.includes('palette'));
  assert.equal(motionPitch(matched,board).part,'timing');
  const loose = refineMotionBrief(matched,'Use new timing');
  assert.ok(!loose.parts.includes('timing'));
  assert.doesNotMatch(motionPitch(loose,board).question!,/cuts/);
  assert.match(motionPitch(brief,{...board,shots:[board.shots[0]]}).idea,/one continuous/);
  assert.doesNotMatch(motionPitch(brief).idea,/found|shot[s]? in/);
});

test('a missing brand takes priority and a follow-up only changes the specified details', () => {
  const unnamed = {...defaultMotion('Make a launch film'),logo:'pictures/mark.png',pictures:['pictures/ui.png']};
  assert.match(motionPitch(unnamed,board).question!,/name/);
  assert.equal(refineMotionBrief(unnamed,'Use my colors').brand,brandPlaceholder);
  const named = refineMotionBrief(unnamed,'Call it Northwind');
  assert.equal(named.brand,'Northwind');
  const next = refineMotionBrief(named,'End with “Fly free” and show 128 stills. Make it 8 seconds.');
  assert.equal(next.copy,'Fly free');
  assert.equal(next.logo,unnamed.logo);
  assert.deepEqual(next.pictures,unnamed.pictures);
  assert.equal(next.seconds,8);
  assert.deepEqual(next.stills,[]);
  assert.match(next.message,/Make a launch film\nCall it Northwind\nEnd with/);
});

for (const [message, ask] of [
  ['Why that opening?',true],['Should we change the ending?',true],['What colors did you see?',true],
  ['Can we discuss a different pace?',true],['No edits yet, explain your idea.',true],
  ['Could you make shot seven blue?',false],['Change the last shot',false],['Just the logo',false],
] as const) test('motion intent · '+message,()=>assert.equal(motionQuestion(message),ask));

const sound:MotionChoice = {kind:'sound',levels:new Map(),A:'Full level',B:'Softer',question:'Level?',pitch:'Quiet',recommend:'B'};
for (const [message, action] of [
  ['Softer', 'B'],['make them quieter','B'],['Go with the first one','A'],['Your call.','decide'],
  ['Handle the rest','rest'],['Softer, and change shot three',undefined],['Why softer?',undefined],['Do not go with B',undefined],
  ['Yeah!','decide'],['Do that','decide'],['Sounds good.','decide'],['Okay, but also change shot four',undefined],
] as const) test('only unambiguous answers change a draft locally · '+message,()=>{
  assert.equal(choiceReply(sound,message),action);
});

test('accept a recommendation without inheriting shot numbers from its reasoning',()=>{
  for (const reply of ['Do that.','Use this direction','Yeah, go ahead','Try it','Apply your suggestion!']) assert.ok(acceptsSuggestion(reply));
  for (const reply of ['No, do that instead','Do that for shot 4','Apply it?','Use blue','Why?']) assert.ok(!acceptsSuggestion(reply));
  assert.equal(suggestedRevision('Shot 1 already sets the pace, so keep it. Change the background to blue here.'),'Use the suggested background.');
  for (const answer of ['Keep the background. Change the mark.','Make the logo blue.', 'Move the logo and change the background.']) {
    assert.equal(suggestedRevision(answer),'Use the suggestion.');
  }
});

for (const [text,name] of [
  ['Recreate the Dusk demo for Cue','Cue'],
  ['Please adapt that demo for Northwind Labs and keep the timing.','Northwind Labs'],
  ['Remake this demo for “float” in a new palette.','float'],
] as const) test('recognize the destination brand · '+text,()=>{
  const brief = defaultMotion(text);
  assert.ok(isLaunchFilm(brief));
  assert.ok(isMotionRequest(text));
  assert.equal(brief.brand,name);
  assert.match(motionPitch(brief,board).idea,/center/);
});

for (const text of ['Not sure','not sure yet.', 'I don’t know', "I haven't decided", 'Maybe', 'No idea', 'Unsure', 'idk', 'You decide']) {
  test('defer the end title · '+text,()=>{
    const unnamed = defaultMotion('Make a launch film.');
    assert.equal(refineMotionBrief(unnamed,text).brand,brandPlaceholder);
    const answer = pitchReply(unnamed,motionPitch(unnamed,board),text);
    assert.ok(answer);
    const later = refineMotionBrief(unnamed,answer);
    assert.equal(later.brand,brandPlaceholder);
    assert.equal(motionPitch(later,board).part,'palette');
    assert.equal(refineMotionBrief(later,'Call it Not Sure').brand,'Not Sure');
  });
}

test('short replies refine the active question and never match a compound request',()=>{
  const palette = motionPitch(brief,board);
  for (const text of ['same colors','Yes','Yeah','match it','the reference','Use its colours.']) {
    assert.equal(pitchReply(brief,palette,text),'Match its colors');
  }
  assert.equal(pitchReply(brief,palette,'My colors'),'Use my colors');
  const next = refineMotionBrief(brief,'Match its colors');
  const timing = motionPitch(next,board);
  assert.equal(pitchReply(next,timing,'Yeah'),'Keep the rhythm');
  assert.equal(pitchReply(next,timing,'no'),'Use new timing');
  for (const text of ['Yeah but keep my blue','New timing and use a black title','Why use the same colors?', 'Recolor shot 3']) {
    assert.equal(pitchReply(brief,palette,text),undefined);
    assert.equal(pitchReply(next,timing,text),undefined);
  }
  const named = refineMotionBrief(next,'Keep the rhythm');
  assert.equal(pitchReply(named,motionPitch(named,board),'just the name'),'Name only');
  assert.equal(motionPitch(refineMotionBrief(named,'Name only'),board).question,undefined);
});

test('swatches show distinct measured colors in shot order',()=>{
  const shots = ['#123456','#133658','not a color','#ffff00','#123456','#ff5500'].map(color=>({...board.shots[0],palette:[color]}));
  assert.deepEqual(referenceColors({...board,shots}),['#123456','#ffff00','#ff5500']);
});

test('the closing question distinguishes an answer, display copy and a separate instruction',()=>{
  const close = motionPitch(brief);
  assert.equal(pitchReply(brief,close,'yeah'),'Name only');
  const next = refineMotionBrief(brief,pitchReply(brief,close,'no')!);
  const writing = motionPitch(next);
  assert.ok(writing.writingLine);
  assert.equal(pitchReply(next,writing,'Name only'),'Name only');
  for (const text of ['Why?', 'Change shot seven','Yes', 'Make the ending red']) {
    assert.equal(pitchReply(next,writing,text),undefined);
  }
  const finished = refineMotionBrief(next,pitchReply(next,writing,'Cut by feel.')!);
  assert.equal(finished.copy,'Cut by feel.');
  assert.equal(finished.brand,'Cue');
  assert.equal(motionPitch(finished).question,undefined);
});

test('deferring the brand keeps later answers out of the title and allows an explicit name',()=>{
  const deferred = refineMotionBrief(defaultMotion('Make a launch film.'),'Decide on a name later');
  for (const reply of ['Use new timing','Match its colors','Add a line','Name only']) {
    assert.equal(refineMotionBrief(deferred,reply).brand,brandPlaceholder);
  }
  assert.equal(refineMotionBrief(deferred,'Call it Lightwave').brand,'Lightwave');
});
