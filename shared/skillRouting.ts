import {demoForBrand, isLaunch} from './launchRequest.ts';
import type {EngineManifest, InstalledSkill} from './skillLibrary.ts';

// An absent lead allows automatic selection. A null lead explicitly keeps Cue in charge.
export type SkillChoice = {lead?: string | null; include?: string[]; exclude?: string[]};
export type SkillRef = {id: string; version: string};
export type SkillUse = SkillRef & {name: string; reason: string; role: 'lead' | 'specialist'; omitted: string[]};

const common = new Set(('the that this these with from into for and but use using make create me my your all '
  + 'new footage clips recordings video videos edit edits editing like want please help skill skills workflow '
  + 'agent cue when user more add keep cut first draft short should can how one each').split(' '));

function terms(value: string): string[] {
  return [...new Set((value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => word.length >= 3 && !common.has(word)))];
}

function handle(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export function rankSkills(library: readonly InstalledSkill[], message: string, choice: SkillChoice = {},
    {renderer = 'guidance'}: {renderer?: 'guidance' | 'engine' | 'motion'} = {}): SkillUse[] {
  const requested = new Set(terms(message));
  const demo = !requested.has('launch') && demoForBrand.test(message.trim()) && isLaunch(message);
  const mentions = Array.from(message.matchAll(/(?:^|\s)\$([\p{L}\p{N}_-]+)/gu), m => handle(m[1]));
  const contenders = library.flatMap(skill => {
    if (!skill.enabled || choice.exclude?.includes(skill.id)) return [];
    if (renderer==='engine' && !canDraw(skill)) return [];
    if (skill.engine && !skill.instructions && (renderer==='guidance' || skill.engine.operation==='analyze-timing')) return [];
    const mentioned = mentions.indexOf(handle(skill.name));
    const title = terms(skill.name).filter(word => requested.has(word) || demo && word==='launch');
    const description = terms(skill.description).filter(word => requested.has(word));
    const lead = choice.lead === skill.id;
    const manual = choice.include?.includes(skill.id);
    if (!lead && !manual && mentioned < 0 && !title.length && description.length < 2) return [];
    const score = lead ? Infinity : mentioned >= 0 ? 10000 - mentioned : title.length * 5 + description.length;
    const reason = lead ? 'Chosen as lead' : manual ? 'Added as specialist' : mentioned >= 0 ? 'Named in the request' :
      demo && title.includes('launch') ? 'Adapts a demo for a new brand' : 'Matches “' + (title.length ? title : description).slice(0, 3).join('”, “') + '”';
    return [{skill, score, reason, eligible:lead || !manual && choice.lead === undefined}];
  }).sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id, 'en'));
  const lead = contenders.find(item => item.eligible);
  if (lead) contenders.unshift(...contenders.splice(contenders.indexOf(lead), 1));
  return contenders.map(({skill, reason}, index) => ({
    id:skill.id, name:skill.name, version:skill.version, omitted:skill.omitted, reason,
    role:index === 0 && lead ? 'lead' : 'specialist',
  }));
}

export type DrawingSkill = InstalledSkill & {engine:EngineManifest & {digest:string}};

export function canDraw(skill:InstalledSkill):skill is DrawingSkill {
  return skill.enabled && skill.engine?.operation==='render-shot';
}

// Choose from all leads first. A second-place renderer cannot take over a guide's plan.
export function motionEngine(library:readonly InstalledSkill[], message:string, choice:SkillChoice):DrawingSkill|undefined {
  const lead=rankSkills(library,message,choice,{renderer:'motion'}).find(role=>role.role==='lead');
  const skill=lead && library.find(item=>item.id===lead.id);
  return skill && canDraw(skill) ? skill : undefined;
}

export function changeSpecialist(choice: SkillChoice, id: string, use: boolean): SkillChoice {
  const include = (choice.include ?? []).filter(other => other !== id);
  const exclude = (choice.exclude ?? []).filter(other => other !== id);
  (use ? include : exclude).push(id);
  return {...choice, include, exclude};
}

export type SkillSelection = {choice: SkillChoice; versions: SkillRef[]};

export function selectSkills(library: readonly InstalledSkill[], message: string, choice: SkillChoice): SkillSelection {
  return {choice, versions:rankSkills(library, message, choice).map(({id, version}) => ({id, version}))};
}

export function validSkills(input: unknown): input is SkillSelection {
  const record = (data: unknown, keys: string[]): data is Record<string, unknown> =>
    !!data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).every(key => keys.includes(key));
  const text = (id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 256;
  const list = (ids: unknown) => ids === undefined || Array.isArray(ids) && ids.length <= 256 && ids.every(text);
  if (!record(input, ['choice', 'versions']) || !record(input.choice, ['lead', 'include', 'exclude'])) return false;
  const {lead, include, exclude} = input.choice;
  return (lead == null || text(lead)) && list(include) && list(exclude) &&
    Array.isArray(input.versions) && input.versions.length <= 256 && input.versions.every(ref =>
      record(ref, ['id', 'version']) && text(ref.id) && text(ref.version));
}

// The renderer selects installed revisions. Only the server can supply instructions.
export function resolveSkills(library: readonly InstalledSkill[], message: string, selection: SkillSelection): SkillUse[] | null {
  const roles = rankSkills(library, message, selection.choice);
  if (roles.length !== selection.versions.length || !roles.every(({id, version}, index) =>
    id === selection.versions[index].id && version === selection.versions[index].version)) return null;
  return roles;
}
