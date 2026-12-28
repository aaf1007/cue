import {createHash, randomInt} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {EFFORTS, MODELS} from '../../shared/assistant.ts';
import {StudyError, type Arm, type Brief, type Study} from './protocol.ts';

export const repo = path.resolve(import.meta.dirname, '../..');
export const opening = [4,7,10,13,16,19,23,27];
export function template(): Study {
  return {
    seed:randomInt(2 ** 32), repeats:3, reviewers:3, model:'gpt-6.3-astra', effort:'high', timeoutMs:900_000,
    briefs:[{
      id:'cue-launch', scope:'launch', heldOut:false,
      prompt:'Make a seven-second launch video for Cue in the style of this reference, using my brand kit.',
      revision:'Change only shot seven’s background to blue.',
      width:1920, height:1080, fps:30, duration:7,
      assets:['mark.svg','screen.png','brand.txt'], reference:'reference.mp4', stills:[],
      expected:{throughFrame:30, cuts:opening, ticks:opening, editableFrames:[19,23], preserveAudio:true},
    }],
  };
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function writeJson(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {flag:'wx', mode:0o600});
}

// Keep run artifacts out of the editor checkout even through a symlink.
export function studyDirectory(input: string): string {
  const root = path.resolve(input);
  const dir = existsSync(root) ? realpathSync(root) : path.join(realpathSync(path.dirname(root)), path.basename(root));
  if (dir === repo || dir.startsWith(repo + path.sep)) throw new StudyError('Choose a study folder outside the Cue checkout.');
  return dir;
}

export function pathsFor(brief: Brief): string[] {
  return [...brief.assets, ...(brief.stills ?? []), ...(brief.reference ? [brief.reference] : [])];
}

export function inputFile(dir: string, name: string): string {
  const file = path.resolve(dir, name);
  if (!existsSync(file) || !lstatSync(file).isFile()) throw new StudyError('Expected a regular file at ' + file);
  return file;
}

export function frameList(frames: number[], end: number, first = 0): boolean {
  return Array.isArray(frames) && frames.every((f, i) => Number.isInteger(f) && f >= first && f < end && (!i || frames[i-1] < f));
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateBrief(brief: Brief): void {
  const {id, scope, heldOut, prompt, revision, width, height, fps, duration, assets, reference, stills = [], expected = {}} = brief;
  if (!validText(id) || !/^[\w-]{1,64}$/.test(id) || !['launch','general'].includes(scope) ||
      typeof heldOut !== 'boolean' || !validText(prompt) || !validText(revision)) {
    throw new StudyError('Each brief needs an id, scope, heldOut flag, prompt and revision.');
  }
  const frames = Math.round(fps * duration);
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 7680 && n % 2 === 0) ||
      !Number.isInteger(fps) || fps < 1 || fps > 60 || !Number.isFinite(duration) || frames < 1 ||
      frames > 3600 || Math.abs(fps * duration - frames) > 1e-6) {
    throw new StudyError(id + ' needs even dimensions and 1–3600 whole output frames at 1–60 fps.');
  }
  if (!Array.isArray(assets) || !assets.every(validText) || !Array.isArray(stills) || stills.length > 6 ||
      stills.some(file => !validText(file) || !/\.(png|jpe?g|webp)$/i.test(file)) ||
      (reference !== undefined && !validText(reference)) || (stills.length && !reference)) {
    throw new StudyError(id + ' needs explicit asset paths and up to six approved reference images.');
  }
  const names = assets.map(file => path.basename(file).normalize('NFC').toLowerCase());
  if (new Set(names).size !== names.length || names.some(name => name.startsWith('.'))) {
    throw new StudyError(id + ' has a hidden asset or repeated asset name.');
  }
  const end = expected.throughFrame ?? frames;
  const range = expected.editableFrames;
  if (!Number.isInteger(end) || end <= 0 || end > frames ||
      (expected.cuts !== undefined && !frameList(expected.cuts,end,1)) ||
      (expected.ticks !== undefined && !frameList(expected.ticks,end)) ||
      (range !== undefined && (!frameList(range,frames+1) || range.length !== 2)) ||
      (expected.logoColor !== undefined && !/^#[\da-f]{6}$/i.test(expected.logoColor)) ||
      (expected.preserveAudio !== undefined && typeof expected.preserveAudio !== 'boolean')) {
    throw new StudyError(id + ' has invalid frame annotations or logo color.');
  }
}

export function validateStudy(study: Study): void {
  if (!MODELS.some(model => model.id === study.model && model.provider === 'Codex') ||
      !EFFORTS.some(effort => effort.id === study.effort) || !Number.isInteger(study.seed) ||
      !Number.isInteger(study.timeoutMs) || study.timeoutMs < 1000 || study.timeoutMs > 2_147_483_647 ||
      ![study.repeats, study.reviewers].every(n => Number.isInteger(n) && n >= 3) ||
      !Array.isArray(study.briefs) || !study.briefs.length) {
    throw new StudyError('Check model, effort, timeoutMs, seed and briefs. Require at least three reviewers and runs.');
  }
  if (study.usdPerMillion) {
    const {input,cached,output} = study.usdPerMillion;
    if (![input,cached,output].every(n => Number.isFinite(n) && n >= 0)) throw new StudyError('Check token prices.');
  }
  study.briefs.forEach(validateBrief);
  if (new Set(study.briefs.map(b => b.id)).size !== study.briefs.length) throw new StudyError('Brief ids must be unique.');
}

export function shuffled<T>(items: T[], seed: number, purpose: string): T[] {
  // Domain separation keeps the scheduling order independent of each reviewer's order.
  return items.map((item, i) => ({item, rank:createHash('sha256').update(JSON.stringify([seed,purpose,i])).digest('hex')}))
    .sort((a,b) => a.rank.localeCompare(b.rank)).map(({item}) => item);
}

export type Assignment = {arm: Arm; brief: string; run: number};
export function schedule(study: Study): Assignment[] {
  const runs: Assignment[] = [];
  for (const {id, scope} of study.briefs) {
    const arms: Arm[] = ['cue','remotion'];
    if (scope === 'launch') arms.push('launch');
    for (const arm of arms) {
      for (let run = 1; run <= study.repeats; run++) runs.push({brief:id, arm, run});
    }
  }
  return shuffled(runs,study.seed,'generation');
}
