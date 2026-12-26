import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {constants, type BigIntStats} from 'node:fs';
import fs, {type FileHandle} from 'node:fs/promises';
import path from 'node:path';
import type {ImportRecovery} from '../shared/desktopMigration.ts';
import {STATE, VIDEOS} from './paths.ts';

// An import copies footage into a hidden stage in the library, then renames the whole stage into place. Its journal
// is private to Cue, outside the library. It names each folder and file before Cue creates it, so that after a
// crash only a copy whose every item is proven to be Cue's, and unchanged since, is ever removed.
const JOURNALS = path.join(STATE, 'imports');
const MARKER = '.importing';
const MANIFEST = '.studio/library.json';
const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const stageName = /^\.import-[a-zA-Z0-9]+$/;
const importId = new RegExp(`^import-${uuid}$`);

// While a copy is written its size and times keep changing. Every write follows a recorded time by at most BEAT, so a
// change made much later than the last one isn't Cue's.
const BEAT = 1000;
const GRACE = 10_000;

type Identity = {ino: string; birth: string};
type Header = {version: 1; stage: string; id: string; pid: number; library: Identity};
type Stamp = {ino: string; size: string; mtime: string; ctime: string};
type Item =
  | {path: string; kind: 'folder'; made?: Identity}
  | {path: string; kind: 'writing'; at: number; size: string; ino?: string}
  | {path: string; kind: 'file'; stamp: Stamp};
type Found = {path: string; stat: BigIntStats};

const active = new Set<string>(); // journals of imports running in this process

const identityOf = ({ino, birthtimeNs}: BigIntStats): Identity => ({ino: String(ino), birth: String(birthtimeNs)});
const isSame = (a: Identity | undefined, stat: BigIntStats): boolean => a?.ino === String(stat.ino) && a.birth === String(stat.birthtimeNs);
const stampOf = ({ino, size, mtimeNs, ctimeNs}: BigIntStats): Stamp =>
  ({ino: String(ino), size: String(size), mtime: String(mtimeNs), ctime: String(ctimeNs)});
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const inspect = (file: string): Promise<BigIntStats> => fs.lstat(file, {bigint: true});

async function inspectOptional(file: string): Promise<BigIntStats | null> {
  try {
    return await inspect(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function syncFolder(folder: string): Promise<void> {
  const handle = await fs.open(folder, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export class ImportJournal {
  readonly id: string;
  readonly stage: string;
  private readonly file: string;
  private readonly handle: FileHandle;
  private chain = '';

  private constructor(id: string, stage: string, file: string, handle: FileHandle) {
    this.id = id;
    this.stage = stage;
    this.file = file;
    this.handle = handle;
  }

  // The journal reaches the disk before the stage exists.
  static async begin(): Promise<ImportJournal> {
    await fs.mkdir(JOURNALS, {recursive: true, mode: 0o700});
    if (!(await inspect(JOURNALS)).isDirectory()) throw new Error('Import records unavailable.');
    await fs.chmod(JOURNALS, 0o700);
    const id = 'import-' + randomUUID();
    const stage = '.import-' + randomBytes(8).toString('hex');
    const file = path.join(JOURNALS, id + '.log');
    const journal = new ImportJournal(id, path.join(VIDEOS, stage), file, await fs.open(file, 'ax', 0o600));
    active.add(id);
    try {
      await journal.record({version: 1, stage, id, pid: process.pid, library: identityOf(await inspect(VIDEOS))});
      await syncFolder(JOURNALS);
      await journal.folder('');
    } catch (error) {
      await journal.finish();
      throw error;
    }
    return journal;
  }

  // Each line's hash covers the ones before it, so reading stops at the first line that was torn or altered.
  // Each also reaches the disk before Cue goes on, or a power cut could keep the copy and lose the proof.
  private async record(line: Header | Item): Promise<void> {
    const text = JSON.stringify(line);
    const next = sha256(this.chain + text);
    // A failed append leaves the previous complete line as the proof for cleanup.
    await this.handle.appendFile(next + ' ' + text + '\n');
    this.chain = next;
    await this.handle.sync();
  }

  async folder(relative: string): Promise<void> {
    const folder = path.join(this.stage, relative);
    await this.record({path: relative, kind: 'folder'});
    await fs.mkdir(folder, {mode: 0o700});
    await this.record({path: relative, kind: 'folder', made: identityOf(await inspect(folder))});
  }

  // Creates a file with these bytes and modification time, and returns what it is once written.
  async write(relative: string, {size, time, chunks}: {
    size: bigint; time: number; chunks: AsyncIterable<Buffer> | Iterable<Buffer>;
  }): Promise<BigIntStats> {
    const file = path.join(this.stage, relative);
    const writing = (ino?: string): Item => ({path: relative, kind: 'writing', at: Date.now(), size: String(size), ...(ino ? {ino} : {})});
    await this.record(writing());
    const handle = await fs.open(file, 'wx', 0o600);
    try {
      const ino = String((await handle.stat({bigint: true})).ino);
      await this.record(writing(ino));
      let last = Date.now();
      const beat = async (): Promise<void> => {
        if (Date.now() - last < BEAT) return;
        await this.record(writing(ino));
        last = Date.now();
      };
      for await (const chunk of chunks) {
        await beat();
        await handle.writeFile(chunk);
      }
      // The original can be deleted once the import is done, so its copy must be on the disk by then.
      await handle.sync();
      await beat();
      await fs.utimes(file, time, time);
      const stat = await handle.stat({bigint: true});
      await this.record({path: relative, kind: 'file', stamp: stampOf(stat)});
      return stat;
    } finally {
      await handle.close();
    }
  }

  // A failed copy can already contain other people's work. Use the same ownership checks as crash recovery.
  async discardStage(): Promise<void> {
    const library = await inspect(VIDEOS);
    const journal = await readJournal(this.file);
    requireOurs(journal && journal.header.id === this.id && journal.header.stage === path.basename(this.stage)
      && isSame(journal.header.library, library) && journal.chain === this.chain, '', altered);
    const found = await provenContents(this.stage, journal, library.dev);
    await removeProven(this.stage, found);
  }

  // Called once the import has succeeded or was undone. If its folder is still unfinished, the journal stays for the next launch.
  async finish(): Promise<void> {
    try {
      await this.handle.close();
      const folder = path.join(VIDEOS, this.id);
      if (await inspectOptional(this.stage) || await inspectOptional(path.join(folder, MARKER))) return;
      // A power cut must not bring the marker back after the proof that the import was finished is gone.
      if (await inspectOptional(folder)) await syncFolder(folder);
      await syncFolder(VIDEOS);
      await fs.unlink(this.file);
    } catch {
      // The next launch reads the journal again.
    } finally {
      active.delete(this.id);
    }
  }
}

type Journal = {header: Header; items: Map<string, Item>; chain: string};

// null: nothing in it can be trusted.
async function readJournal(file: string): Promise<Journal | null> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let text: string;
  try {
    const stat = await handle.stat({bigint: true});
    if (!stat.isFile() || stat.nlink !== 1n || stat.mode & 0o077n || stat.uid !== BigInt(process.getuid?.() ?? -1)) return null;
    text = await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
  const lines: unknown[] = [];
  let chain = '';
  for (const line of text.split('\n').slice(0, -1)) {
    const json = line.slice(65);
    chain = sha256(chain + json);
    if (line !== chain + ' ' + json) break;
    lines.push(JSON.parse(json));
  }
  const [header, ...items] = lines as [Header | undefined, ...Item[]];
  if (header?.version !== 1 || !stageName.test(header.stage) || !importId.test(header.id) || path.basename(file) !== header.id + '.log') return null;
  return {header, items: new Map(items.map(item => [item.path, item])), chain};
}

// The journal belongs to this user, so a process that can't be signalled is another user's with the same number.
function isRunning({id, pid}: Header): boolean {
  if (pid === process.pid) return active.has(id);
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

// The manifest and the mask ledger are written after the copy is renamed into place, without the journal. Both carry
// this import's own random id and a checksum. A temporary one can be cut short.
const RECORD = new RegExp(`^\\.studio/(?:library|protection)\\.json(\\.${uuid}(?:\\.tmp)?)?$`);
async function isLibraryRecord(file: string, relative: string, id: string): Promise<boolean> {
  const match = RECORD.exec(relative);
  if (!match) return false;
  const text = await fs.readFile(file, 'utf8');
  if (match[1] && (!text || new RegExp(`^\\{"version":\\d+,(?:"owner":|"project":\\{"id":)"${id}"`).test(text))) return true;
  try {
    const {checksum, ...data} = JSON.parse(text);
    return checksum === sha256(JSON.stringify(data)) && (data.owner ?? data.project?.id) === id;
  } catch {
    return false;
  }
}

class Unrecognized extends Error {}

function requireOurs(condition: unknown, relative: string, problem: string): asserts condition {
  if (!condition) throw new Unrecognized(`${relative ? `“${relative.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '\ufffd')}” in it` : 'it'} ${problem}`);
}

const added = 'isn’t part of the import';
const altered = 'was changed or replaced after Cue made it';

function writtenByImport(item: Item | undefined, stat: BigIntStats): boolean {
  if (item?.kind === 'file') {
    const stamp = stampOf(stat);
    return (Object.keys(stamp) as (keyof Stamp)[]).every(key => stamp[key] === item.stamp[key]);
  }
  if (item?.kind !== 'writing' || stat.ctimeMs > BigInt(item.at + GRACE)) return false;
  return item.ino === undefined ? stat.size === 0n : item.ino === String(stat.ino) && stat.size <= BigInt(item.size);
}

// Every item in the folder, parents first, or Unrecognized for the first one that isn't proven. Changes nothing.
async function provenContents(root: string, {header, items}: Journal, device: bigint): Promise<Found[]> {
  const found: Found[] = [];
  async function visit(relative: string): Promise<void> {
    const file = path.join(root, relative);
    const stat = await inspect(file);
    const item = items.get(relative);
    if (stat.isDirectory() && (item?.kind === 'folder' || !relative)) {
      const made = item?.kind === 'folder' ? item.made : undefined;
      const names = await fs.readdir(file);
      // Cue can stop between creating a folder and recording it. Then it is still empty.
      requireOurs(stat.dev === device && (made ? isSame(made, stat) : !names.length), relative, altered);
      found.push({path: relative, stat});
      for (const name of names) await visit(relative ? relative + '/' + name : name);
      return;
    }
    const isMarker = relative === MARKER && stat.size === 0n;
    requireOurs(item || isMarker || RECORD.test(relative), relative, added);
    requireOurs(stat.isFile() && stat.nlink === 1n && stat.dev === device, relative, altered);
    requireOurs(isMarker || writtenByImport(item, stat) || await isLibraryRecord(file, relative, header.id), relative, altered);
    found.push({path: relative, stat});
  }
  await visit('');
  return found;
}

// Files go one at a time, each checked again, and a folder only once it is empty. If this stops halfway,
// what is left is still proven by the same journal.
async function removeProven(root: string, found: Found[]): Promise<void> {
  for (const {path: relative, stat} of found.toReversed()) {
    const file = path.join(root, relative);
    const now = await inspect(file);
    if (stat.isDirectory()) {
      requireOurs(now.isDirectory() && now.dev === stat.dev && isSame(identityOf(stat), now), relative, altered);
      await fs.rmdir(file);
      continue;
    }
    requireOurs(now.isFile() && now.nlink === 1n && now.dev === stat.dev && JSON.stringify(stampOf(now)) === JSON.stringify(stampOf(stat)), relative, altered);
    await fs.unlink(file);
  }
}

type Outcome = 'removed' | 'finished' | 'closed';

async function recoverImport(file: string, journal: Journal, library: BigIntStats): Promise<Outcome> {
  const {header: {id, stage}, items} = journal;
  const staged = path.join(VIDEOS, stage);
  const placed = path.join(VIDEOS, id);
  const isStaged = !!await inspectOptional(staged);
  const folder = await inspectOptional(placed);
  // Without its marker the import was finished, and the folder is the creator's.
  const marker = folder && await inspectOptional(path.join(placed, MARKER));
  let outcome: Outcome = 'closed';
  if (marker) {
    const root = items.get('');
    requireOurs(!isStaged && folder.isDirectory() && root?.kind === 'folder' && isSame(root.made, folder), '', altered);
    const studio = await inspectOptional(path.join(placed, '.studio'));
    const saved = studio?.isDirectory() ? await inspectOptional(path.join(placed, MANIFEST)) : null;
    if (saved) {
      // Everything was verified and saved before the manifest, so the import may already have been reported
      // as done. Finish it, and never remove it.
      requireOurs(marker.isFile() && marker.nlink === 1n && !marker.size, MARKER, altered);
      requireOurs(saved.isFile() && saved.nlink === 1n && await isLibraryRecord(path.join(placed, MANIFEST), MANIFEST, id), MANIFEST, altered);
      await fs.unlink(path.join(placed, MARKER));
      await syncFolder(placed);
      outcome = 'finished';
    } else {
      // Under the stage's name again, a removal that stops halfway can't be taken for a project.
      await provenContents(placed, journal, library.dev);
      await fs.rename(placed, staged);
    }
  }
  if (await inspectOptional(staged)) {
    await removeProven(staged, await provenContents(staged, journal, library.dev));
    outcome = 'removed';
  }
  await syncFolder(VIDEOS);
  await fs.unlink(file);
  return outcome;
}

async function journals(): Promise<string[]> {
  const folder = await inspectOptional(JOURNALS);
  if (!folder?.isDirectory() || folder.mode & 0o077n) return [];
  return (await fs.readdir(JOURNALS)).filter(name => name.endsWith('.log') && importId.test(name.slice(0, -4))).sort();
}

const untouched = 'Nothing was removed.';
const unproven = `Cue can’t confirm that it made this unfinished import. ${untouched} If you don’t need the folder, move it to the Trash yourself.`;

// Run at launch, before the library is read. Never rejects: whatever can't be proven stays as it is, with a reason.
// Compares names, sizes and times only, since reading the footage could outlast the launch.
export async function recoverInterruptedImports(): Promise<ImportRecovery> {
  const result: ImportRecovery = {removed: [], finished: [], left: []};
  const reported = new Set<string>();
  const leave = (name: string, message: string): void => {
    if (!reported.has(name)) result.left.push({name, message});
    reported.add(name);
  };
  try {
    const library = await inspectOptional(VIDEOS);
    if (!library?.isDirectory()) return result;
    for (const name of await journals()) {
      const file = path.join(JOURNALS, name);
      const journal = await readJournal(file).catch(() => null);
      // Without its journal's first line, or on another library's disk, a folder is reported below as unproven.
      if (!journal || !isSame(journal.header.library, library)) continue;
      const {id, stage} = journal.header;
      const shown = await inspectOptional(path.join(VIDEOS, id)).catch(() => null) ? id : stage;
      if (isRunning(journal.header)) {
        leave(shown, `This import is still running, or the last one hasn’t closed yet. ${untouched} Cue checks again the next time it opens.`);
        continue;
      }
      try {
        const outcome = await recoverImport(file, journal, library);
        if (outcome !== 'closed') result[outcome].push(id);
      } catch (error) {
        leave(shown, error instanceof Unrecognized
          ? `Cue left this unfinished import alone because ${error.message}. Move out anything you want to keep, then move the folder to the Trash.`
          : 'Cue couldn’t finish cleaning up this import. Check the disk and its permissions. Cue tries again the next time it opens.');
      }
    }
    for (const name of await fs.readdir(VIDEOS)) {
      const isUnfinished = stageName.test(name) || importId.test(name) && await inspectOptional(path.join(VIDEOS, name, MARKER)).catch(() => null);
      if (isUnfinished) leave(name, unproven);
    }
  } catch {
    // A library that can't be read has its own message when it opens.
  }
  return result;
}
