// Manual Cue sessions, separate from the live comparison across tools.
// Nothing in this module starts an editor, contacts a model or shares a file.
import {randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {StudyError,type Brief,type Study} from './protocol.ts';
import {cueRevision,digest,pinCueRevision,type Attempt,type Manifest} from './run.ts';
import {compareEdits,measureExport,referenceTone} from './metrics.ts';
import {inputFile,pathsFor,readJson,shuffled,template,validateStudy,writeJson} from './study.ts';

const conditions = ['quick','guided','storyboard','ongoing'] as const;
export type Condition = typeof conditions[number];
type Directed = Brief & {answers:string; storyboard:string; reactions:string};
type Comparison = Omit<Study,'briefs'> & {maxCalls:number; briefs:Directed[]};

export function directionTemplate():Comparison {
  const study = template();
  return {...study,maxCalls:6,briefs:study.briefs.map(brief=>({...brief,answers:'',storyboard:'',reactions:''}))};
}

function card(study:Comparison,brief:Directed,arm:Condition,revision:string) {
  // Explicit fields only. Checkpoints, held-out labels and later answers
  // would otherwise leak into the opening prompt or the Quick condition.
  return {arm,build:revision,model:study.model,effort:study.effort,maxCalls:study.maxCalls,timeoutMs:study.timeoutMs,
    assets:brief.assets,reference:brief.reference,approvedStills:brief.stills,
    width:brief.width,height:brief.height,fps:brief.fps,duration:brief.duration,
    prompt:brief.prompt,
    ...(arm!=='quick' && {answers:brief.answers}),
    ...((arm==='storyboard' || arm==='ongoing') && {storyboard:brief.storyboard}),
    ...(arm==='ongoing' && {reactions:brief.reactions}),
    revision:brief.revision};
}

async function fingerprint(dir:string,study:Comparison) {
  validateStudy(study);
  if (!Number.isSafeInteger(study.maxCalls) || study.maxCalls<1) throw new StudyError('Choose a positive model call budget.');
  for (const brief of study.briefs) {
    if (![brief.answers,brief.storyboard,brief.reactions].every(x=>typeof x==='string' && x.trim())) {
      throw new StudyError('Record the same brief answers, storyboard notes and reactions for each guided run.');
    }
  }
  const inputs:Record<string,string>=Object.create(null);
  for (const name of new Set(study.briefs.flatMap(pathsFor))) inputs[name]=await digest(inputFile(dir,name));
  return inputs;
}

function schedule(study:Comparison) {
  const tasks=study.briefs.flatMap(({id:brief})=>conditions.flatMap(arm=>
    Array.from({length:study.repeats},(_,i)=>({id:randomUUID(),brief,arm,run:i+1}))));
  return shuffled(tasks,study.seed,'direction');
}

export async function planDirection(dir:string) {
  const target=path.join(dir,'sessions');
  if (existsSync(target)) throw new StudyError('A direction schedule already exists. Start a new folder for another comparison.');
  const study=readJson<Comparison>(inputFile(dir,'direction.json'));
  const inputs=await fingerprint(dir,study);
  const trials=schedule(study);
  const staging=mkdtempSync(path.join(dir,'.sessions-'));
  try {
    pinCueRevision(staging);
    const revision=cueRevision(staging)!;
    for (const [i,trial] of trials.entries()) {
      const session=path.join(staging,String(i+1));
      const brief=study.briefs.find(b=>b.id===trial.brief)!;
      mkdirSync(session,{mode:0o700});
      writeJson(path.join(session,'task.json'),card(study,brief,trial.arm,revision));
      writeJson(path.join(session,'record.json'),{matchedSetup:false,calls:null,creatorSeconds:null,interruptions:null,
        corrections:null,control:null,costUsd:null,failure:null});
    }
    const plan={study,inputs,trials,revision};
    writeJson(path.join(staging,'plan.json'),plan);
    renameSync(staging,target);
    return plan;
  } finally {
    rmSync(staging,{recursive:true,force:true});
  }
}

export type Participation = {
  calls:number; creatorSeconds:number; interruptions:number; corrections:number; control:number|null; costUsd:number|null;
};

function recorded(session:string,limit:number) {
  const record=readJson<Participation & {matchedSetup:boolean;failure:string|null}>(inputFile(session,'record.json'));
  const {calls,creatorSeconds,interruptions,corrections,control,costUsd,failure}=record;
  if (failure!==null && (typeof failure!=='string' || !failure.trim())) throw new StudyError('Supply a reason for a failed session.');
  if (!failure && (record.matchedSetup!==true || calls>limit)) throw new StudyError('Confirm the setup and call budget, or record a failed session.');
  if (![calls,interruptions,corrections].every(n=>Number.isSafeInteger(n) && n>=0) ||
    !Number.isFinite(creatorSeconds) || creatorSeconds<0 ||
    (control===null ? !failure : ![1,2,3,4,5].includes(control)) ||
    costUsd!==null && (!Number.isFinite(costUsd) || costUsd<0)) {
    throw new StudyError('Check the session counts, time, cost and control rating.');
  }
  return {direction:{calls,creatorSeconds,interruptions,corrections,control,costUsd},failure};
}

// Check the entire set before writing any new measurements or reviewer files.
export async function verifyCollectedExports(dir:string, runs:Attempt[]):Promise<void> {
  for (const run of runs) {
    if (run.status!=='complete') continue;
    const folder=path.join(dir,'runs',run.id);
    for (const phase of ['initial','revision'] as const) {
      const file=inputFile(folder,phase+'.mp4');
      if (await digest(file)!==run[phase]?.sha256) {
        throw new StudyError('Collected export changed. Restore the original file at '+file);
      }
    }
  }
}

export async function collectDirection(dir:string) {
  const sessions=path.join(dir,'sessions');
  const target=path.join(dir,'comparison');
  if (existsSync(target)) throw new StudyError('This comparison is already collected.');
  if (!lstatSync(sessions).isDirectory()) throw new StudyError('Use the original sessions folder.');
  const plan=readJson<Awaited<ReturnType<typeof planDirection>>>(inputFile(sessions,'plan.json'));
  const study=readJson<Comparison>(inputFile(dir,'direction.json'));
  const inputs=await fingerprint(dir,study);
  const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
  if (!equal(study,plan.study) || !equal(inputs,plan.inputs) || cueRevision(sessions)!==plan.revision) {
    throw new StudyError('The study, build or input files changed after planning.');
  }

  // Regenerate the schedule from the pinned seed. Fresh random IDs keep
  // filenames and private session numbers out of the reviewer materials.
  const trials=schedule(study);
  const records=trials.map((trial,i)=>{
    const session=path.join(sessions,String(i+1));
    const brief=study.briefs.find(b=>b.id===trial.brief)!;
    if (!lstatSync(session).isDirectory() ||
      !equal(card(study,brief,trial.arm,plan.revision),readJson(inputFile(session,'task.json')))) {
      throw new StudyError('Session '+(i+1)+' no longer matches its assigned conditions.');
    }
    try {
      return {trial,session,brief,...recorded(session,study.maxCalls)};
    } catch (error) {
      throw new StudyError('Session '+(i+1)+' · '+(error as Error).message);
    }
  });

  const staging=mkdtempSync(path.join(dir,'.comparison-'));
  try {
    const manifest:Manifest={mode:'direction',study,versions:{maxCalls:study.maxCalls},inputs,trials};
    writeJson(path.join(staging,'manifest.json'),manifest);
    writeJson(path.join(staging,'cue-version.json'),{revision:plan.revision});
    for (const {trial,session,brief,direction,failure} of records) {
      const run=path.join(staging,'runs',trial.id);
      mkdirSync(run,{mode:0o700,recursive:true});
      const result:Attempt={...trial,direction,pid:process.pid,status:failure ? 'failed':'complete'};
      if (failure) result.failure=failure;
      else {
        const tone=brief.reference ? await referenceTone(inputFile(dir,brief.reference),brief.duration) : undefined;
        const measure=async (phase:'initial'|'revision')=>{
          const name=phase+'.mp4';
          const copy=path.join(run,name);
          copyFileSync(inputFile(session,name),copy);
          const measured=await measureExport(copy,brief,tone);
          result[phase]={metrics:measured.metrics,sha256:await digest(copy)};
          return measured;
        };
        const before=await measure('initial');
        const after=await measure('revision');
        result.changes=compareEdits(before,after,brief.expected);
      }
      writeJson(path.join(run,'result.json'),result);
    }
    renameSync(staging,target);
    return target;
  } finally {
    rmSync(staging,{recursive:true,force:true});
  }
}
