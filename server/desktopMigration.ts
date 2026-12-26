import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {constants, createWriteStream, type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {isDeepStrictEqual, promisify} from 'node:util';
import {isPictureSrc} from '../shared/cards.ts';
import type {MigrationResult} from '../shared/desktopMigration.ts';
import {foldSourceName as fold} from '../shared/sourcePrivacy.ts';
import {isStudioSound} from '../shared/sounds.ts';
import {sameLength} from '../shared/soundtrack.ts';
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {registerImportedProject} from './desktopLibrary.ts';
import {exportFiles} from './exports.ts';
import {parseKept} from './keptCuts.ts';
import {VIDEO_EXT} from './media.ts';
import {DESKTOP, REPO, STATE, VIDEOS, isDesktopId, same} from './paths.ts';
import {validate} from './validate.ts';

class MigrationError extends Error {}

function check(condition: unknown, message = 'Choose a browser project folder with its original edit and unlinked files.'): asserts condition {
  if (!condition) throw new MigrationError(message);
}

const desktopMarkers = ['library.json', 'membership.json', 'protection.json'].map(fold);
const changed = 'The project changed during import. Close the browser editor and try again.';
const damaged = 'A saved cut is incomplete or damaged. Check the project in the browser editor.';
const missing = 'A recording or asset is missing or unreadable. Restore the originals and try again.';

function contains(parent: string, child: string): boolean {
  for (let dir = child; ; dir = path.dirname(dir)) {
    if (same(dir, parent)) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

async function sourceRoot(directory: string): Promise<string> {
  check(DESKTOP && path.isAbsolute(directory) && path.resolve(directory) === directory);
  check((await fs.lstat(directory)).isDirectory() && (await fs.lstat(VIDEOS)).isDirectory());
  const root = await fs.realpath(directory);
  check(!isDesktopId(path.basename(root)) && !/^(?:\.import-|import-[a-f0-9-]{36}$)/i.test(path.basename(root)));
  check(!contains(REPO, root) && !contains(STATE, root) && !contains(root, VIDEOS) && !contains(root, STATE));
  return root;
}

type FileStamp = {dev: bigint; ino: bigint; size: bigint; mtime: bigint; ctime: bigint};
type Inventory = Map<string, FileStamp>;

function stamp(stat: BigIntStats): FileStamp {
  check(stat.isFile() && stat.nlink === 1n && stat.size > 0n, missing);
  return {dev: stat.dev, ino: stat.ino, size: stat.size, mtime: stat.mtimeNs, ctime: stat.ctimeNs};
}

// Walk only the browser project's known, flat collections. Never follow a path from JSON.
async function inventory(root: string): Promise<Inventory> {
  const files: Inventory = new Map();
  const names = new Set<string>();
  async function entries(relative: string): Promise<string[]> {
    const dir = path.join(root, relative);
    const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) return [];
    check(stat.isDirectory() && await fs.realpath(dir) === dir);
    const list = (await fs.readdir(dir)).sort();
    for (const name of list) {
      const key = fold(relative + '/' + name);
      check(!names.has(key), 'Two project files have the same name on this Mac.');
      names.add(key);
    }
    return list;
  }
  async function add(relative: string): Promise<void> {
    check(!/[\\\p{Cc}]/u.test(relative));
    const file = path.join(root, relative);
    files.set(relative, stamp(await fs.lstat(file, {bigint: true})));
  }

  const top = await entries('');
  check(top.includes('edit.json') && !top.includes('.importing'));
  await add('edit.json');
  const studio = await entries('.studio');
  check(!studio.some(name => desktopMarkers.includes(fold(name))));
  for (const [dir, pattern] of [['.studio/history', /^edit-\d{13}\.json$/], ['.studio/kept', /^cut-\d{13}\.json$/]] as const) {
    for (const name of await entries(dir)) {
      if (name === '.DS_Store') continue;
      check(pattern.test(name), damaged);
      await add(dir + '/' + name);
    }
  }
  for (const dir of ['raw', 'pictures', 'music', 'sounds', 'out']) {
    const list = await entries(dir);
    for (const name of list) {
      if (name === '.DS_Store') continue;
      const relative = dir + '/' + name;
      const stat = await fs.lstat(path.join(root, relative), {bigint: true});
      check(stat.isFile() && stat.nlink === 1n && !/[\\\p{Cc}]/u.test(name));
      if (name.startsWith('.') || dir === 'out') continue;
      if (dir === 'raw' && VIDEO_EXT.test(name)
        || dir === 'pictures' && isPictureSrc(relative.replace(/\.json$/, '.png'))
        || dir === 'music' && /^[\da-f-]{36}\.(?:mp3|wav|m4a)$/.test(name)
        || dir === 'sounds' && /^[\da-f-]{36}\.flac$/.test(name)) files.set(relative, stamp(stat));
    }
  }
  for (const {file} of await exportFiles(path.join(root, 'out'))) await add(file);
  return files;
}

// The opened handle must still be the inventoried file, even if a parent was swapped for a link.
async function hashFile(file: string, expected: FileStamp, copyTo?: string): Promise<string> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(isDeepStrictEqual(stamp(await handle.stat({bigint: true})), expected), changed);
    const hash = createHash('sha256');
    const stream = handle.createReadStream({autoClose: false});
    if (copyTo) {
      await fs.mkdir(path.dirname(copyTo), {recursive: true, mode: 0o700});
      stream.on('data', chunk => hash.update(chunk));
      await pipeline(stream, createWriteStream(copyTo, {flags: 'wx', mode: 0o600}));
      const time = Number(expected.mtime) / 1e9;
      await fs.utimes(copyTo, time, time);
    } else {
      for await (const chunk of stream) hash.update(chunk);
    }
    check(isDeepStrictEqual(stamp(await handle.stat({bigint: true})), expected), changed);
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

const run = promisify(execFile);
const formats: Record<string, string> = {
  '.mov': 'mov', '.mp4': 'mov', '.m4v': 'mov', '.mkv': 'matroska,webm', '.webm': 'matroska,webm',
  '.mp3': 'mp3', '.m4a': 'mov', '.wav': 'wav', '.flac': 'flac', '.jpg': 'jpeg_pipe', '.png': 'png_pipe',
};

// Browser probe caches describe different inodes and may be stale. Check each local copy directly.
async function probe(file: string, relative: string): Promise<number> {
  const audio = /^(music|sounds)\//.test(relative);
  const {stdout} = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', formats[path.extname(file).toLowerCase()],
    '-select_streams', audio ? 'a:0' : 'v:0', '-show_entries', 'format=duration:stream=duration,width,height,channels',
    '-of', 'json', file,
  ], {timeout: 20000}).catch(() => {throw new MigrationError(missing);});
  const data = JSON.parse(stdout);
  const track = data.streams?.[0];
  const duration = Number(track?.duration) || Number(data.format?.duration);
  check(audio ? track?.channels > 0 : track?.width > 0 && track?.height > 0, missing);
  check(relative.startsWith('pictures/') || Number.isFinite(duration) && duration > 0, missing);
  return duration;
}

function restore(text: string, kept: boolean): EditDoc {
  const saved = JSON.parse(text);
  const input = kept ? saved.edit : saved;
  check(input?.version === 1 || input?.version === 2, damaged);
  const edit = kept ? parseKept(text).edit : normalizeEdit(input).edit;
  validate(edit);
  for (const key of ['clips', 'texts', 'sounds', 'comments'] as const) {
    const items = input[key];
    if (items === undefined && key !== 'clips' && (key !== 'texts' || input.version === 1)) continue;
    check(Array.isArray(items) && items.length === (edit[key]?.length ?? 0), damaged);
    const ids = items.map(item => String(item?.id));
    check(new Set(ids).size === ids.length, damaged);
  }
  check(!input.soundtrack || edit.soundtrack, damaged);
  return edit;
}

function checkAssets(edit: EditDoc, media: Map<string, number>): void {
  for (const clip of edit.clips) {
    const duration = media.get(clip.src);
    check(duration && clip.src.startsWith('raw/') && clip.out <= duration + 1 / edit.fps, missing);
  }
  for (const item of edit.texts) {
    if (item.kind !== 'picture') continue;
    check(item.src && media.has(item.src) && (!item.whole || media.has(item.whole.src)), missing);
  }
  const checkAudio = (src: string, duration?: number): void => {
    const actual = media.get(src);
    check(actual && duration && sameLength(actual, duration), missing);
  };
  if (edit.soundtrack) checkAudio(edit.soundtrack.src, edit.soundtrack.duration);
  for (const sound of edit.sounds ?? []) {
    if (!isStudioSound(sound.src)) checkAudio(sound.src, sound.duration);
  }
}

// Unlike the source folder, a private stage must contain exactly the expected files.
// Never descend into an extra directory or one replaced by a symlink.
async function stageInventory(stage: string, originals: Inventory): Promise<Inventory> {
  const copies: Inventory = new Map();
  const folders = new Set(['']);
  for (const file of originals.keys()) {
    let dir = '';
    for (const part of file.split('/').slice(0, -1)) {
      dir = path.join(dir, part);
      folders.add(dir);
    }
  }
  for (const dir of folders) {
    const folder = path.join(stage, dir);
    check((await fs.lstat(folder)).isDirectory(), changed);
    for (const name of await fs.readdir(folder)) {
      const relative = path.join(dir, name);
      if (folders.has(relative)) continue;
      check(originals.has(relative), changed);
      copies.set(relative, stamp(await fs.lstat(path.join(stage, relative), {bigint: true})));
    }
  }
  check(copies.size === originals.size, changed);
  return copies;
}

async function verify(stage: string, copies: Inventory, digests: Map<string, string>): Promise<Omit<MigrationResult, 'projectId' | 'videoId'>> {
  const media = new Map<string, number>();
  const counts = {media: 0, comments: 0, versions: 0, keptCuts: 0, exports: 0};
  for (const [relative, stat] of copies) {
    const file = path.join(stage, relative);
    check(await hashFile(file, stat) === digests.get(relative), changed);
    if (relative.endsWith('.json')) continue;
    media.set(relative, await probe(file, relative));
    if (relative.startsWith('raw/')) counts.media++;
    if (relative.startsWith('out/')) counts.exports++;
  }
  // Rehearse every restore in memory, leaving the exact original documents on disk.
  for (const relative of copies.keys()) {
    if (!relative.endsWith('.json')) continue;
    const text = await fs.readFile(path.join(stage, relative), 'utf8');
    if (relative.startsWith('pictures/')) {
      const picture = JSON.parse(text);
      if (picture.whole) check(isPictureSrc(picture.whole.src) && media.has(picture.whole.src), missing);
      continue;
    }
    const kept = relative.startsWith('.studio/kept/');
    const edit = restore(text, kept);
    checkAssets(edit, media);
    if (relative === 'edit.json') counts.comments = edit.comments?.length ?? 0;
    else if (kept) counts.keptCuts++;
    else counts.versions++;
  }
  return counts;
}

// Called only with a native folder selection from the main process.
export async function importBrowserProject(directory: string): Promise<MigrationResult> {
  try {
    const root = await sourceRoot(directory);
    const originals = await inventory(root);
    const stage = await fs.mkdtemp(path.join(VIDEOS, '.import-'));
    const created = await fs.lstat(stage, {bigint: true});
    const ownsStage = async (): Promise<boolean> => {
      const current = await fs.lstat(stage, {bigint: true}).catch(() => null);
      return !!current?.isDirectory() && current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs;
    };
    try {
      const digests = new Map<string, string>();
      for (const [relative, stat] of originals) {
        digests.set(relative, await hashFile(path.join(root, relative), stat, path.join(stage, relative)));
      }
      const copies = await stageInventory(stage, originals);
      const counts = await verify(stage, copies, digests);
      const verifyStage = async (): Promise<void> => {
        check(isDeepStrictEqual(await inventory(root), originals), changed);
        check(await ownsStage() && isDeepStrictEqual(await stageInventory(stage, originals), copies), changed);
      };
      const id = 'import-' + randomUUID();
      const hashes = new Map([...digests].filter(([relative]) => relative.startsWith('raw/')));
      await registerImportedProject({stage, id, title: path.basename(root), hashes, verifyStage});
      return {projectId: id, videoId: id, ...counts};
    } catch (error) {
      if (await ownsStage()) await fs.rm(stage, {recursive: true, force: true});
      throw error;
    }
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError('Could not verify the browser project. Check its files, permissions and available disk space.');
  }
}
