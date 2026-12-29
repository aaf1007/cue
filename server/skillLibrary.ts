import {randomUUID} from 'node:crypto';
import fs, {constants} from 'node:fs/promises';
import path from 'node:path';
import type {Express, Request, Response} from 'express';
import type {InstalledSkill, SkillPackage} from '../shared/skillLibrary.ts';
import {STATE} from './paths.ts';
import {importSkill} from './skillImport.ts';
import {SkillImportError} from './skillImportSource.ts';

type Entry = {current: SkillPackage; previous?: SkillPackage; enabled: boolean};
type Review = {skill: SkillPackage; base?: string; expires: number};
class SkillConflict extends Error {}

const file = path.join(STATE, 'skills.json');
const storageLimit = 8 * 1024 * 1024;

function validSkill(skill: SkillPackage): boolean {
  return !!skill && [skill.id, skill.version, skill.name, skill.source, skill.description, skill.instructions]
    .every(value => typeof value === 'string' && value.length > 0)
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
  return entries.map(({current, enabled, previous}) => ({...current, enabled, canRollback: !!previous}));
}

export async function installedSkills(): Promise<InstalledSkill[]> {
  return installed(await load());
}

// The desktop server is the only writer. Serialize read/modify/rename so two
// confirmations cannot overwrite each other. One file includes rollback state.
let writes = Promise.resolve();
function change(update: (entries: Entry[]) => void): Promise<InstalledSkill[]> {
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
    } finally {
      await fs.rm(temp, {force: true});
    }
    return installed(entries);
  });
  writes = result.then(() => {}, () => {});
  return result;
}

function install(entries: Entry[], {skill, base}: Review, replace: unknown): void {
  const entry = entries.find(item => item.current.id === skill.id);
  if (base !== entry?.current.version || replace !== entry?.current.id) {
    throw new SkillConflict('The skill library changed or a skill with this name already exists. Review the update again.');
  }
  if (!entry) {
    entries.push({current: skill, enabled: true});
    return;
  }
  if (entry.current.version === skill.version) throw new SkillConflict('This version is already installed.');
  entry.previous = entry.current;
  entry.current = skill;
}

function manage(entries: Entry[], action: string, id: string, version?:string, previous?:string): void {
  const index = entries.findIndex(item => item.current.id === id);
  if (index < 0) throw new SkillConflict('This skill is no longer installed.');
  const entry = entries[index];
  if (version!==undefined && version!==entry.current.version || previous!==undefined && previous!==entry.previous?.version) {
    throw new SkillConflict('This skill changed. Review it again.');
  }
  switch (action) {
    case 'enable': entry.enabled = true; return;
    case 'disable': entry.enabled = false; return;
    case 'remove': entries.splice(index, 1); return;
    case 'rollback':
      if (!entry.previous) throw new SkillConflict('No previous version is available.');
      entry.current = entry.previous;
      delete entry.previous;
      return;
    default: throw new SkillImportError('Unknown skill action.');
  }
}

function route(action: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await action(req));
    } catch (error) {
      if (error instanceof SkillConflict) res.status(409).json({error: error.message});
      else if (error instanceof SkillImportError) res.status(400).json({error: error.message});
      else res.status(500).json({error: 'Cue could not read or save the skill library.'});
    }
  };
}

export function registerSkillLibrary(app: Express) {
  const reviews = new Map<string, Review>();
  const endpoint = '/api/desktop/skills';
  app.get(endpoint, route(installedSkills));
  async function preview(read: () => Promise<SkillPackage>) {
    const versions = new Map((await load()).map(({current}) => [current.id, current.version]));
    const skill = await read();
    const now = Date.now();
    for (const [token, review] of reviews) {
      if (review.expires <= now || reviews.size >= 16) reviews.delete(token);
    }
    const token = randomUUID();
    reviews.set(token, {skill, base: versions.get(skill.id), expires: now + 5 * 60_000});
    return {token, skill};
  }
  app.post(endpoint + '/preview', route(req => preview(() => importSkill(req.body))));
  app.post(endpoint + '/previous',route(async req=>{
    const {id,version} = req.body ?? {};
    const entry = (await load()).find(e=>e.current.id===id);
    if (!entry?.previous || entry.current.version!==version) throw new SkillConflict('This skill changed. Review it again.');
    return entry.previous;
  }));
  app.post(endpoint, route(async req => {
    const {action, token, replace, id} = req.body ?? {};
    if (action === 'install') {
      // Burn before any await. Only the exact previewed bytes can be installed,
      // even if the branch has moved or the client sends other instructions.
      const review = reviews.get(token);
      reviews.delete(token);
      if (!review || review.expires <= Date.now()) throw new SkillConflict('Preview this skill again before installing.');
      if (Object.keys(req.body).some(key => !['action', 'token', 'replace'].includes(key))) {
        throw new SkillImportError('Install only the reviewed skill.');
      }
      return change(entries => install(entries, review, replace));
    }
    const {version,previous} = req.body ?? {};
    if (typeof id !== 'string' || typeof action !== 'string' ||
        Object.keys(req.body).some(key=>!['action','id','version','previous'].includes(key)) ||
        previous!==undefined && action!=='rollback') {
      throw new SkillImportError('Choose an installed skill and action.');
    }
    return change(entries => manage(entries,action,id,version,previous));
  }));
  return preview;
}
