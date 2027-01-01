import {createHash, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync, cpSync, createReadStream, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AdapterFailure, installTools, invoke, liveVersions} from './live.ts';
import {compareEdits, measureExport, referenceTone, type Measurement} from './metrics.ts';
import {StudyError, type Arm, type Brief, type EvalRequest, type EvalTelemetry, type Study} from './protocol.ts';
import {inputFile, pathsFor, readJson, repo, schedule, validateStudy, writeJson, type Assignment} from './study.ts';
import type {Condition,Participation} from './direction.ts';

type Trial = Omit<Assignment,'arm'> & {id:string; arm:Arm|Condition};
type Phase = EvalRequest['phase'];
type Observation = EvalTelemetry & {elapsedMs?:number; metrics?:Measurement['metrics']; sha256?:string};
export type Attempt = Trial & {
  pid: number;
  status:'running' | 'failed' | 'complete';
  initial?: Observation;
  revision?: Observation;
  changes?: ReturnType<typeof compareEdits>;
  failure?: string;
  direction?: Participation;
};
export type Manifest = {
  study: Study;
  mode:'live'|'demo'|'direction';
  versions: Record<string,unknown>;
  trials: Trial[];
  inputs: Record<string,string>;
};
export type Selection = {arm?:string; brief?:string; run?:number};
type Options = {
  signal: AbortSignal;
  selection?: Selection;
  fixture?: (arm: Arm, request: EvalRequest, signal: AbortSignal) => Promise<EvalTelemetry>;
};

export async function digest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function manifestFor(dir: string): Manifest {
  return readJson(path.join(dir,'manifest.json'));
}

export function attemptFor(dir: string, trial: Trial): Attempt | undefined {
  const file = path.join(dir,'runs',trial.id,'result.json');
  if (!existsSync(file)) return;
  const saved = readJson<Attempt>(file);
  if (saved.id!==trial.id || saved.brief!==trial.brief || saved.arm!==trial.arm || saved.run!==trial.run) {
    throw new StudyError('A saved result no longer matches its assignment.');
  }
  if (saved.status !== 'running') return saved;
  // An unclean process exit must still count as an attempt. Never bill for a retry.
  try { process.kill(saved.pid,0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return {...saved,status:'failed',failure:'The worker exited before completing this attempt.'};
    }
    throw error;
  }
  return saved;
}

function publishOnce(file: string, value: unknown): void {
  const tmp = path.join(path.dirname(file),randomUUID());
  writeJson(tmp,value);
  try { linkSync(tmp,file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  finally { rmSync(tmp); }
}

export function cueRevision(dir: string): string | undefined {
  const file = path.join(dir,'cue-version.json');
  return existsSync(file) ? readJson<{revision:string}>(file).revision : undefined;
}

export function pinCueRevision(dir: string): void {
  const revision = execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim();
  publishOnce(path.join(dir,'cue-version.json'),{revision});
  if (cueRevision(dir) !== revision) throw new StudyError('Cue changed after its first attempt. Start a new study.');
}

async function start(dir: string, study: Study, demo: boolean): Promise<Manifest> {
  validateStudy(study);
  const mode = demo ? 'demo' : 'live';
  const versions = demo ? {fixture:1} : liveVersions(dir);
  const inputs: Record<string,string> = Object.create(null);
  for (const name of new Set(study.briefs.flatMap(pathsFor))) inputs[name] = await digest(inputFile(dir,name));
  const trials = schedule(study).map(item => ({...item,id:randomUUID()}));
  const manifest = {mode,study,versions,inputs,trials};
  mkdirSync(path.join(dir,'runs'),{recursive:true,mode:0o700});
  // Publish a single complete plan, even when several arms start together.
  const file = path.join(dir,'manifest.json');
  publishOnce(file,manifest);
  const frozen = manifestFor(dir);
  if (JSON.stringify({...manifest,trials:[]}) !== JSON.stringify({...frozen,trials:[]})) {
    throw new StudyError('Study, model, tools or source files changed. Start a new study to avoid mixing results.');
  }
  return frozen;
}

export async function copyInputs(dir: string, manifest: Manifest, brief: Brief, workDir: string): Promise<EvalRequest> {
  const {model,effort,timeoutMs} = manifest.study;
  const {width,height,fps,duration,prompt} = brief;
  const assetsDir = path.join(workDir,'assets');
  mkdirSync(assetsDir);
  const copy = async (name: string, target: string): Promise<string> => {
    copyFileSync(inputFile(dir,name),target);
    if (await digest(target) !== manifest.inputs[name]) throw new StudyError('Input changed mid-study.');
    return target;
  };
  for (const file of brief.assets) await copy(file,path.join(assetsDir,path.basename(file)));
  const reference = brief.reference && await copy(brief.reference,path.join(workDir,'reference' + path.extname(brief.reference)));
  const stills: string[] = [];
  for (const file of brief.stills ?? []) stills.push(await copy(file,path.join(workDir,'still-' + stills.length + path.extname(file))));
  return {phase:'initial',model,effort,timeoutMs,prompt,width,height,fps,duration,workDir,assetsDir,
    reference,stills,output:path.join(workDir,'initial.mp4')};
}

function cost(stats: EvalTelemetry, rates: Study['usdPerMillion']): number | undefined {
  if (stats.costUsd !== undefined) return stats.costUsd;
  const {inputTokens,outputTokens,cachedTokens = 0} = stats;
  if (!rates || inputTokens === undefined || outputTokens === undefined) return undefined;
  return ((inputTokens - cachedTokens)*rates.input + cachedTokens*rates.cached + outputTokens*rates.output) / 1_000_000;
}

async function runAttempt(dir: string, manifest: Manifest, trial: Trial, options: Options): Promise<Attempt | undefined> {
  if (trial.arm!=='cue' && trial.arm!=='launch' && trial.arm!=='remotion') throw new StudyError('Manual direction sessions cannot run as a live adapter.');
  const root = path.join(dir,'runs',trial.id);
  if (!options.fixture && trial.arm === 'cue' && !existsSync(root)) pinCueRevision(dir);
  try { mkdirSync(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  const attempt: Attempt = {...trial,pid:process.pid,status:'running'};
  const label = [trial.arm,trial.brief,trial.run].join(' ');
  const save = (): void => {
    const temp = path.join(root,'pending.json');
    writeJson(temp,attempt);
    renameSync(temp,path.join(root,'result.json'));
  };
  save();
  const brief = manifest.study.briefs.find(b => b.id === trial.brief)!;
  const work = realpathSync(mkdtempSync(path.join(tmpdir(),'cue-candidate-')));
  let phase: Phase = 'initial';
  let start = 0;
  try {
    const request = await copyInputs(dir,manifest,brief,work);
    if (!options.fixture) installTools(dir,trial.arm,request);
    const tone = request.reference && await referenceTone(request.reference,brief.duration);
    let before: Measurement | undefined;
    for (phase of ['initial','revision'] as const) {
      start = 0;
      options.signal.throwIfAborted();
      const prompt = phase === 'initial' ? brief.prompt : brief.revision;
      const output = path.join(work,phase + '.mp4');
      if (existsSync(output)) throw new StudyError('Expected a fresh output path for each phase.');
      console.log(label,phase,'started');
      start = performance.now();
      const stats = await (options.fixture ?? invoke)(trial.arm,{...request,phase,prompt,output},options.signal,dir);
      attempt[phase] = {...stats,costUsd:cost(stats,manifest.study.usdPerMillion),elapsedMs:Math.round(performance.now() - start)};
      save();
      const movie = path.join(root,phase + '.mp4');
      copyFileSync(inputFile(work,output),movie);
      const measured = await measureExport(movie,brief,tone || undefined);
      attempt[phase]!.metrics = measured.metrics;
      if (before) attempt.changes = compareEdits(before,measured,brief.expected);
      before = measured;
      save();
      console.log(label,phase,'measured');
    }
    attempt.status = 'complete';
  } catch (error) {
    const stats = error instanceof AdapterFailure ? error.telemetry : {};
    if (start) attempt[phase] ??= {...stats,costUsd:cost(stats,manifest.study.usdPerMillion),elapsedMs:Math.round(performance.now() - start)};
    attempt.status = 'failed';
    attempt.failure = phase + ' · ' + (error instanceof Error ? error.message : String(error)).slice(0,600);
    console.error(label,attempt.failure);
  } finally {
    // Keep editable sources. Dependencies are reproducible from tools/ and
    // must not multiply with every run on the same machine.
    const omitted = new Set(['.agents','node_modules','.cache','.scratch','initial.mp4','revision.mp4']);
    try {
      cpSync(work,path.join(root,'project'),{recursive:true,verbatimSymlinks:true,filter:p => !omitted.has(path.basename(p))});
      rmSync(work,{recursive:true,force:true});
    } catch (error) {
      attempt.status = 'failed';
      attempt.failure = 'Could not archive or clean the project at ' + work;
      throw error;
    } finally {
      save();
    }
  }
  return attempt;
}

export async function runStudy(dir: string, study: Study, options: Options): Promise<Attempt[]> {
  const manifest = await start(dir,study,!!options.fixture);
  const {arm,brief,run} = options.selection ?? {};
  const trials = manifest.trials.filter(t => (arm === undefined || t.arm === arm) &&
    (brief === undefined || t.brief === brief) && (run === undefined || t.run === run));
  if (!trials.length) throw new StudyError('No matching entries in the evaluation schedule.');
  const results: Attempt[] = [];
  for (const trial of trials) {
    options.signal.throwIfAborted();
    const attempt = await runAttempt(dir,manifest,trial,options);
    if (attempt) results.push(attempt);
  }
  return results;
}
