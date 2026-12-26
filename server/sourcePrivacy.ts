import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  foldSourceName, protectedSource, sourceKey, sourcePrivacyProblem, SourcePrivacyError, sourceRulesForEdit, validSourceRule, type SourceRule,
} from '../shared/sourcePrivacy.ts';
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {DESKTOP, mediaOwner, projectPath} from './paths.ts';

export {SourcePrivacyError};
const FILE = '.studio/protection.json';
type Link = [from: string, to: string, proof?: 'identical'];
type Change = {rules: SourceRule[]; links: Link[]};
type Ledger = Change & {version: 1; owner: string};
type Recovery = {recover: string[]; found: Map<string, SourceRule>};
type Pending = Change | Recovery;
type Action<T> = (rules: SourceRule[], knownCopies: ReadonlyMap<string, string>) => T | Promise<T>;
type ProjectPrivacy = {
  tail: Promise<void>;
  pending: Pending[];
  checksum?: string;
};

const projects = new Map<string, ProjectPrivacy>();
const listeners = new Set<(owner: string) => void>();

// Stop live transfers before a new mask reaches disk. A failed write also leaves
// the protection pending. Observers must not wait on this same project's lock.
export function onProtectionChange(listener: (owner: string) => void): () => void {
  listeners.add(listener);
  return () => {listeners.delete(listener);};
}
const unavailable = 'Cue can’t verify this project’s privacy protections. Check the project files and available disk space, then try again.';
const digest = (data: Ledger): string => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';
const ruleKey = ({src, width, height, zoom, box}: SourceRule): string => JSON.stringify({src, width, height, zoom, box});

function validLink(link: Link): boolean {
  return Array.isArray(link) && !!sourceKey(link[0]) && !!sourceKey(link[1]) && (link.length === 2 ||
    (link.length === 3 && link[2] === 'identical' && link[0].startsWith('raw/') && link[1].startsWith('raw/')));
}

async function readLedger(owner: string, project: ProjectPrivacy): Promise<Ledger> {
  const file = projectPath(owner, FILE);
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (missing(error) && !project.checksum) return {version: 1, owner, rules: [], links: []};
    throw error;
  }
  const {checksum, ...data} = JSON.parse(text) as Ledger & {checksum: string};
  if (data.version !== 1 || data.owner !== owner || !Array.isArray(data.rules) || !data.rules.every(validSourceRule)
    || !Array.isArray(data.links) || !data.links.every(validLink)
    || digest(data) !== checksum || (project.checksum && project.checksum !== checksum)) throw new SourcePrivacyError(unavailable);
  project.checksum = checksum;
  return data;
}

async function writeLedger(data: Ledger, project: ProjectPrivacy): Promise<void> {
  const checksum = digest(data);
  if (checksum === project.checksum) return;
  if (data.rules.length) for (const notify of listeners) notify(data.owner);
  const file = projectPath(data.owner, FILE);
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temp = projectPath(data.owner, FILE + '.' + randomUUID() + '.tmp');
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify({...data, checksum}));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, projectPath(data.owner, FILE));
    project.checksum = checksum;
  } finally {
    await fs.rm(temp, {force: true});
  }
}

// Same-stem files share protection. Only a chain of verified imports can establish that two
// different originals are interchangeable for copying a mask.
function aliasGraph(keyOf: (src: string) => string) {
  const graph = new Map<string, Set<string>>();
  function connect(a: string, b: string): void {
    for (const [src, alias] of [[a, b], [b, a]]) {
      const key = keyOf(src);
      const paths = graph.get(key) ?? new Set<string>();
      paths.add(alias);
      graph.set(key, paths);
    }
  }
  function aliasesOf(src: string): string[] {
    const aliases = new Set([src]);
    for (const name of aliases) {
      for (const alias of graph.get(keyOf(name)) ?? []) aliases.add(alias);
    }
    aliases.delete(src);
    return [...aliases].sort();
  }
  return {connect, aliasesOf};
}

// Relinks are bidirectional and can precede the first mask. Include both spellings of names a Mac
// filesystem can decompose. The by-source filename uses the original leaf, including its extension.
async function expandAliases(data: Ledger): Promise<Map<string, string>> {
  const knownCopies = new Map<string, string>();
  if (!data.rules.length) return knownCopies;
  const {connect, aliasesOf} = aliasGraph(sourceKey);
  const verified = aliasGraph(foldSourceName);
  const originals = new Set<string>();
  for (const [a, b, proof] of data.links) {
    connect(a, b);
    if (proof === 'identical') verified.connect(a, b);
    originals.add(a).add(b);
  }
  for (const rule of data.rules) {
    originals.add(rule.src);
    for (const alias of rule.aliases) connect(rule.src, alias);
  }
  const raw = projectPath(data.owner, 'raw');
  try {
    for (const leaf of await fs.readdir(raw)) originals.add('raw/' + leaf);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  for (const src of originals) {
    if (!/^raw\//i.test(src) || !sourceKey(src)) continue;
    const leaf = path.basename(src);
    for (const name of new Set([leaf, leaf.normalize('NFC'), leaf.normalize('NFD')])) {
      const hash = createHash('sha1').update(name).digest('hex');
      knownCopies.set('copy:' + hash, src);
      connect(src, 'proxies/by-source/' + hash + '.mp4');
    }
  }
  for (const rule of data.rules) {
    rule.aliases = aliasesOf(rule.src);
    if (sourceKey(rule.src).startsWith('copy:') && !rule.aliases.some(src => /^raw\//i.test(src))) {
      throw new SourcePrivacyError(unavailable);
    }
    const identical = verified.aliasesOf(rule.src);
    if (identical.length) rule.identical = identical;
    else delete rule.identical;
  }
  return knownCopies;
}

async function merge(data: Ledger, pending: Pending[]): Promise<void> {
  const rules = new Set(data.rules.map(ruleKey));
  const links = new Set(data.links.map(link => JSON.stringify(link)));
  for (const item of pending) {
    const change = 'recover' in item ? await recover(item) : item;
    for (const rule of change.rules) {
      const id = ruleKey(rule);
      if (rules.has(id)) continue;
      rules.add(id);
      data.rules.push(rule);
    }
    for (const link of change.links) {
      const id = JSON.stringify(link);
      if (links.has(id)) continue;
      links.add(id);
      data.links.push(link);
    }
  }
}

// A save can arrive while a final check is reading from disk. Include every pending change before
// invoking the callback, with no await between the last check and the start of publication. A failed
// write leaves its change pending. The next check must persist it too or continue blocking.
async function transact<T>(owner: string, project: ProjectPrivacy, action: Action<T>): Promise<T> {
  let data: Ledger;
  let knownCopies: Map<string, string>;
  try {
    data = await readLedger(owner, project);
    do {
      const pending = project.pending.slice();
      if (pending.length) await merge(data, pending);
      knownCopies = await expandAliases(data);
      if (pending.length && (data.rules.length || data.links.length)) await writeLedger(data, project);
      project.pending.splice(0, pending.length);
    } while (project.pending.length);
  } catch (error) {
    if (error instanceof SourcePrivacyError) throw error;
    throw new SourcePrivacyError(unavailable, {cause: error});
  }
  return action(data.rules, knownCopies);
}

// Desktop has one library writer. Hold this project alone through the atomic publish callback.
// Never hold a lock for rendering, encoding, or a user decision.
function serialized<T>(id: string, action: Action<T>, change?: Pending): Promise<T> {
  const owner = mediaOwner(id);
  const project = projects.get(owner) ?? {tail: Promise.resolve(), pending: []};
  projects.set(owner, project);
  if (change && ('recover' in change || change.rules.length || change.links.length)) project.pending.push(change);
  const result = project.tail.then(() => transact(owner, project, action));
  project.tail = result.then(() => {}, () => {});
  return result;
}

export async function sourcePrivacyRules(id: string): Promise<SourceRule[]> {
  return DESKTOP ? serialized(id, rules => rules) : [];
}

export async function protectedSourceFor(id: string): Promise<(src: unknown) => boolean> {
  if (!DESKTOP) return () => false;
  const owner = mediaOwner(id);
  return serialized(id, (rules, knownCopies) => {
    const project = projects.get(owner);
    const checksum = project?.checksum;
    const hidden = protectedSource(rules, knownCopies);
    return (src: unknown): boolean => {
      // An asynchronous thumbnail or outgoing still may finish after this snapshot was taken.
      if (!project || project.pending.length || project.checksum !== checksum) return true;
      if (typeof src !== 'string' || hidden(src)) return true;
      try {
        if (mediaOwner(id) !== owner) return true;
        projectPath(owner, src);
        const original = knownCopies.get(sourceKey(src));
        if (original) projectPath(owner, original);
        return false;
      } catch {
        return true;
      }
    };
  });
}

function recordingPath(owner: string, src: string): void {
  if (!sourceKey(src)) throw new SourcePrivacyError(unavailable);
  projectPath(owner, src);
}

function rulesFor(owner: string, edit: EditDoc): SourceRule[] {
  const rules = sourceRulesForEdit(edit);
  for (const src of new Set(edit.clips.map(clip => clip.src))) recordingPath(owner, src);
  return rules;
}

export async function registerSourcePrivacy(id: string, edit: EditDoc): Promise<SourceRule[]> {
  if (!DESKTOP) return [];
  const rules = rulesFor(mediaOwner(id), edit);
  return serialized(id, current => current, {rules, links: []});
}

export async function registerSourceAlias(id: string, oldSrc: string, newSrc: string, options: {identical?: boolean} = {}): Promise<void> {
  if (!DESKTOP) return;
  const owner = mediaOwner(id);
  recordingPath(owner, oldSrc);
  recordingPath(owner, newSrc);
  const link: Link = options.identical === true ? [oldSrc, newSrc, 'identical'] : [oldSrc, newSrc];
  if (!validLink(link)) throw new SourcePrivacyError(unavailable);
  await serialized(id, () => {}, {rules: [], links: [link]});
}

export async function publishWithSourcePrivacy<T>(
  id: string, edit: EditDoc, publish: () => Promise<T> | T, frame?: number,
): Promise<T> {
  if (!DESKTOP) return publish();
  return serialized(id, rules => {
    const problem = sourcePrivacyProblem(edit, rules, frame);
    if (problem) throw new SourcePrivacyError(problem);
    for (const src of new Set(edit.clips.map(clip => clip.src))) recordingPath(mediaOwner(id), src);
    return publish();
  });
}

export async function assertSourcePrivacy(id: string, edit: EditDoc, frame?: number): Promise<void> {
  await publishWithSourcePrivacy(id, edit, () => {}, frame);
}

export async function publishPoster(id: string, src: string, publish: () => Promise<void>): Promise<boolean> {
  if (!DESKTOP) {
    await publish();
    return true;
  }
  return serialized(id, async (rules, knownCopies) => {
    if (protectedSource(rules, knownCopies)(src)) return false;
    await publish();
    return true;
  });
}

async function retainedRules(id: string, found: Map<string, SourceRule>): Promise<void> {
  const owner = mediaOwner(id);
  async function read(rel: string, kept = false): Promise<void> {
    const saved = JSON.parse(await fs.readFile(projectPath(id, rel), 'utf8'));
    const input = kept ? saved.edit : saved;
    const {edit} = normalizeEdit(input);
    if (edit.clips.length !== input.clips.length) throw new SourcePrivacyError(unavailable);
    for (const rule of rulesFor(owner, edit)) found.set(ruleKey(rule), rule);
  }
  try {
    await read('edit.json');
  } catch (error) {
    if (!missing(error)) throw error;
  }
  for (const [directory, name] of [['history', /^edit-\d{13}\.json$/], ['kept', /^cut-\d{13}\.json$/]] as const) {
    const rel = '.studio/' + directory;
    let names: string[];
    try {
      names = await fs.readdir(projectPath(id, rel));
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    for (const file of names.sort()) if (name.test(file)) await read(rel + '/' + file, directory === 'kept');
  }
}

async function recover({recover: ids, found}: Recovery): Promise<Change> {
  try {
    // A retry after disk failure may no longer find an automatic version that has since been pruned.
    for (const id of ids) await retainedRules(id, found);
    return {rules: [...found.values()], links: []};
  } catch (error) {
    throw new SourcePrivacyError('Cue can’t verify the privacy masks in saved cuts. Check this project’s files and reopen Cue.', {cause: error});
  }
}

// After membership validation, before serving requests. All versions that still exist count, even
// beyond the history UI's limit. Never rewrite a saved edit, and never drop rules for pruned cuts.
export async function initializeSourcePrivacy(videoIds: readonly string[]): Promise<void> {
  if (!DESKTOP) return;
  const byOwner = new Map<string, string[]>();
  for (const id of videoIds) {
    const owner = mediaOwner(id);
    const ids = byOwner.get(owner) ?? [];
    ids.push(id);
    byOwner.set(owner, ids);
  }
  await Promise.all([...byOwner].map(([owner, ids]) => serialized(owner, () => {}, {recover: ids, found: new Map()})));
}
