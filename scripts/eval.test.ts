import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {makeClip,practiceStudy} from './eval/demo.ts';
import {AdapterFailure,authoringPrompt,evaluationDigest,observeEvent,renderAuthored} from './eval/live.ts';
import {compareEdits,matchFrames,measureExport} from './eval/metrics.ts';
import {StudyError,type EvalRequest,type EvalTelemetry,type Study} from './eval/protocol.ts';
import {averageRatings,reportFor} from './eval/report.ts';
import {importScores,makeReview,submittedScores,type Rating} from './eval/review.ts';
import {cueRevision,pinCueRevision,runStudy} from './eval/run.ts';
import {opening,readJson,schedule,shuffled,validateStudy,writeJson} from './eval/study.ts';

for (const {expected, actual, hits, mean} of [
  {expected: [4, 7, 10], actual: [3, 4, 8, 11], hits: 3, mean: 2/3},
  {expected: [4, 6], actual: [5], hits: 1, mean: 1},
  {expected: [4, 6], actual: [2, 4, 4, 8], hits: 1, mean: 0},
  {expected: [4, 5], actual: [3, 4], hits: 2, mean: 1},
  {expected: [4, 7], actual: [], hits: 0, mean: null},
  {expected: [], actual: [3], hits: 0, mean: null},
]) test('pair cuts once, ' + expected + ' against ' + actual, () => {
  const result = matchFrames(expected, actual);
  assert.equal(result.hits, hits);
  assert.equal(result.missed, expected.length - hits);
  assert.equal(result.extra, actual.length - hits);
  assert.equal(result.meanError, mean);
});

test('opening pacing accepts eight cuts within one frame and penalizes extras', () => {
  const truth = [4,7,10,13,16,19,23,27];
  assert.deepEqual(matchFrames(truth, [3,7,10,13,16,19,23,28,29]), {
    hits:8, missed:0, extra:1, precision:8/9, recall:1, maxError:1, meanError:0.25,
  });
});

function temporaryStudy(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(),'cue-study-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('seeded schedules keep the launch tool within its scope and rotate review orders', () => {
  const study = practiceStudy();
  study.briefs.push({...study.briefs[0],scope:'general',heldOut:true,id:'metaphor'});
  const plan = schedule(study);
  assert.equal(plan.length,15);
  assert.deepEqual(plan,schedule(study));
  assert.notDeepEqual(plan,schedule({...study,seed:2}));
  assert.equal(plan.filter(t => t.brief === 'metaphor' && t.arm === 'launch').length,0);
  assert.equal(plan.filter(t => t.arm === 'launch').length,3);
  assert.notDeepEqual(shuffled(plan,study.seed,'review-0'),shuffled(plan,study.seed,'review-1'));
});

for (const [name,change] of [
  ['too few reviewers',(s:Study) => {s.reviewers = 2;}],
  ['too few repeats',(s:Study) => {s.repeats = 2;}],
  ['a duplicate brief',(s:Study) => {s.briefs.push(s.briefs[0]);}],
  ['overlapping file names',(s:Study) => {s.briefs[0].assets = ['a/logo.png','b/LOGO.png'];}],
  ['excess reference images',(s:Study) => {s.briefs[0].reference = 'source.mp4'; s.briefs[0].stills = Array(7).fill('frame.png');}],
  ['stills without a reference',(s:Study) => {s.briefs[0].stills = ['frame.png'];}],
  ['a zero-frame correction',(s:Study) => {s.briefs[0].expected!.editableFrames = [2,2];}],
  ['a start mistaken for a cut',(s:Study) => {s.briefs[0].expected!.cuts = [0,4];}],
] as const) test('preflight refuses ' + name, () => {
  const study = practiceStudy();
  change(study);
  assert.throws(() => validateStudy(study),StudyError);
});

test('observed preview, export and token usage come from successful commands', () => {
  const stats: EvalTelemetry = {};
  const starts = new Map<string,number>();
  for (const [ms,command,exit_code] of [[0,'remotion still',1],[120,'node film.mjs sheet film',0],
    [300,'node film.mjs render film',0]] as const) {
    const item = {id:'a',command,exit_code};
    observeEvent({type:'item.started',item},ms,stats,starts);
    observeEvent({type:'item.completed',item},ms+40,stats,starts);
  }
  observeEvent({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:70,output_tokens:5}},500,stats,starts);
  assert.deepEqual(stats,{firstPreviewMs:160,exportMs:40,corrections:0,inputTokens:100,cachedTokens:70,outputTokens:5,tokens:105});
});

test('only one worker can claim a run, including when it fails, and changed inputs cannot resume', async t => {
  const dir = temporaryStudy(t);
  const study = practiceStudy();
  const file = path.join(dir,'brand.txt');
  writeFileSync(file,'approved');
  study.briefs[0].assets = [file];
  let calls = 0;
  const options = {signal:new AbortController().signal,selection:{arm:'cue',run:1},fixture:async () => {
    calls++;
    throw new AdapterFailure('Stopped.',{tokens:19});
  }};
  await Promise.all([runStudy(dir,study,options),runStudy(dir,study,options)]);
  assert.equal(calls,1);
  assert.deepEqual(await runStudy(dir,study,options),[]);
  const report = reportFor(dir);
  const row = report.summary.find(r => r.arm === 'cue')!;
  assert.equal(row.failed,1);
  assert.equal(row.pending,2);
  assert.equal(row.resources.tokens.total,19);
  assert.equal(row.resources.costUsd.total,null);
  assert.equal(row.score,null);
  await assert.rejects(makeReview(dir),/full schedule/);
  writeFileSync(file,'changed');
  await assert.rejects(runStudy(dir,study,options),/changed/);
  assert.equal(calls,1);
});

test('a shifted mark and missing sound register even when the opening cuts match', async t => {
  const dir = temporaryStudy(t);
  const before = path.join(dir,'before.mp4'), after = path.join(dir,'after.mp4');
  makeClip(before,{});
  makeClip(after,{revision:true,moveMark:true,mute:true});
  const brief = practiceStudy().briefs[0];
  const a = await measureExport(before,brief);
  const b = await measureExport(after,brief);
  assert.equal(a.metrics.cutTiming?.hits,opening.length);
  assert.equal(b.metrics.cutTiming?.hits,opening.length);
  assert.equal(a.metrics.tickTiming?.hits,opening.length);
  assert.equal(b.metrics.tickTiming?.missed,opening.length);
  assert.ok(a.metrics.logo!.maxCenterError! < .02);
  assert.ok(b.metrics.logo!.maxCenterError! > .08);
  const changes = compareEdits(a,b,brief.expected);
  assert.equal(changes.audioUnchanged,false);
  assert.equal(changes.outside?.length,206);
  assert.ok(changes.visibleOutside!.length > 0);
});

const example: Rating = {quality:5,adherence:4,originality:3,motion:2,fidelity:1,editability:2};
test('average ratings per dimension before applying the six published weights', () => {
  assert.equal(averageRatings([example,example]),null);
  const rating = averageRatings([example,{...example,quality:2},example])!;
  assert.equal(rating.dimensions.quality,4);
  assert.equal(rating.score,3);
});

test('a short blind study retains failures, freezes the first edit and counts each reviewer once', async t => {
  const dir = temporaryStudy(t);
  const study = practiceStudy();
  study.usdPerMillion = {input:2,cached:1,output:4};
  const brief = study.briefs[0];
  brief.prompt = 'Try </script><script>alert(1)</script>';
  for (const revision of [true,false]) makeClip(path.join(dir,revision ? 'rev.mp4' : 'original.mp4'),{revision});
  let first: string | undefined;
  let index = 0;
  const runs = await runStudy(dir,study,{signal:new AbortController().signal,fixture:async (_,req) => {
    assert.ok(!('expected' in req));
    assert.ok(!('revision' in req));
    if (req.phase === 'initial') {
      if (index++) throw new StudyError('Fixture failure.');
      first = req.workDir;
      assert.equal(req.prompt,brief.prompt);
    } else {
      assert.equal(req.workDir,first);
      assert.equal(req.prompt,brief.revision);
      writeFileSync(path.join(req.workDir,'initial.mp4'),'deliberate overwrite');
    }
    copyFileSync(path.join(dir,req.phase === 'initial' ? 'original.mp4' : 'rev.mp4'),req.output);
    return {inputTokens:100,cachedTokens:30,outputTokens:5,tokens:105};
  }});
  const completed = runs.filter(r => r.status === 'complete');
  assert.equal(runs.length,9);
  assert.equal(completed.length,1);
  assert.equal(completed[0].initial?.costUsd,190/1_000_000);
  assert.deepEqual(completed[0].changes,{changed:[19,20,21,22],outside:[],visibleOutside:[],audioUnchanged:true,cutsUnchanged:true});
  const pages = await makeReview(dir);
  assert.equal(pages.length,3);
  await assert.rejects(makeReview(dir),/already exist/);
  const page = readFileSync(pages[0],'utf8');
  assert.doesNotMatch(page,/remotion|launch|cue|Fixture failure|editableFrames|<script>alert/i);
  const file = path.join(dir,'review','media',completed[0].id + '-initial.mp4');
  assert.equal(readFileSync(file).includes('Private fixture'),false);
  assert.equal(readFileSync(file).includes('Private encoder'),false);
  assert.equal(readFileSync(file).includes('x264 - core'),false);
  assert.equal(readFileSync(file).includes('Lavc'),false);
  const source = await measureExport(path.join(dir,'original.mp4'),brief);
  const blind = await measureExport(file,brief);
  assert.deepEqual(blind.decoded.video,source.decoded.video);
  assert.equal(blind.decoded.audio,source.decoded.audio);
  const {tickets,ids} = readJson<{tickets:string[];ids:string[]}>(path.join(dir,'review','panel.json'));
  const files = tickets.map((ticket,i) => {
    const name = path.join(dir,i + '.json');
    writeJson(name,{ticket,ratings:{[ids[0]]:example}});
    return name;
  });
  const invalid = path.join(dir,'bad.json');
  writeJson(invalid,{ticket:tickets[2],ratings:{[ids[0]]:{...example,quality:5.1}}});
  assert.throws(() => importScores(dir,[files[0],invalid]),StudyError);
  assert.equal(submittedScores(dir).length,0);
  importScores(dir,files.slice(0,2));
  assert.throws(() => importScores(dir,files),/already scored/);
  assert.equal(reportFor(dir).runs.find(r => r.id === ids[0])!.rating,null);
  importScores(dir,files.slice(2));
  const report = reportFor(dir);
  assert.equal(report.runs.find(r => r.id === ids[0])!.rating?.score,3.25);
  assert.equal(report.summary.reduce((n,row) => n + row.failed,0),8);
});

const request: EvalRequest = {
  phase:'initial',prompt:'Make a logo film.',model:'unused',effort:'medium',timeoutMs:9000,
  width:1920,height:1080,fps:30,duration:7,workDir:'/work',assetsDir:'/work/assets',output:'/work/initial.mp4',
};

for (const arm of ['launch','remotion'] as const) test(arm + ' keeps the same deadline across authoring and final render', async () => {
  const prompt = authoringPrompt(arm,request,true);
  assert.match(prompt,/Author the editable source only/);
  assert.ok(prompt.includes(request.prompt));
  assert.ok(prompt.includes(arm === 'launch' ? 'film.json' : 'index.tsx Film'));
  const stats = await renderAuthored(arm,request,{stats:{authoringMs:6500,tokens:500},signal:new AbortController().signal,
    render:async (candidate,req,signal) => {
      assert.equal(candidate,arm);
      assert.equal(req.timeoutMs,2500);
      assert.equal(req.output,request.output);
      assert.equal(signal.aborted,false);
    }});
  assert.equal(stats.previewSource,'export');
  assert.equal(stats.firstPreviewMs,6500 + stats.exportMs!);
});

test('cancelled or failed exports retain the cost of authoring and never initiate a second render', async () => {
  const controller = new AbortController();
  let calls = 0;
  const render = async (): Promise<void> => { calls++; controller.abort(); };
  const stats: EvalTelemetry = {authoringMs:7000,tokens:127};
  await assert.rejects(renderAuthored('launch',request,{signal:controller.signal,stats,render}),error =>
    error instanceof AdapterFailure && error.telemetry.tokens === 127 && error.telemetry.exportMs !== undefined);
  await assert.rejects(renderAuthored('launch',request,{signal:controller.signal,stats,render}),AdapterFailure);
  assert.equal(calls,1);
  await assert.rejects(renderAuthored('launch',request,{signal:new AbortController().signal,stats:{authoringMs:9000},render}),/budget/);
  assert.equal(calls,1);
});

test('the evaluation digest is stable and the first Cue attempt pins the app independently', t => {
  const dir = temporaryStudy(t);
  assert.match(evaluationDigest(),/^[0-9a-f]{64}$/);
  assert.equal(evaluationDigest(),evaluationDigest());
  assert.equal(cueRevision(dir),undefined);
  pinCueRevision(dir);
  const revision = cueRevision(dir);
  assert.match(revision!,/^[0-9a-f]{40,64}$/);
  pinCueRevision(dir);
  assert.equal(cueRevision(dir),revision);
  writeFileSync(path.join(dir,'cue-version.json'),JSON.stringify({revision:'another revision'}));
  assert.throws(() => pinCueRevision(dir),/Cue changed/);
  assert.equal(cueRevision(dir),'another revision');
});
