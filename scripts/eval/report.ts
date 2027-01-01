import {renameSync} from 'node:fs';
import path from 'node:path';
import {attempts,rubric,submittedScores,type Rating,type Sheet} from './review.ts';
import {cueRevision,digest,manifestFor,type Attempt} from './run.ts';
import {StudyError} from './protocol.ts';
import {writeJson} from './study.ts';
import {compareEdits,measureExport,referenceTone} from './metrics.ts';
import {verifyCollectedExports} from './direction.ts';
import type {EvalTelemetry} from './protocol.ts';

export function averageRatings(reviews: Rating[]) {
  if (reviews.length < 3) return null;
  const dimensions = Object.fromEntries(rubric.map(([key]) =>
    [key,reviews.reduce((sum,r) => sum + r[key],0) / reviews.length]));
  const score = rubric.reduce((sum,[key,weight]) => sum + dimensions[key] * weight,0) / 100;
  return {dimensions,score};
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a,b) => a+b,0) / values.length : null;
}

function resources(group: Attempt[]) {
  const phases = group.flatMap(a => [a.initial,a.revision]).filter(p => p !== undefined);
  function total(key: keyof EvalTelemetry | 'elapsedMs') {
    const values = phases.map(p => p[key]).filter((x): x is number => typeof x === 'number');
    return {measured:values.length, total:values.length ? values.reduce((a,b) => a+b,0) : null};
  }
  return {phases:phases.length, elapsedMs:total('elapsedMs'), exportMs:total('exportMs'),
    meanFirstPreviewMs:mean(group.flatMap(a => a.initial?.firstPreviewMs ?? [])),
    tokens:total('tokens'),costUsd:total('costUsd'),corrections:total('corrections')};
}

function blindScores(complete:Attempt[],runs:Attempt[],reviews:Sheet[]) {
  const ratings:Rating[]=[];
  const ballots:number[]=[];
  for (const attempt of complete) {
    const peers=runs.filter(other=>other.brief===attempt.brief && other.run===attempt.run && other.status==='complete');
    for (const sheet of reviews) {
      const own=sheet.ratings[attempt.id];
      ratings.push(own);
      // Count the top preference per reviewer and repeat, splitting ties.
      // Never declare a winner against missing or failed alternatives.
      if (peers.length!==4) continue;
      const scores=peers.map(peer=>sheet.ratings[peer.id].preference!);
      const high=Math.max(...scores);
      ballots.push(own.preference===high ? 1/scores.filter(s=>s===high).length : 0);
    }
  }
  return {referenceMatch:mean(ratings.map(r=>r.fidelity)),originality:mean(ratings.map(r=>r.originality)),
    brand:mean(ratings.map(r=>r.brand!)),preference:mean(ratings.map(r=>r.preference!)),
    firstChoiceShare:mean(ballots),ballots:ballots.length};
}

export function reportFor(dir: string) {
  const manifest = manifestFor(dir);
  const {study,trials} = manifest;
  const reviews = submittedScores(dir);
  const runs = attempts(dir,manifest).map(attempt => {
    const blockers = [...(attempt.initial?.blockers ?? []),...(attempt.revision?.blockers ?? [])];
    const expected = study.briefs.find(b => b.id === attempt.brief)!.expected;
    if (attempt.changes?.visibleOutside?.length) blockers.push('Visible changes outside the editable range.');
    if (expected?.preserveAudio && attempt.changes?.audioUnchanged === false) blockers.push('Audio changed.');
    const rating = reviews.length === study.reviewers && attempt.status === 'complete'
      ? averageRatings(reviews.map(r => r.ratings[attempt.id])) : null;
    return {...attempt,rating,blockers};
  });
  const summary = study.briefs.flatMap(({id,heldOut}) => {
    const arms = new Set(trials.filter(t => t.brief === id).map(t => t.arm));
    return [...arms].map(arm => {
      const group = runs.filter(a => a.brief === id && a.arm === arm);
      const complete = group.filter(a => a.status === 'complete');
      const failures = group.filter(a => a.status === 'failed').length;
      const finished = failures + complete.length;
      const records = group.flatMap(a => a.direction ?? []);
      const costs = records.flatMap(r=>r.costUsd ?? []);
      const direction = records.length ? {
        creatorSeconds:mean(records.map(r=>r.creatorSeconds)), calls:mean(records.map(r=>r.calls)),
        interruptions:mean(records.map(r=>r.interruptions)), corrections:mean(records.map(r=>r.corrections)),
        control:mean(records.flatMap(r=>r.control ?? [])),
        costUsd:costs.length===records.length ? costs.reduce((total,cost)=>total+cost,0) : null,
      } : undefined;
      return {brief:id,heldOut,arm,completed:complete.length,failed:failures,pending:study.repeats - finished,
        completion:finished ? complete.length / finished : null,
        score:mean(complete.flatMap(a => a.rating?.score ?? [])), blockers:group.filter(a => a.blockers.length).length,
        direction,resources:resources(group),blind:manifest.mode==='direction' && reviews.length===study.reviewers
          ? blindScores(complete,runs,reviews) : undefined};
    });
  });
  const versions = {...manifest.versions, cue:cueRevision(dir)};
  return {mode:manifest.mode,versions,model:study.model,effort:study.effort,
    reviewers:reviews.length,requiredReviewers:study.reviewers,summary,runs};
}

export function report(dir: string): void {
  const output = reportFor(dir);
  console.log(output.mode === 'demo' ? 'Synthetic practice data' : output.mode === 'direction' ? 'Recorded direction study' : 'Live study',
    '·',output.reviewers,'of',output.requiredReviewers,'reviewers');
  console.table(output.summary.map(({resources,direction,blind,...row}) => direction ? {...row,...direction,...blind} :
    {...row,elapsedSeconds:Math.round((resources.elapsedMs.total ?? 0)/1000),tokens:resources.tokens.total,USD:resources.costUsd.total}));
  const file = path.join(dir,'report.json');
  writeJson(file + '.tmp',output);
  renameSync(file + '.tmp',file);
  console.log('Private report',file);
}

// Re-run local measurements on the saved exports without invoking any provider.
export async function remeasure(dir: string): Promise<void> {
  const manifest = manifestFor(dir);
  const inputs = manifest.mode==='direction' ? path.dirname(dir) : dir;
  const runs = attempts(dir,manifest);
  if (manifest.mode==='direction') await verifyCollectedExports(dir,runs);
  for (const run of runs) {
    if (run.status !== 'complete') continue;
    const brief = manifest.study.briefs.find(b => b.id === run.brief)!;
    const folder = path.join(dir,'runs',run.id);
    if (brief.reference && await digest(path.resolve(inputs,brief.reference)) !== manifest.inputs[brief.reference]) {
      throw new StudyError('The study reference changed. Restore it before recomputing measurements.');
    }
    const tone = brief.reference ? await referenceTone(path.resolve(inputs,brief.reference),brief.duration) : undefined;
    const before = await measureExport(path.join(folder,'initial.mp4'),brief,tone);
    const after = await measureExport(path.join(folder,'revision.mp4'),brief,tone);
    run.initial!.metrics = before.metrics;
    run.revision!.metrics = after.metrics;
    run.changes = compareEdits(before,after,brief.expected);
    const file = path.join(folder,'result.json');
    writeJson(file + '.tmp',run);
    renameSync(file + '.tmp',file);
  }
}
