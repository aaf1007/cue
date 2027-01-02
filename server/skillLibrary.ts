import {randomUUID} from 'node:crypto';
import fs, {constants} from 'node:fs/promises';
import path from 'node:path';
import type {Express, Request, Response} from 'express';
import type {InstalledSkill, SkillPackage} from '../shared/skillLibrary.ts';
import {rankSkills} from '../shared/skillRouting.ts';
import {STATE} from './paths.ts';
import {SceneError} from '../shared/scene.ts';
import {describeEngine, engineInput, readEngine, readPlugin, renderEngineShot, sampleShot, supportsOperation, UnsupportedShot} from './graphicsPlugin.ts';
import {timingSample, type TimingInput} from '../shared/timingAnalysis.ts';
import {analyzeTiming,timingInput} from './timingAnalysis.ts';
import {importSkill, type SkillBundle} from './skillImport.ts';
import {SkillImportError} from './skillImportSource.ts';
import {catalogProblem, catalogSkill, sampleChapter} from './skillCatalog.ts';

type Entry = {current: SkillBundle; previous?: SkillBundle; enabled: boolean};
type Review = {skill: SkillBundle; base?: string; reviewed:number; expires: number; sampled?:true};
class SkillConflict extends Error {}

const file = path.join(STATE, 'skills.json');
const storageLimit = 8 * 1024 * 1024;

// A library from a newer Cue can contain engine fields this build cannot
// interpret. Keep those bytes opaque and allow recovery of the other entries.
function incompatible(skill:SkillBundle):boolean {
  const engine=skill.runtime;
  if (!engine) return false;
  if (Number.isSafeInteger(engine.api) && engine.api>1) return true;
  // New operations and permissions can be added within the same API.
  return engine.api===1 && typeof engine.operation==='string' && Array.isArray(engine.permissions)
    && !supportsOperation(engine);
}

function blockReason(skill:SkillBundle):string|undefined {
  if (incompatible(skill)) return 'This tool is incompatible with this version of Cue. Check for a newer release.';
  return catalogProblem(skill);
}

export function publicSkill(bundle: SkillBundle): SkillPackage {
  const {runtime,...skill}=bundle;
  if (!runtime || incompatible(bundle)) return skill;
  const manifest = 'cue-engine.json';
  return {...skill,engine:describeEngine(runtime),files:[...skill.files,manifest],
    omitted:skill.omitted.filter(file=>file!==manifest)};
}

function revision(skill: SkillBundle): string {
  return JSON.stringify([skill.version,incompatible(skill) ? 'incompatible' : skill.runtime && describeEngine(skill.runtime).digest]);
}

function validSkill(skill: SkillBundle): boolean {
  if (skill?.runtime !== undefined && !incompatible(skill)) readPlugin(skill.runtime);
  return !!skill && [skill.id, skill.version, skill.name, skill.source, skill.description]
    .every(value => typeof value === 'string' && value.length > 0)
    && typeof skill.instructions === 'string' && (!!skill.instructions || !!skill.runtime)
    && skill.engine === undefined
    && (skill.release === undefined || (!!skill.release && typeof skill.release.publisher === 'string'
      && typeof skill.release.version === 'string' && typeof skill.release.digest === 'string'
      && /^[a-f0-9]{64}$/.test(skill.release.digest)))
    && (skill.engineUnavailable === undefined || typeof skill.engineUnavailable === 'string')
    && (skill.license === undefined || typeof skill.license === 'string')
    && [skill.files, skill.omitted, skill.tools, skill.access].every(list =>
      Array.isArray(list) && list.every(value => typeof value === 'string'));
}

async function load(): Promise<Entry[]> {
  const state = await fs.lstat(STATE).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!state) return [];
  if (!state.isDirectory()) throw new Error('Invalid skill library folder.');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!handle) return [];
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink > 1 || stat.size > storageLimit) throw new Error('Invalid skills file.');
    const entries: Entry[] = JSON.parse(await handle.readFile('utf8'));
    if (!Array.isArray(entries) || !entries.every(entry => entry && typeof entry.enabled === 'boolean'
      && validSkill(entry.current) && (entry.previous === undefined ||
        validSkill(entry.previous) && entry.previous.id === entry.current.id))
      || new Set(entries.map(entry => entry.current.id)).size !== entries.length) throw new Error('Invalid skill library.');
    return entries;
  } finally {
    await handle.close();
  }
}

function installed(entries: Entry[]): InstalledSkill[] {
  return entries.map(({current, enabled, previous}) => {
    const blocked = blockReason(current);
    return {...publicSkill(current),enabled:enabled && !blocked,canRollback:!!previous && !blockReason(previous),
      ...(blocked && {blocked})};
  });
}

function available(skill:SkillBundle):void {
  const problem = blockReason(skill);
  if (problem) throw new SkillConflict(problem);
}

export async function installedSkills(): Promise<InstalledSkill[]> {
  return installed(await load());
}

// Even disabling and immediately re-enabling an identical version revokes
// previous permissions. A restart also discards all unspent reviews.
let generation = 0;
// Keep request reviews separate from the durable version pin. A rollback
// can restore the same bytes without restoring permission to send them.
let lastChange = new Map<string,number>();
const activeTiming = new Map<AbortController,string>();
export function skillChangedSince(id:string, reviewed:number):boolean {
  // A missing entry may have been removed after the last disk read.
  return (lastChange.get(id) ?? generation) > reviewed;
}
export async function graphicsEngineFor(message: string, lead?: string) {
  const reviewed = generation;
  const entries = await load();
  const choice = rankSkills(installed(entries),message,{lead},{renderer:'engine'}).find(use=>use.role==='lead');
  if (!choice || reviewed !== generation) return;
  const {id,version} = choice;
  const engine = entries.find(entry=>entry.current.id===id)?.current.runtime;
  if (engine) return {engine:readEngine(engine),skill:{id,version},generation:reviewed};
}

export function currentSkillGeneration(): number {
  return generation;
}

// The desktop server is the only writer. Serialize read/modify/rename so two
// confirmations cannot overwrite each other. One file includes rollback state.
let writes = Promise.resolve();
function change(id:string, update: (entries: Entry[]) => void): Promise<InstalledSkill[]> {
  const result = writes.then(async () => {
    const entries = await load();
    update(entries);
    const text = JSON.stringify(entries);
    if (entries.length > 256 || Buffer.byteLength(text) > storageLimit) {
      throw new SkillConflict('Remove an unused skill to make room for this one.');
    }
    await fs.mkdir(STATE, {recursive: true, mode: 0o700});
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temp, text, {flag: 'wx', mode: 0o600, flush: true});
      await fs.rename(temp, file);
      generation++;
      for (const [controller,skill] of activeTiming) if (skill===id) controller.abort();
      lastChange = new Map(entries.map(({current})=>
        [current.id, current.id===id ? generation : lastChange.get(current.id) ?? 0]));
    } finally {
      await fs.rm(temp, {force: true});
    }
    return installed(entries);
  });
  writes = result.then(() => {}, () => {});
  return result;
}

function install(entries: Entry[], {skill, base, reviewed}: Review, replace: unknown): void {
  available(skill);
  const entry = entries.find(item => item.current.id === skill.id);
  if (entry && skillChangedSince(skill.id,reviewed) || base !== (entry && revision(entry.current)) || replace !== entry?.current.id) {
    throw new SkillConflict('The skill library changed or a skill with this name already exists. Review the update again.');
  }
  if (!entry) {
    entries.push({current: skill, enabled: true});
    return;
  }
  if (blockReason(entry.current)) {
    entry.enabled=false;
    // Keep the last usable rollback instead of replacing it with a blocked copy.
    if (entry.previous && blockReason(entry.previous)) delete entry.previous;
  } else {
    if (entry.current.version === skill.version && (!skill.runtime || entry.current.runtime)) throw new SkillConflict('This version is already installed.');
    entry.previous = entry.current;
  }
  entry.current = skill;
}

// A package pin can identify two installations. A creator may add its
// renderer later without changing the commit or the written instructions.
function checkRevision(skill: SkillBundle | undefined, version: unknown, engineDigest: unknown): void {
  if ((version !== undefined && version !== skill?.version)
    || (engineDigest !== undefined && engineDigest !== (skill?.runtime && !incompatible(skill) ? describeEngine(skill.runtime).digest : null))) {
    throw new SkillConflict('This skill changed. Review it again.');
  }
}

function guidesOnly({runtime, ...guides}: SkillBundle): SkillBundle {
  if (!guides.instructions) throw new SkillConflict('This package needs explicit engine approval.');
  if (runtime) guides.engineUnavailable = 'Only the guides were installed. Review the engine separately to enable it.';
  return guides;
}

type Confirmation = {version?: string; engineDigest?: string | null; previous?: string; previousEngineDigest?: string | null};

function manage(entries: Entry[], action: string, id: string, expected: Confirmation): void {
  const index = entries.findIndex(item => item.current.id === id);
  if (index < 0) throw new SkillConflict('This skill is no longer installed.');
  const entry = entries[index];
  checkRevision(entry.current, expected.version, expected.engineDigest);
  checkRevision(entry.previous, expected.previous, expected.previousEngineDigest);
  switch (action) {
    case 'enable': available(entry.current); entry.enabled = true; return;
    case 'disable': entry.enabled = false; return;
    case 'remove': entries.splice(index, 1); return;
    case 'guides-only':
      available(entry.current);
      if (!expected.version || !expected.engineDigest || !entry.current.runtime || !entry.current.instructions) {
        throw new SkillConflict('Choose a skill that includes both guides and an engine.');
      }
      entry.current = guidesOnly(entry.current);
      if (entry.previous && revision(entry.previous) === revision(entry.current)) delete entry.previous;
      return;
    case 'rollback':
      if (!entry.previous) throw new SkillConflict('No previous version is available.');
      available(entry.previous);
      if (blockReason(entry.current)) entry.enabled=false;
      entry.current = entry.previous;
      delete entry.previous;
      return;
    default: throw new SkillImportError('Unknown skill action.');
  }
}

function route(action: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await action(req,res);
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof SkillConflict) res.status(409).json({error: error.message});
      else if (error instanceof SkillImportError) res.status(400).json({error: error.message});
      else res.status(500).json({error: 'Cue could not read or save the skill library.'});
    }
  };
}

type TimingReview = {id:string;version:string;engineDigest:string;reviewed:number;expires:number;input:TimingInput};

async function timingEngine(review:TimingReview) {
  const {id,version,engineDigest,reviewed,expires}=review;
  const entry=(await load()).find(e=>e.current.id===id);
  const engine=entry?.current.runtime;
  if (!entry?.enabled || engine?.operation!=='analyze-timing' || skillChangedSince(id,reviewed) || expires<=Date.now()) {
    throw new SkillConflict('Check the enabled analyzer and review the shot lengths again.');
  }
  available(entry.current);
  checkRevision(entry.current,version,engineDigest);
  return engine;
}

function registerTimingChecks(app:Express,endpoint:string) {
  // Keep only the numbers the user can inspect. No edit or project lookup.
  const pending=new Map<string,TimingReview>();
  app.post(endpoint+'/review',route(async (req,res)=>{
    const {id,version,engineDigest,input}=req.body ?? {};
    if (typeof id!=='string' || typeof version!=='string' || typeof engineDigest!=='string' ||
        Object.keys(req.body).some(k=>!['id','version','engineDigest','input'].includes(k))) {
      throw new SkillImportError('Choose an installed timing analyzer and a range of shots.');
    }
    let sample:TimingInput;
    try { sample=timingInput(input); }
    catch { throw new SkillImportError('Review only the frame rate and chosen shot lengths.'); }
    const review={id,version,engineDigest,reviewed:generation,expires:Date.now()+5*60_000,input:sample};
    await timingEngine(review);
    if (res.destroyed) return;
    for (const [key,prior] of pending) if (prior.expires<=Date.now() || pending.size>=16) pending.delete(key);
    const token=randomUUID();
    pending.set(token,review);
    return {token,input:sample};
  }));
  app.post(endpoint+'/run',route(async (req,res)=>{
    const {token,approve}=req.body ?? {};
    if (approve!==true || typeof token!=='string' || Object.keys(req.body).some(k=>k!=='approve' && k!=='token')) {
      throw new SkillImportError('Approve only the reviewed shot lengths.');
    }
    const review=pending.get(token);
    if (!review) throw new SkillConflict('Review the shot lengths again.');
    pending.delete(token);
    const engine=await timingEngine(review);
    if (res.destroyed) return;
    const controller=new AbortController();
    activeTiming.set(controller,review.id);
    res.once('close',()=>controller.abort());
    try {
      const notes=await analyzeTiming(engine,review.input,controller.signal);
      await timingEngine(review);
      return notes;
    } catch (error) {
      if (controller.signal.aborted) throw new SkillConflict('The check stopped. Review the analyzer again.');
      if (error instanceof SceneError) throw new SkillImportError('This analyzer couldn’t check the selected shots. Your edit hasn’t changed.');
      throw error;
    } finally { activeTiming.delete(controller); }
  }));
}

export function registerSkillLibrary(app: Express) {
  const reviews = new Map<string, Review>();
  const endpoint = '/api/desktop/skills';
  registerTimingChecks(app,endpoint+'/timing');
  app.get(endpoint, route(installedSkills));
  async function preview(res: Response, read: (signal: AbortSignal) => Promise<SkillBundle>) {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const {signal} = controller;
    const reviewed = generation;
    const versions = new Map((await load()).map(({current}) => [current.id, revision(current)]));
    signal.throwIfAborted();
    const skill = await read(signal);
    // An abandoned review must not evict another window's pending consent.
    signal.throwIfAborted();
    const now = Date.now();
    for (const [token, review] of reviews) {
      if (review.expires <= now || reviews.size >= 16) reviews.delete(token);
    }
    const token = randomUUID();
    reviews.set(token, {skill, base: versions.get(skill.id), reviewed, expires: now + 5 * 60_000});
    const {runtime}=skill;
    const sample=runtime && (runtime.operation==='analyze-timing' ? timingSample : engineInput(sampleShot(runtime)));
    return {token, skill:publicSkill(skill), sample};
  }
  app.post(endpoint + '/preview', route((req,res) => preview(res,signal => importSkill(req.body,signal))));
  app.post(endpoint + '/catalog', route((req,res) => preview(res,() => catalogSkill(req.body))));
  app.post(endpoint + '/sample',route(async (req,res)=>{
    const {token,approve,engineDigest} = req.body ?? {};
    if (approve!==true || Object.keys(req.body).some(key=>!['token','approve','engineDigest'].includes(key))) {
      throw new SkillImportError('Approve only the sample shown in this review.');
    }
    const review = reviews.get(token);
    const engine = review?.skill.runtime;
    const current = () => review && reviews.get(token)===review && review.expires>Date.now() && review.reviewed===generation;
    if (!review || !current() || review.sampled || !engine || describeEngine(engine).digest!==engineDigest) {
      throw new SkillConflict('Review the skill again to try a new sample.');
    }
    // Spend only the sample approval, before any await. Even a failed
    // trial leaves the separate choice to install the written guides.
    available(review.skill);
    review.sampled = true;
    const controller = new AbortController();
    res.once('close',()=>controller.abort());
    try {
      const result = engine.operation==='analyze-timing' ? await analyzeTiming(engine,timingSample,controller.signal)
        : await renderEngineShot({...sampleShot(engine),signal:controller.signal});
      if (!current()) throw new SkillConflict('The review changed. Try the sample again.');
      return result;
    } catch (error) {
      if (error instanceof UnsupportedShot) throw new SkillImportError('This engine declined the sample shot.');
      if (error instanceof SceneError) throw new SkillImportError(engine.operation==='analyze-timing'
        ? 'The analyzer couldn’t check this sample. Nothing was installed.'
        : 'The engine couldn’t draw a valid sample. Nothing was installed.');
      throw error;
    }
  }));
  app.post(endpoint + '/catalog/sample', route(async (req,res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    return sampleChapter(req.body, controller.signal);
  }));
  app.post(endpoint + '/previous',route(async req=>{
    const {id,version,engineDigest} = req.body ?? {};
    const entry = (await load()).find(e=>e.current.id===id);
    if (!entry?.previous || typeof version !== 'string') throw new SkillConflict('This skill changed. Review it again.');
    checkRevision(entry.current, version, engineDigest);
    available(entry.previous);
    return publicSkill(entry.previous);
  }));
  app.post(endpoint, route(async req => {
    const {action, token, replace, id} = req.body ?? {};
    if (action === 'install') {
      // Burn before any await. Only the exact previewed bytes can be installed,
      // even if the branch has moved or the client sends other instructions.
      const review = reviews.get(token);
      reviews.delete(token);
      if (!review || review.expires <= Date.now()) throw new SkillConflict('Preview this skill again before installing.');
      if (Object.keys(req.body).some(key => !['action', 'token', 'replace', 'engineDigest'].includes(key))) {
        throw new SkillImportError('Install only the reviewed skill.');
      }
      const {runtime} = review.skill;
      if (req.body.engineDigest !== undefined) {
        if (!runtime || req.body.engineDigest !== describeEngine(runtime).digest) {
          throw new SkillConflict('Review this engine and its permissions before installing.');
        }
        return change(review.skill.id, entries => install(entries, review, replace));
      }
      const guides = guidesOnly(review.skill);
      return change(guides.id, entries => install(entries, {...review,skill:guides}, replace));
    }
    const {previous,previousEngineDigest} = req.body ?? {};
    if (typeof id !== 'string' || typeof action !== 'string' ||
        Object.keys(req.body).some(key=>!['action','id','version','previous','engineDigest','previousEngineDigest'].includes(key)) ||
        (previous!==undefined || previousEngineDigest!==undefined) && action!=='rollback') {
      throw new SkillImportError('Choose an installed skill and action.');
    }
    return change(id, entries => manage(entries, action, id, req.body));
  }));
  return preview;
}
