import assert from 'node:assert/strict';
import {test} from 'node:test';
import {plainFirstCut, requestPolicy} from '../shared/editRequest.ts';
import {firstCutRequest} from '../src/newProject.ts';
import {roughCut} from '../server/roughCut.ts';
import {emptyEdit, type MediaInfo} from '../shared/types.ts';

const direct = [
  'Make a first cut', 'Can u make me a diml video', 'Can you make a day-in-my-life video?',
  'Hey Cue, please put together a rough cut from my clips!', 'Could you edit my video?',
  'Make me a DIML', 'Please can you make a quick montage?', 'Edit these clips into a video',
  'Turn these clips into a DITL video', 'Make me a day in my life',
  firstCutRequest(''), firstCutRequest('Make a short reel'),
];
const feedback = [
  'How could I edit this?', 'Can you explain the transitions?', 'What should I change?',
  'Can u give me some editing suggestions?', 'Give me tips.', 'Should we keep the last shot?',
  'Don’t edit yet. Does my voice sound clear?', 'Feedback only', 'Just tell me what you think',
  'Make a video? Do not apply anything yet.', 'I only want advice', 'What would make a strong opening?',
  'Please don’t make any changes', 'Can you give me a review?', 'I just want feedback on the ending',
];
const previews = ['Preview a shorter intro', 'Suggest a title', 'Can you show me a preview?', 'Propose a cut for review'];
const custom = [
  'Make a cinematic reel with a strong opening but skip the ending', 'Make a 15-second cinematic reel',
  'Make a video without the last recording', 'Create a 45-second video', 'Make the titles blue',
  'Trim the start but do not change the music', 'Cut only the talking parts', 'Make a DIML and hide my address',
  'Make a first cut with my clips except the last one', 'Make a first cut. Use just the first source.',
  firstCutRequest('Keep only shots in the kitchen'),
];
for (const [expected, requests] of [['Ask',feedback], ['Review',previews], ['Edit',direct], ['Edit',custom]] as const) {
  for (const message of requests) test('Interpret “' + message + '”', () => {
    assert.equal(requestPolicy(message,'Edit'),expected);
    assert.equal(plainFirstCut(message),requests === direct);
  });
}

test('a creative fallback is limited to unconstrained collaborative previews',()=>{
  for (const message of ['Make me a cinematic reel with a strong opening','Make a quiet cinematic story.']) {
    assert.ok(plainFirstCut(message,{direct:true}));
    assert.ok(!plainFirstCut(message));
  }
  for (const message of [...feedback,...custom]) assert.ok(!plainFirstCut(message,{direct:true}));
});

for (const policy of ['Ask','Review','Hybrid'] as const) test('Keep the permissions of older ' + policy + ' requests', () => {
  assert.equal(requestPolicy('Make me a video',policy),policy);
});

const source = (i:number, duration = 20): MediaInfo => ({
  src:'raw/' + i + '.mp4', duration, width:1080, height:1920, rotation:0, proxy:null, thumb:null, hdr:false,
});
test('local assembly uses eligible sources in selection order and centers on local visual cues', () => {
  const media = [source(1,180), {...source(2),protected:true}, source(3,0.5), {...source(4),missing:true}, source(5)];
  const clips = roughCut({edit:emptyEdit(), media, moments:new Map([[media[0].src,150],[media[4].src,19.8]])});
  assert.deepEqual(clips.map(c => c.src), [media[0].src,media[2].src,media[4].src]);
  assert.ok(clips[0].in < 150 && clips[0].out > 150 && clips[0].out - clips[0].in < 4);
  assert.deepEqual([clips[1].in,clips[1].out], [0,0.5]);
  assert.ok(clips[2].in < 19.8 && clips[2].out <= 20);
});
test('a large bin keeps the first and last recordings and fits the edit plan budget', () => {
  const media = Array.from({length:300}, (_,i) => source(i));
  const clips = roughCut({edit:emptyEdit(),media});
  assert.equal(clips[0].src,media[0].src);
  assert.equal(clips.at(-1)?.src,media.at(-1)?.src);
  assert.ok(clips.reduce((sum,c) => sum+c.out-c.in,0) <= 90);
  assert.equal(new Set(clips.map(c => c.src)).size,clips.length);
});
