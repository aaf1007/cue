import {recordingSources} from '../shared/visuals.ts';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  foldSourceName, protectedSource, sourceKey, sourcePrivacyProblem, SourcePrivacyError, sourceRulesForEdit, validSourceRule, type SourceRule,
} from '../shared/sourcePrivacy.ts';
import {normalizeEdit} from '../shared/texts.ts';
import type {MaskCorrection, MaskShape} from '../shared/maskCorrections.ts';
import type {Clip, EditDoc} from '../shared/types.ts';
import {DESKTOP, mediaOwner, projectPath} from './paths.ts';

export {SourcePrivacyError};
const FILE = '.studio/protection.json';
type Link = [from: string, to: string, proof?: 'identical'];
type Claim = {rule: SourceRule; origin: string; history?: string};
type Change = {claims: Claim[]; links: Link[]};
type Ledger = {
  version: 2;
  owner: string;
  rules: SourceRule[];
  links: Link[];
  origins: Record<string, string[]>;
  retired: string[];
};
type Recovery = {recover: readonly string[]; found: Map<string, Claim>};
type Pending = Change | Recovery;
type Action<T> = (rules: SourceRule[], knownCopies: ReadonlyMap<string, string>, ledger: Ledger, project: ProjectPrivacy) => T | Promise<T>;
type ProjectPrivacy = {
  tail: Promise<void>;
  pending: Pending[];
  checksum?: string;
  revision: number;
  generation: number;
  correctionGeneration: number;
};

const projects = new Map<string, ProjectPrivacy>();
export function protectionGeneration(id: string): number {
  return projects.get(mediaOwner(id))?.generation ?? 0;
}

export function maskCorrectionGeneration(id: string): number {
  return projects.get(mediaOwner(id))?.correctionGeneration ?? 0;
}

// Even if a correction removes the last mark, the creator needs to review
// the changed protection before an older render can leave Cue.
export function guardMaskCorrections(id: string): () => void {
  if (!DESKTOP) return () => {};
  const generation = maskCorrectionGeneration(id);
  return () => {
    if (maskCorrectionGeneration(id) !== generation) {
      throw new SourcePrivacyError('Privacy masks changed. Review the cut and export again.');
    }
  };
}

const listeners = new Set<(owner: string) => void>();

// Stop live transfers before a new mask reaches disk. A failed write also leaves
// the protection pending. Observers must not wait on this same project's lock.
export function onProtectionChange(listener: (owner: string) => void): () => void {
  listeners.add(listener);
  return () => {listeners.delete(listener);};
}
const unavailable = 'Cue can’t verify this project’s privacy protections. Check the project files and available disk space, then try again.';
const digest = (data: unknown): string => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';
// Omit the historical Fill default to keep pre-Fit rule IDs and correction receipts valid.
const ruleKey = ({src, width, height, fit, zoom, box}: SourceRule): string =>
  digest({src, width, height, ...(fit === 'fit' && {fit}), zoom, box});
const UNKNOWN = 'unknown';
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// A clip id alone can be reused after deletion or a split. A different source, trim or playback
// rate is a different shot. Zoom and mask geometry are the parts the creator can correct.
function shotKey(id: string, edit: EditDoc, clip: Clip): string {
  return digest([id, clip.id, clip.src, clip.in, clip.out, clip.speed ?? 1, edit.fps]);
}

function validOrigins(data: Ledger): boolean {
  if (!data.origins || typeof data.origins !== 'object' || Array.isArray(data.origins)
    || !Array.isArray(data.retired) || !data.retired.every(isHash)) return false;
  const keys = new Set(data.rules.map(ruleKey));
  return keys.size === data.rules.length && keys.size === Object.keys(data.origins).length && data.rules.every(rule => {
    const origins = data.origins[ruleKey(rule)];
    return Array.isArray(origins) && origins.length && origins.every(origin => origin === UNKNOWN || isHash(origin));
  });
}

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
    if (missing(error) && !project.checksum) return {version: 2, owner, rules: [], links: [], origins: {}, retired: []};
    throw error;
  }
  const {checksum, ...data} = JSON.parse(text) as (Ledger | {version: 1; owner: string; rules: SourceRule[]; links: Link[]}) & {checksum: string};
  if (data.owner !== owner || !Array.isArray(data.rules) || !data.rules.every(validSourceRule)
    || !Array.isArray(data.links) || !data.links.every(validLink)
    || digest(data) !== checksum || (project.checksum && project.checksum !== checksum)) throw new SourcePrivacyError(unavailable);
  if (data.version === 1) {
    // Even an identical rule in a known video cannot prove that no other video required it.
    project.checksum = checksum;
    const origins = Object.fromEntries(data.rules.map(rule => [ruleKey(rule), [UNKNOWN]]));
    return {version: 2, owner, rules: data.rules, links: data.links, origins, retired: []};
  }
  if (data.version !== 2 || !validOrigins(data)) throw new SourcePrivacyError(unavailable);
  project.checksum = checksum;
  return data;
}

async function writeLedger(data: Ledger, project: ProjectPrivacy, changed: boolean, beforeCorrection?: () => void): Promise<void> {
  const checksum = digest(data);
  if (checksum === project.checksum) return;
  if (changed) {
    project.generation++;
    if (beforeCorrection) project.correctionGeneration++;
    for (const notify of listeners) notify(data.owner);
  }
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
    if (beforeCorrection) {
      // A replaced or damaged ledger must never be overwritten by the weaker snapshot.
      await readLedger(data.owner, project);
      beforeCorrection();
    }
    await fs.rename(temp, projectPath(data.owner, FILE));
    project.checksum = checksum;
    project.revision++;
  } finally {
    await fs.rm(temp, {force: true}).catch(() => {});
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
  const retired = new Set(data.retired);
  const links = new Set(data.links.map(link => JSON.stringify(link)));
  for (const item of pending) {
    const change = 'recover' in item ? await recover(item) : item;
    for (const {rule, origin, history} of change.claims) {
      if (history && retired.has(history)) continue;
      const key = ruleKey(rule);
      const origins = data.origins[key] ??= [];
      if (!origins.length) data.rules.push(rule);
      if (!origins.includes(origin)) origins.push(origin);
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
      const previous = JSON.stringify(data.rules);
      const pending = project.pending.slice();
      if (pending.length) await merge(data, pending);
      knownCopies = await expandAliases(data);
      const changed = previous !== JSON.stringify(data.rules);
      if (changed || (pending.length && (data.rules.length || data.links.length))) await writeLedger(data, project, changed);
      project.pending.splice(0, pending.length);
    } while (project.pending.length);
  } catch (error) {
    if (error instanceof SourcePrivacyError) throw error;
    throw new SourcePrivacyError(unavailable, {cause: error});
  }
  return action(data.rules, knownCopies, data, project);
}

// Desktop has one library writer. Hold this project alone through the atomic publish callback.
// Never hold a lock for rendering, encoding, or a user decision.
function serialized<T>(id: string, action: Action<T>, change?: Pending): Promise<T> {
  const owner = mediaOwner(id);
  const project = projects.get(owner) ?? {tail: Promise.resolve(), pending: [], revision: 0, generation: 0, correctionGeneration: 0};
  projects.set(owner, project);
  if (change && ('recover' in change || change.claims.length || change.links.length)) project.pending.push(change);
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
    const generation = project?.generation;
    const hidden = protectedSource(rules, knownCopies);
    return (src: unknown): boolean => {
      // An asynchronous thumbnail or outgoing still may finish after this snapshot was taken.
      if (!project || project.pending.length || project.generation !== generation) return true;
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

function claimsFor(id: string, edit: EditDoc, {historyFile, unverified}: {historyFile?: string; unverified?: boolean} = {}): Claim[] {
  const owner = mediaOwner(id);
  const rules = sourceRulesForEdit(edit);
  for (const src of recordingSources(edit)) recordingPath(owner, src);
  if (!rules.length) return [];
  const unique = new Set(edit.clips.map(clip => clip.id)).size === edit.clips.length;
  return edit.clips.flatMap(clip => {
    if (!clip.blur?.length) return [];
    const origin = !unverified && unique && typeof clip.id === 'string' && clip.id ? shotKey(id, edit, clip) : UNKNOWN;
    return sourceRulesForEdit({...edit, clips: [clip]}).map(rule => ({
      rule, origin, history: historyFile && digest([historyFile, origin, ruleKey(rule)]),
    }));
  });
}

export async function registerSourcePrivacy(id: string, edit: EditDoc, options: {unverified?: boolean} = {}): Promise<SourceRule[]> {
  if (!DESKTOP) return [];
  return serialized(id, current => current, {claims: claimsFor(id, edit, options), links: []});
}

export async function registerSourceAlias(id: string, oldSrc: string, newSrc: string, options: {identical?: boolean} = {}): Promise<void> {
  if (!DESKTOP) return;
  const owner = mediaOwner(id);
  recordingPath(owner, oldSrc);
  recordingPath(owner, newSrc);
  const link: Link = options.identical === true ? [oldSrc, newSrc, 'identical'] : [oldSrc, newSrc];
  if (!validLink(link)) throw new SourcePrivacyError(unavailable);
  await serialized(id, () => {}, {claims: [], links: [link]});
}

export async function publishWithSourcePrivacy<T>(
  id: string, edit: EditDoc, publish: () => Promise<T> | T, frame?: number,
): Promise<T> {
  if (!DESKTOP) return publish();
  return serialized(id, rules => {
    const problem = sourcePrivacyProblem(edit, rules, frame);
    if (problem) throw new SourcePrivacyError(problem);
    for (const src of recordingSources(edit)) recordingPath(mediaOwner(id), src);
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

async function retainedRules(id: string, found: Map<string, Claim>): Promise<void> {
  async function read(rel: string, kept = false): Promise<void> {
    const text = await fs.readFile(projectPath(id, rel), 'utf8');
    const saved = JSON.parse(text);
    const input = kept ? saved.edit : saved;
    const {edit, warnings} = normalizeEdit(input);
    if (edit.clips.length !== input.clips.length) throw new SourcePrivacyError(unavailable);
    const historyFile = rel === 'edit.json' ? undefined : digest([id, rel, text]);
    // A repaired clip id (even 1 becoming "1") isn't proof of the originating shot.
    const unverified = warnings.length > 0 || input.version !== 2 || edit.clips.some((clip, i) => clip.id !== input.clips[i].id);
    for (const claim of claimsFor(id, edit, {historyFile, unverified})) {
      found.set(claim.history ?? digest([claim.origin, ruleKey(claim.rule)]), claim);
    }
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
    return {claims: [...found.values()], links: []};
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

type Proposal = Omit<MaskCorrection, 'token'>;
type Release = {origin: string; obsolete: Set<string>; remaining: SourceRule[]; history: string[]};
type Decision<T> = {result: T; confirmed?: Proposal};

// The change notification can make an open editor read its saved cut again immediately.
// A claim is redundant only if that same owner will still hold it after the correction.
function repeatsRetainedClaims(data: Ledger, pending: Pending): boolean {
  if ('recover' in pending || pending.links.length) return false;
  return pending.claims.every(({rule, origin}) => data.origins[ruleKey(rule)]?.includes(origin));
}

const shape = ({width, height, fit, zoom, box}: SourceRule): MaskShape => ({width, height, ...(fit && {fit}), zoom, box});

// The caller holds the project writer. Re-scan first so even an identical mark in an as-yet
// unseen sibling or named cut is counted. No waiting for a human inside either lock.
export async function withMaskCorrections<T>(options: {
  id: string;
  edit: EditDoc;
  videos: readonly string[];
  checkCurrent: () => void;
  decide: (proposals: Proposal[], fingerprint: string) => Decision<T>;
}): Promise<T> {
  const {id, edit, videos, checkCurrent, decide} = options;
  const owner = mediaOwner(id);
  if (!DESKTOP || !videos.includes(id) || videos.some(video => mediaOwner(video) !== owner)) throw new SourcePrivacyError(unavailable);
  const scan: Recovery = {recover: videos, found: new Map()};
  return serialized(id, async (rules, copies, data, project) => {
    checkCurrent();
    const candidates = new Map<Proposal, Release>();
    const releases = new Map<string, Release>();
    for (const [index, clip] of edit.clips.entries()) {
      const origin = shotKey(id, edit, clip);
      const current = sourceRulesForEdit({...edit, clips: [clip]});
      const keep = new Set(current.map(ruleKey));
      const previous = rules.filter(rule => {
        if (rule.src !== clip.src) return false;
        const key = ruleKey(rule);
        const owners = data.origins[key];
        return !keep.has(key) && owners.includes(origin) && !owners.includes(UNKNOWN);
      });
      if (!previous.length) continue;
      const obsolete = new Set(previous.map(ruleKey));
      const remaining = rules.filter(rule => !obsolete.has(ruleKey(rule)) || data.origins[ruleKey(rule)].length > 1);
      const release: Release = {origin, obsolete, remaining, history: []};
      releases.set(origin, release);
      candidates.set({
        shot: index + 1, previous: previous.map(shape), current: current.map(shape),
        stillProtected: protectedSource(remaining, copies)(clip.src),
        remainingProblem: sourcePrivacyProblem(edit, remaining),
      }, release);
    }
    // Bind the exact historical claims we could retire. The watcher's delayed archive of
    // the current shape adds no release, whereas a new copy of an old mask needs consent.
    for (const claim of scan.found.values()) {
      const release = releases.get(claim.origin);
      if (claim.history && release?.obsolete.has(ruleKey(claim.rule))) release.history.push(claim.history);
    }
    const history = [...releases.values()].flatMap(release => release.history).sort();
    const fingerprint = digest([data, project.revision, project.generation, history]);
    const {result, confirmed} = decide([...candidates.keys()], fingerprint);
    if (!confirmed) return result;
    const candidate = candidates.get(confirmed);
    if (!candidate) throw new SourcePrivacyError(unavailable);
    const {origin, obsolete, remaining} = candidate;
    for (const key of obsolete) {
      data.origins[key] = data.origins[key].filter(other => other !== origin);
      if (!data.origins[key].length) delete data.origins[key];
    }
    // A receipt applies only to a specific shot, rule and unchanged historical file. A restore
    // to edit.json, a new save or a different video always makes its own claim again.
    data.retired = [...new Set([...data.retired, ...candidate.history])];
    data.rules = remaining;
    try {
      // Never enqueue weakening as a pending change. A failed commit must not be retried by a reader.
      await writeLedger(data, project, remaining.length !== rules.length, () => {
        if (!project.pending.every(change => repeatsRetainedClaims(data, change))) throw new SourcePrivacyError(unavailable);
        checkCurrent();
      });
    } catch (error) {
      if (error instanceof SourcePrivacyError) throw error;
      throw new SourcePrivacyError(unavailable, {cause: error});
    }
    return result;
  }, scan);
}
