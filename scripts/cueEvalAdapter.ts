// Headless path through the desktop director, scene editor, review and movie writer.
// The evaluator provisions a fresh directory and passes only the active request.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {text} from 'node:stream/consumers';
import {EFFORTS, MODELS} from '../shared/assistant.ts';
import {defaultMotion, readMotionBrief, resolveTarget, type MotionBrief} from '../shared/motionBrief.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {emptyEdit, timelineFrames, type EditDoc} from '../shared/types.ts';
import type {FilmInput} from '../server/motionFilm.ts';
import {StudyError, type EvalRequest, type EvalTelemetry} from './eval/protocol.ts';
import {studyBrowser} from './motionStudyRender.ts';

type Kit = {brief:MotionBrief; pictures:Record<string,string>; ratios:Record<string,number>};

export async function readKit(req: EvalRequest, project: string): Promise<Kit> {
  // The study supplies the exact canvas. Orientation words can also describe the subject.
  const brief: MotionBrief = {...defaultMotion(req.prompt), seconds: req.duration, format: 'project'};
  const pictures:Record<string,string> = {};
  const ratios:Record<string,number> = {};
  await mkdir(path.join(project,'pictures'), {recursive:true});
  for (const entry of (await readdir(req.assetsDir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (!entry.isFile()) throw new StudyError('Expected a regular brand asset.');
    const bytes = await readFile(path.join(req.assetsDir,entry.name));
    if (/\.txt$/i.test(entry.name)) {
      const notes:string[] = [];
      for (const line of bytes.toString('utf8').split(/\r?\n/)) {
        const field = line.match(/^(Brand|Copy|Accent):\s*(.+)$/i);
        if (field) {
          const prop = field[1].toLowerCase() as 'brand'|'copy'|'accent';
          brief[prop] = field[2].trim();
        } else notes.push(line);
      }
      brief.brandNotes = [brief.brandNotes,notes.join('\n').trim()].filter(Boolean).join('\n');
      continue;
    }
    if (!/\.png$/i.test(entry.name) || bytes.length<24 || bytes.readUInt32BE(0)!==0x89504e47) {
      throw new StudyError('Use a PNG or a plain text brand sheet in the Cue evaluation.');
    }
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0,8);
    const mark = /(?:^|[-_ ])(?:logo|mark)(?:[._ -]|$)/i.test(entry.name);
    const src = 'pictures/'+(mark?'mark':'image')+'-'+hash+'.png';
    if (mark && brief.logo) throw new StudyError('The kit should name a single brand mark.');
    if (mark) brief.logo = src;
    else brief.pictures.push(src);
    pictures[src] = 'data:image/png;base64,'+bytes.toString('base64');
    ratios[src] = bytes.readUInt32BE(16)/bytes.readUInt32BE(20);
    await writeFile(path.join(project,src),bytes);
  }
  return {brief:readMotionBrief(brief),pictures,ratios};
}

async function filmInput(req: EvalRequest, kit: Kit, project:string, signal:AbortSignal):Promise<FilmInput> {
  const {brief,ratios} = kit;
  if (req.phase==='revision') {
    const edit = await reopen(path.join(project,'edit.json'));
    const target = resolveTarget(edit,brief.message);
    if (!target) throw new StudyError('The revision did not identify a unique scene.');
    return {edit,ratios,brief:{...brief,mode:'revise',target}};
  }
  const edit = {...emptyEdit(),width:req.width,height:req.height,fps:req.fps,texts:[]};
  if (!req.reference) return {edit,brief,ratios};
  const {analyzeReferenceStoryboard} = await import('../server/finishedReference.ts');
  const duration = Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration',
    '-of','default=nw=1:nk=1','-protocol_whitelist','file,pipe',req.reference],{encoding:'utf8',timeout:20000}));
  const measured = await analyzeReferenceStoryboard({file:req.reference,duration,signal});
  return {edit,brief,ratios,storyboard:toStoryboard(measured)};
}

async function reopen(file:string):Promise<EditDoc> {
  const {validate} = await import('../server/validate.ts');
  const {edit,warnings} = normalizeEdit(JSON.parse(await readFile(file,'utf8')));
  if (warnings.length) throw new StudyError('The saved movie needed repairs on reopen.');
  validate(edit);
  return edit;
}

type Replay = {answer:unknown; design?:Pick<EditDoc,'width'|'height'>};

// Offline regression runs reuse a captured answer. Retain its original design
// grid when the output resolution changes without changing the aspect ratio.
// The live CLI below accepts requests only, never a substitute answer.
export async function runCandidate(req:EvalRequest, replay?:Replay):Promise<EvalTelemetry> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now()-started);
  const signal = AbortSignal.timeout(req.timeoutMs);
  const model = MODELS.find(item=>item.provider==='Codex' && item.id===req.model);
  const effort = EFFORTS.find(item=>item.id===req.effort)?.id;
  if (!model || !effort) throw new StudyError('Unsupported study model or reasoning setting.');
  if ((req.stills?.length ?? 0)>6 || (!req.reference && req.stills?.length)) throw new StudyError('Check the shared reference stills.');
  const project = path.join(req.workDir,'cue');
  const browserExecutable = studyBrowser();
  const {compileFilm,motionPrompt} = await import('../server/motionDirector.ts');
  const {validate} = await import('../server/validate.ts');
  const kit = await readKit(req,project);
  const input = await filmInput(req,kit,project,signal);
  const stats:EvalTelemetry = {};
  let answer:unknown;
  if (replay) {
    answer = replay.answer;
    if (replay.design) {
      const {width,height} = replay.design;
      if (req.phase !== 'initial' || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
          width <= 0 || height <= 0 || width * req.height !== req.width * height) {
        throw new StudyError('Replay needs the original aspect ratio.');
      }
      input.edit = {...input.edit,width,height};
    }
  } else {
    const {runProvider} = await import('../server/assistantProvider.ts');
    const {parseReply} = await import('../server/chat.ts');
    const samples = await Promise.all((req.stills??[]).map(async (file,i)=>({
      description:'Approved reference still '+(i+1),reference:true as const,jpeg:await readFile(file),
    })));
    const prompt = motionPrompt(input);
    const output = await runProvider({model,effort,prompt,samples,signal,timeoutMs:req.timeoutMs,onUsage:usage=>{
      Object.assign(stats,usage,{tokens:usage.inputTokens+usage.outputTokens});
    }});
    stats.authoringMs = elapsed();
    answer = parseReply(output,{requireJson:true});
  }
  const archive = (kind:string, data:unknown) => writeFile(path.join(req.workDir,req.phase+'-'+kind+'.json'),JSON.stringify(data,null,2));
  await archive('response',{answer,stats});
  const proposal = await compileFilm(input,answer,signal);
  if (replay?.design) proposal.after = {...proposal.after,width:req.width,height:req.height};
  validate(proposal.after);
  const {reviewCueEval} = await import('./cueEvalReview.ts');
  const review = await reviewCueEval({edit:proposal.after,targets:proposal.targets,pictures:kit.pictures,signal,browserExecutable});
  stats.corrections = review.corrections.length;
  stats.firstPreviewMs = elapsed();
  stats.previewSource = 'preview';
  await archive('review',{frames:review.frames,passes:review.passes,changes:proposal.changes,corrections:review.corrections,
    warnings:[...proposal.warnings,...review.warnings]});
  const saved = path.join(project,'edit.json');
  const next = path.join(project,'pending.json');
  await writeFile(next,JSON.stringify(review.after,null,2));
  const edit = await reopen(next);
  if (timelineFrames(edit)!==Math.round(req.duration*req.fps) || edit.width!==req.width || edit.height!==req.height) {
    throw new StudyError('Reopened movie has the wrong dimensions or duration.');
  }
  const urls = {...kit.pictures};
  const {studioSound} = await import('../server/soundtrack.ts');
  for (const src of new Set(edit.sounds?.map(item=>item.src))) {
    const {root,file} = await studioSound(src);
    urls[src]='data:audio/flac;base64,'+(await readFile(path.join(root,file))).toString('base64');
  }
  const {writeMovie} = await import('../server/render.ts');
  signal.throwIfAborted();
  const startExport = performance.now();
  await writeMovie({edit,urls,outputLocation:req.output,crf:18,attempt:{signal,concurrency:2,claimOutput(){},report(){}}},
    {serveUrl:path.resolve(import.meta.dirname,'../dist/desktop/render'),browserExecutable,chromeMode:'headless-shell'});
  stats.exportMs = Math.round(performance.now()-startExport);
  await archive('edit',edit);
  await rename(next,saved);
  return stats;
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  try {
    const req:EvalRequest = JSON.parse(await text(process.stdin));
    process.env.STUDIO_REPO=req.workDir;
    process.env.STUDIO_STATE=path.join(req.workDir,'.scratch');
    console.log(JSON.stringify(await runCandidate(req)));
  } catch (error) {
    console.error('Cue failed:',error instanceof Error ? error.message : String(error));
    process.exitCode=1;
  }
}
