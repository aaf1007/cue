import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeMarker, playbackPlan, scorePlayback, scoreSeeks, scoreAudio, scoreClock, hiddenIntervals} from './desktopPlayback.ts';

for (const frame of [0, 1, 32768, 65536, 75599]) {
  test(`reads all 17 bits of source frame ${frame} after lossy encoding`, () => {
    const bits = Array.from({length:17}, (_, bit) => (frame >> bit) & 1);
    assert.equal(decodeMarker(Uint8Array.from([1, 0, ...bits, 1], bit => bit ? 227 : 25)), frame);
  });
}

for (const value of [0, 120, 255]) {
  test(`a flat ${value} picture cannot stand in for frame zero`, () => {
    assert.equal(decodeMarker(new Uint8Array(20).fill(value)), null);
  });
}

test('a damaged bit cannot count as a hit', () => {
  const row = new Uint8Array(20);
  row[0] = row[19] = 255;
  row[5] = 130;
  assert.equal(decodeMarker(row), null);
});

test('long cut covers both ends of the recording and seeks to both sides of every cut', () => {
  const plan = playbackPlan({});
  assert.deepEqual(playbackPlan({}), plan);
  assert.equal(plan.seconds, 42 * 60);
  assert.equal(plan.frames.length, 1800);
  assert.equal(new Set(plan.frames).size, 1800);
  assert.equal(plan.targets.length, 100);
  assert.equal(new Set(plan.targets).size, 100);
  assert.ok(plan.targets.every(frame => Number.isInteger(plan.frames[frame])));
  const sought = plan.targets.map(frame => plan.frames[frame]);
  assert.ok(sought.includes(0) && sought.includes(75599));
  let at = 0;
  for (const clip of plan.clips) {
    assert.equal(plan.frames[at], clip.in * 30);
    at += (clip.out - clip.in) * 30;
    assert.equal(plan.frames[at-1], clip.out * 30 - 1);
    assert.ok(plan.targets.includes(at-1) && plan.targets.includes(at === 1800 ? 0 : at));
  }
});

test('seek misses include stale pixels, unreadable captures and correct frames outside their own windows', () => {
  const results = scoreSeeks([
    {at:0, target:4, expected:44}, {at:500, target:3, expected:33}, {at:1000, target:1, expected:11},
  ], [
    {at:1, source:4}, {at:10, source:null}, {at:100, source:44}, {at:115, source:44},
    {at:610, source:33}, {at:999, source:11}, {at:1001, source:33}, {at:1500, source:11},
  ], 500);
  assert.equal(results.correctWithin100ms, 1);
  assert.equal(results.misses, 1);
  assert.equal(results.p50Ms, 110);
  assert.equal(results.p95Ms, null);
  assert.equal(results.results[2].latencyMs, null);
});

test('playback counts unique cut pictures, reversals, outside pictures, blanks and a final stall', () => {
  const result = scorePlayback([0,1,2,150,151,152], [
    {at:0,source:0}, {at:17,source:0}, {at:34,source:2}, {at:50,source:null},
    {at:65,source:1}, {at:80,source:3}, {at:100,source:150},
  ], 200);
  assert.equal(result.observed, 4);
  assert.equal(result.missing, 2);
  assert.equal(result.outsideCut, 1);
  assert.deepEqual(result.outsideCutExamples,[{at:80,source:3}]);
  assert.equal(result.unreadable, 1);
  assert.equal(result.reversals, 1);
  assert.equal(result.longestHoldMs, 100);
  assert.equal(result.observedFps, 20);
});

test('pulse comparisons retain missing cues, signed offsets and duplicate detections', () => {
  const result = scoreAudio(Array.from({length:90}, (_,i)=>i), [14,15,47].map(frame => ({frame,at:frame*33})), []);
  assert.deepEqual(result.offsetFrames, [-1, 2, null]);
  assert.equal(result.extra, 1);
  assert.equal(result.overOneFrame, 1);
  assert.equal(result.missing, 1);
});

for (const options of [{smoke:true}, {fourK:true}, {smoke:true,fourK:true}]) {
  test(`short fixture uses valid disjoint shots and 17-bit markers ${JSON.stringify(options)}`, () => {
    const plan = playbackPlan(options);
    assert.equal(plan.frames.length, options.smoke ? 180 : 1800);
    assert.equal(new Set(plan.frames).size, plan.frames.length);
    assert.ok(plan.frames.every(id => id >= 0 && id < plan.seconds * 30 && id < 2 ** 17));
    assert.equal(plan.targets.length, options.smoke ? 8 : 100);
  });
}

test('distinguishes stopped capture from an unchanged picture and flags black marker rows', () => {
  const result = scorePlayback([11,12,13], [
    {at:0,source:11}, {at:70,source:11}, {at:80,source:null,black:true}, {at:90,source:13},
  ],100);
  assert.equal(result.blackRows, 1);
  assert.equal(result.longestCaptureGapMs,70);
  assert.equal(result.longestHoldMs,90);
});

test('preserves positive and negative video offsets and the lack of a picture at a cue', () => {
  const frames = Array.from({length:90}, (_,i)=>i+100);
  const result = scoreAudio(frames, [
    {frame:15, at:500}, {frame:44, at:1500}, {frame:76, at:2500},
  ], [{at:480, source:113}, {at:1499, source:147}, {at:2300, source:175}]);
  assert.deepEqual(result.pictureOffsetFrames, [-2,2,null]);
  assert.equal(result.pictureOverOneFrame,2);
});

test('late screencast deliveries use paint time for seeks, frame order and pulse comparisons', () => {
  const frames = Array.from({length:30}, (_, i) => i + 100);
  const samples = [
    {at:60, source:101}, {at:120, source:101}, {at:40, source:101}, {at:10, source:100},
    {at:499, source:115}, {at:457, source:113},
  ];
  const seeks = scoreSeeks([{at:0,target:1,expected:101}], samples, 500);
  const playback = scorePlayback(frames, samples, 500);
  const audio = scoreAudio(frames, [{frame:15, at:500}], samples);
  assert.equal(seeks.p50Ms, 40);
  assert.equal(seeks.results[0].last, 115);
  assert.equal(playback.reversals, 0);
  assert.equal(playback.longestCaptureGapMs, 337);
  assert.deepEqual(audio.pictureOffsetFrames, [0]);
  assert.deepEqual(samples.map(({at}) => at), [60,120,40,10,499,457]);
});

test('the player clock cannot count duplicate ticks or a rewind as extra frames', () => {
  const clock = scoreClock(6, [
    {at:0,frame:0}, {at:16,frame:0}, {at:33,frame:1}, {at:99,frame:3},
    {at:105,frame:1}, {at:133,frame:4}, {at:167,frame:5},
  ], 200);
  assert.equal(clock.observed,5);
  assert.equal(clock.missing,1);
  assert.equal(clock.framesPerSecond,25);
  assert.equal(clock.longestHoldMs,66);
  assert.equal(clock.reversals,1);
});

test('the player clock includes a stalled ending even with no capture samples', () => {
  const clock = scoreClock(30, [{at:0,frame:0}, {at:34,frame:1}], 1000);
  assert.equal(clock.longestHoldMs,966);
  assert.equal(scoreClock(30, [], 1000).missing,30);
});

const visibility = [
  {at:10, hidden:false}, {at:50, hidden:true}, {at:52, hidden:true},
  {at:190, hidden:false}, {at:200, hidden:true}, {at:400, hidden:false},
];

for (const [start, end, expected] of [
  [10, 50, []],
  [190, 200, []],
  [100, 120, [{fromMs:0, toMs:20}]],
  [60, 300, [{fromMs:0, toMs:130}, {fromMs:140, toMs:240}]],
  [30, 440, [{fromMs:20, toMs:160}, {fromMs:170, toMs:370}]],
] as const) {
  test(`identifies hidden windows relative to the measured interval ${start}–${end} ms`, () => {
    assert.deepEqual(hiddenIntervals(visibility, {start, end}), expected);
  });
}

test('a missing initial visibility reading cannot count as an uninterrupted playback run', () => {
  for (const samples of [[], visibility]) {
    assert.throws(() => hiddenIntervals(samples, {start:0, end:100}), /visibility/i);
  }
});
