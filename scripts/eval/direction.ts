// Manual Cue sessions, separate from the live comparison across tools.
// Nothing in this module starts an editor, contacts a model or shares a file.
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {StudyError,type Brief,type Study} from './protocol.ts';
import {cueRevision,digest,pinCueRevision} from './run.ts';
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

export async function planDirection(dir:string) {
  const target=path.join(dir,'sessions');
  if (existsSync(target)) throw new StudyError('A direction schedule already exists. Start a new folder for another comparison.');
  const study=readJson<Comparison>(inputFile(dir,'direction.json'));
  const inputs=await fingerprint(dir,study);
  const tasks=study.briefs.flatMap(({id:brief})=>conditions.flatMap(arm=>
    Array.from({length:study.repeats},(_,i)=>({id:randomUUID(),brief,arm,run:i+1}))));
  const trials=shuffled(tasks,study.seed,'direction');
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
