// node scripts/referenceBenchmark.ts /path/to/annotations.json
// Supply a local JSON array of {kind,file,cuts}. Paths are relative to the
// manifest. Cuts are hard cut starts on a 30 fps grid, excluding frame zero.
import {execFileSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {analyzeFinishedVideo} from '../server/finishedReference.ts';
import {matchFrames} from './eval/metrics.ts';
import {frameList} from './eval/study.ts';

const categories = ['montage','talking-head','screen'] as const;
type Category = typeof categories[number];
type Comparison = {kind:Category;expected:number[];actual:number[]};
type Group = {
  kind:Category; videos:number; hits:number; missed:number; extra:number;
  precision:number; recall:number; maxError:number|null; meanError:number|null; passed:boolean;
};
class AnnotationError extends Error {}

export function summarizeCuts(comparisons:Comparison[]):Group[] {
  return categories.map(kind => {
    const group = comparisons.filter(row => row.kind === kind);
    let hits = 0, missed = 0, extra = 0, error = 0, worst = 0;
    for (const {expected,actual} of group) {
      const score = matchFrames(expected,actual);
      hits += score.hits;
      missed += score.missed;
      extra += score.extra;
      error += score.hits*(score.meanError ?? 0);
      worst = Math.max(worst,score.maxError ?? 0);
    }
    const precision = hits/(hits+extra || 1);
    const recall = hits/(hits+missed || 1);
    return {kind,videos:group.length,hits,missed,extra,precision,recall,
      maxError:hits ? worst : null, meanError:hits ? error/hits : null, passed:precision >= .95 && recall >= .95};
  });
}

function sources(manifest:string):{kind:Category;file:string;cuts:number[]}[] {
  let inputs:unknown;
  try {
    inputs = JSON.parse(readFileSync(manifest,'utf8'));
  } catch {
    throw new AnnotationError('Supply a readable JSON annotation file.');
  }
  if (!Array.isArray(inputs) || !inputs.length) throw new AnnotationError('Supply an array of local annotations.');
  const seen = new Set<string>();
  return inputs.map((entry,i) => {
    if (!entry || !categories.includes(entry.kind) || typeof entry.file !== 'string' || !entry.file.trim()) {
      throw new AnnotationError('Entry ' + (i+1) + ' needs a local file and a kind of montage, talking-head or screen.');
    }
    if (!frameList(entry.cuts,Number.MAX_SAFE_INTEGER,1)) {
      throw new AnnotationError('Entry ' + (i+1) + ' needs increasing positive cut frames at 30 fps.');
    }
    const file = path.resolve(path.dirname(manifest),entry.file);
    const stats = statSync(file,{throwIfNoEntry:false});
    if (!stats?.isFile()) throw new AnnotationError('Expected a local video at entry ' + (i+1) + '.');
    const key = stats.dev + ':' + stats.ino;
    if (seen.has(key)) throw new AnnotationError('The same video appears twice at entry ' + (i+1) + '.');
    seen.add(key);
    return {kind:entry.kind,file,cuts:entry.cuts};
  });
}

export async function benchmark(manifest:string):Promise<Group[]> {
  const scores:Comparison[] = [];
  for (const [i,{kind,file,cuts}] of sources(manifest).entries()) {
    let reference;
    try {
      const result = execFileSync('ffprobe',['-v','error','-protocol_whitelist','file,pipe',
        '-select_streams','v:0','-show_entries','stream=duration:format=duration','-of','json',file],
      {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});
      const probe = JSON.parse(result);
      const duration = Number(probe.streams[0].duration ?? probe.format.duration);
      reference = await analyzeFinishedVideo({file,duration,signal:AbortSignal.timeout(120000)});
    } catch {
      throw new AnnotationError('Could not measure the video at entry ' + (i+1) + '.');
    }
    const toGrid = (frame:number) => Math.round(frame*30/reference.fps);
    const last = reference.shots.at(-1)!;
    if (!frameList(cuts,toGrid(last.fromFrame+last.frames),1)) {
      throw new AnnotationError('Entry ' + (i+1) + ' has cut frames outside the video.');
    }
    const actual = reference.shots.slice(1).filter(shot => !shot.transition).map(shot => toGrid(shot.fromFrame));
    scores.push({kind,expected:cuts,actual});
  }
  return summarizeCuts(scores);
}

if (process.argv[1] === import.meta.filename) {
  try {
    if (process.argv.length !== 3) throw new AnnotationError('Usage: node scripts/referenceBenchmark.ts annotations.json');
    const rows = await benchmark(process.argv[2]);
    console.log('Hard cuts paired within one frame at 30 fps. Errors are in frames.');
    console.table(rows);
    if (rows.some(row => !row.passed)) {
      console.error('Each group needs annotated cuts and at least 95% precision and recall.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof AnnotationError ? error.message : 'Could not read the local annotations.');
    process.exitCode = 1;
  }
}
