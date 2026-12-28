// node scripts/benchmark-agent.ts [--video] — local planning, review and optional synthetic MP4s.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {InvalidSuggestion, planEdit} from '../server/assistantPlan.ts';
import {analyzeFinishedVideo} from '../server/finishedReference.ts';
import {reviewMoments} from '../shared/comparison.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {matchFrames} from './eval/metrics.ts';

const style = {font:'Caveat', scale:1.1, color:'#ffaa00', highlight:'#22ffaa',
  enter:'rise', exit:'fade', y:.65, w:.8, align:'center'} as const;

function medianMs(run: () => unknown): number {
  for (let i = 0; i < 3; i++) run();
  const times = Array.from({length:15}, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return Number(times.sort((a,b) => a - b)[7].toFixed(2));
}

function measure(targets: number) {
  const clips = Array.from({length:targets + 1}, (_,i) =>
    ({id:'shot' + i, src:'raw/test.mp4', in:2*i, out:2*i+2}));
  const texts = clips.map((clip,i): TextItem => ({
    id:'line' + i, kind:'caption', clip:clip.id, text:'Line ' + i, ...(!i && style),
  }));
  const before: EditDoc = {...emptyEdit(), clips, texts};
  const expected = {...before, texts:texts.map(t => ({...t, ...style}))};
  const individual = texts.slice(1).map(t => ({op:'text', id:t.id, set:style}));
  const copy = [{op:'copyStyle', kind:'text', from:texts[0].id, to:'all'}];
  const propose = (operations: unknown[]) => planEdit({before, operations, policy:'Review', selection:null, media:[]})!;
  const bytes = (operations: unknown[]) => Buffer.byteLength(JSON.stringify(operations));
  const result = propose(copy);
  assert.equal(result.automatic, false);
  assert.deepEqual(result.after, expected);
  const saved = JSON.parse(JSON.stringify(result.after));
  assert.equal(reviewMoments(before, saved).length, targets);
  if (targets <= 250) assert.deepEqual(propose(individual).after, expected);
  else assert.throws(() => propose(individual), InvalidSuggestion);
  return {targets, individualBytes:bytes(individual), copyBytes:bytes(copy),
    individualMs:targets > 250 ? 'over operation limit' : medianMs(() => propose(individual)),
    copyMs:medianMs(() => propose(copy)), reviewMs:medianMs(() => reviewMoments(before, saved))};
}

console.log('Median of 15 runs after 3 warmups. Bytes measure the operations array only.');
console.table([20, 200, 300, 1000].map(measure));

type Segment = [seconds:number, change:string];
const varied: Segment[] = [
  [1,'null'], [.5,'hflip'], [1.5,'vflip'], [.75,'negate'], [1,'hue=s=0'], [.75,'hue=s=0,hflip'],
  [1,'eq=saturation=1.2'], [.5,'crop=216:384:28:24,scale=288:512'], [.5,'crop=216:384:50:64,scale=288:512'],
  [1.5,'negate,eq=gamma=1.5'], [1,'hflip,hue=s=.25'], [1,'null'],
];
const similar: Segment[] = [
  [1,'null'], [1,'crop=264:470:12:16,scale=288:512'], [.75,'crop=264:470:0:0,scale=288:512'],
  [1.5,'crop=264:470:24:40,scale=288:512'], [1,'null'], [.5,'eq=brightness=-0.12'], [.5,'eq=brightness=-0.02'],
  [1.5,'eq=brightness=0.12'], [1,'null'], [1,'hflip'], [1,'null'],
];

async function measureCuts(file: string, segments: Segment[], fps: number) {
  const expected: number[] = [];
  let duration = 0;
  const parts = segments.map(([seconds, change], i) => {
    if (i) expected.push(duration);
    const count = Math.round(seconds * fps);
    duration += count / fps;
    const start = i * 5;
    return 'testsrc2=s=288x512:r=' + fps + ',trim=start_frame=' + start + ':end_frame=' + (start + count) +
      ',setpts=PTS-STARTPTS,' + change + ',setsar=1[v' + i + ']';
  });
  const filter = parts.join(';') + ';' + segments.map((_, i) => '[v' + i + ']').join('') +
    'concat=n=' + segments.length + ':v=1:a=0,drawbox=x=92:y=352:w=104:h=18:c=white:t=fill';
  execFileSync('ffmpeg', ['-y','-nostdin','-v','error','-f','lavfi','-i',filter,'-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p',file]);
  const start = performance.now();
  const result = await analyzeFinishedVideo({file, duration, signal:new AbortController().signal});
  const elapsed = Math.round(performance.now() - start);
  const found = result.shots.slice(1).map(shot => shot.fromFrame);
  const score = matchFrames(expected.map(time => Math.round(time*result.fps)),found);
  if (!score.missed && !score.extra) {
    // Retain the sub-frame tolerance on segment lengths that round off-grid.
    assert.ok(expected.every((time,i) => Math.abs(time*result.fps - found[i]) <= 1 + 1e-6));
  }
  return {scene:segments === similar ? 'Subtle' : 'Varied', fps, cuts:expected.length, detected:score.hits,
    extra:score.extra, precision:score.precision, recall:score.recall, analysisMs:elapsed};
}

async function checkTransitions(file: string) {
  let count = 0;
  let worstStart = 0;
  let worstLength = 0;
  for (const [fps, seconds] of [[24,.5],[30,.3],[60,.6],[25,.4],[15,.6],[30,.8]]) {
    for (const [filterName, type] of [['fade','dissolve'], ['fadeblack','dip-black'], ['fadewhite','dip-white']]) {
      const filter = 'testsrc2=size=384x216:rate=' + fps + ':duration=2[a];smptehdbars=size=384x216:rate=' +
        fps + ':duration=2[b];[a][b]xfade=transition=' + filterName + ':duration=' + seconds + ':offset=' +
        (2 - seconds) + ',format=yuv420p';
      execFileSync('ffmpeg', ['-y','-nostdin','-v','error','-f','lavfi','-i',filter,'-c:v','libx264','-pix_fmt','yuv420p',file]);
      const reference = await analyzeFinishedVideo({file, duration:4 - seconds, signal:new AbortController().signal});
      assert.equal(reference.shots.length, 2);
      const {fromFrame, transition} = reference.shots[1];
      assert.equal(transition?.type, type, type + ' at ' + fps + ' fps');
      assert.ok(transition?.dur);
      worstStart = Math.max(worstStart, Math.abs(fromFrame / reference.fps - (2 - seconds)));
      worstLength = Math.max(worstLength, Math.abs(transition.dur - seconds));
      count++;
    }
  }
  console.log(count + ' transitions. Maximum errors in milliseconds for start and length:',
    Math.round(worstStart * 1000), Math.round(worstLength * 1000));
  assert.ok(worstStart <= 2 / 30 + 1e-6 && worstLength <= 1 / 30 + 1e-6);
}

if (process.argv.includes('--video')) {
  const root = await mkdtemp(path.join(tmpdir(), 'cue-detection-'));
  try {
    const rows = [];
    for (const segments of [varied, similar]) {
      for (const fps of [24, 30, 60]) rows.push(await measureCuts(path.join(root, 'montage.mp4'), segments, fps));
    }
    console.log('Controlled jump cuts within one analysis frame. Timing excludes encoding and caption layout detection.');
    console.table(rows);
    for (const row of rows) {
      assert.equal(row.detected, row.cuts, row.scene + ' at ' + row.fps + ' fps');
      assert.equal(row.extra, 0);
    }
    await checkTransitions(path.join(root, 'blend.mp4'));
  } finally {
    await rm(root, {recursive:true, force:true});
  }
}
