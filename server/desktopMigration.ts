import {recordingSources} from '../shared/visuals.ts';
import {execFile} from 'node:child_process';
import {createHash, type Hash} from 'node:crypto';
import {constants, type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual, promisify} from 'node:util';
import {isPictureSrc} from '../shared/cards.ts';
import {sceneAssets} from '../shared/scene.ts';
import type {ImportWarning, MigrationResult} from '../shared/desktopMigration.ts';
import {foldSourceName as fold, sourceKey, sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {isStudioSound} from '../shared/sounds.ts';
import {sameLength} from '../shared/soundtrack.ts';
import {normalizeEdit} from '../shared/texts.ts';
import type {EditDoc} from '../shared/types.ts';
import {registerImportedProject} from './desktopLibrary.ts';
import {exportFiles} from './exports.ts';
import {ImportJournal} from './importRecovery.ts';
import {parseKept} from './keptCuts.ts';
import {VIDEO_EXT} from './media.ts';
import {DESKTOP, REPO, STATE, VIDEOS, isDesktopId, same} from './paths.ts';
import {validate} from './validate.ts';

// Its message reaches the creator: name files from the project folder, never where that folder is.
class MigrationError extends Error {}

function check(condition: unknown, message = 'Choose a browser project folder with its original edit and unlinked files.'): asserts condition {
  if (!condition) throw new MigrationError(message);
}

// Names come from disk and from hand-edited JSON. Leave out what could reorder or break up a message.
const plain = (text: string): string => text.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '\ufffd');
const shown = (file: string): string => file.length > 160 ? plain(file.slice(0, 159)) + '…' : plain(file);
const changed = (file: string): string => `“${shown(file)}” changed during import. Close the browser editor and try again.`;
const stageChanged = 'The copy changed before it was added to the library. Try the import again.';
const MOST_PROBLEMS = 8;

const listed = (names: string[]): string =>
  names.slice(0, 3).map(shown).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');

// Collects every file to fix, so the creator doesn't meet them one import at a time.
class ImportReport {
  private readonly blockers = new Map<string, string>();
  private readonly notes = new Map<string, string>();

  block(file: string, problem: string): void {
    if (!this.blockers.has(file)) this.blockers.set(file, problem);
  }

  warn(file: string, message: string): void {
    const earlier = this.notes.get(file);
    this.notes.set(file, earlier ? earlier + ' ' + message : message);
  }

  requireClear(): void {
    const lines = [...this.blockers].map(([file, problem]) => `“${shown(file)}” ${problem}`);
    if (!lines.length) return;
    const more = lines.length - MOST_PROBLEMS;
    if (more > 0) lines.splice(MOST_PROBLEMS, more, `${more} more ${more === 1 ? 'file needs' : 'files need'} attention.`);
    throw new MigrationError(lines.join('\n'));
  }

  warnings(): ImportWarning[] {
    return [...this.notes].map(([file, message]) => ({file: shown(file), message: plain(message)}));
  }
}

// Turns a filesystem error, whose message has the full path, into one that names the project's file.
async function reading<T>(file: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
      throw new MigrationError(`This Mac ran out of space while copying “${shown(file)}”. Free up space and try again.`);
    }
    throw new MigrationError(`“${shown(file)}” couldn’t be read. Check its permissions and that its disk is connected, then try again.`);
  }
}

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
type Scan = {
  files: Inventory; // copied under their own names
  shots: Inventory; // recordings in capcut/shots, copied only when a cut names them
  empty: Set<string>;
  linkedShots: Set<string>; // never followed; a cut that needs one can't be imported
};

const SHOTS = 'capcut/shots';
const uuid = '[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}';
const desktopMarkers = ['library.json', 'membership.json', 'protection.json'].map(fold);
const savedCuts = [['.studio/history', /^edit-\d{13}\.json$/], ['.studio/kept', /^cut-\d{13}\.json$/]] as const;

// What a crash leaves behind, by the exact names Studio's own writers use. If the finished file was
// published as a link before the crash, that file still shares its contents with this one and is refused as linked.
const leftoverFiles: Record<string, RegExp> = {
  '.studio/history': /^edit-\d{13}\.json\.\d+-\d{13}\.tmp$/,
  '.studio/kept': new RegExp(`^\\.keep-${uuid}\\.tmp$`),
  raw: new RegExp(`^\\.import-${uuid}$`),
  pictures: new RegExp(`^\\.import-${uuid}$`),
  music: new RegExp(`^\\.import-${uuid}\\.(?:mp3|wav|m4a)$`),
  sounds: new RegExp(`^\\.(?:import|stereo)-${uuid}\\.(?:mp3|wav|m4a|webm|flac)$`),
};
const leftoverFolders: Record<string, RegExp> = {out: /^\.render-[\da-z]{6}$/i, pictures: /^\.read-[\da-z]{6}$/i};

function isLeftover(folder: string, name: string, stat: BigIntStats): boolean {
  if (stat.isFile()) return !!leftoverFiles[folder]?.test(name);
  return stat.isDirectory() && !!leftoverFolders[folder]?.test(name);
}

const isLinked = (stat: BigIntStats): boolean => stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1n;
const linked = 'is a link or shares its contents with another file. Replace it with a separate copy and try again.';
const damaged = 'is damaged or incomplete. Restore it from a backup and try again.';
const damagedVersion = 'is damaged or incomplete. Restore it from a backup, or move it out of the project folder to import without it. Privacy masks saved only in this file would be lost.';
const damageOf = (file: string): string => file === 'edit.json' ? damaged : damagedVersion;

function stampOf({dev, ino, size, mtimeNs, ctimeNs}: BigIntStats): FileStamp {
  return {dev, ino, size, mtime: mtimeNs, ctime: ctimeNs};
}

// Walk only the browser project's known, flat collections. Never follow a path from JSON.
async function scanProject(root: string, report: ImportReport): Promise<Scan> {
  const scan: Scan = {files: new Map(), shots: new Map(), empty: new Set(), linkedShots: new Set()};
  const names = new Set<string>();
  const inspect = (relative: string): Promise<BigIntStats> => reading(relative, () => fs.lstat(path.join(root, relative), {bigint: true}));

  // null: there is none. A link in place of the folder is never entered.
  async function isFolder(relative: string): Promise<boolean | null> {
    const dir = path.join(root, relative);
    try {
      return (await fs.lstat(dir)).isDirectory() && await fs.realpath(dir) === dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function list(folder: string): Promise<string[]> {
    const found = await reading(folder || 'project folder', async () => (await fs.readdir(path.join(root, folder))).sort());
    for (const name of found) {
      const key = fold(folder + '/' + name);
      if (names.has(key)) report.block(path.join(folder, name), 'has the same name as another file on this Mac. Rename one of them.');
      names.add(key);
    }
    return found.filter(name => name !== '.DS_Store');
  }

  async function entries(folder: string): Promise<string[]> {
    const regular = await reading(folder, () => isFolder(folder));
    if (regular === false) report.block(folder, 'is a link or not a folder. Replace it with the original folder and try again.');
    return regular ? list(folder) : [];
  }

  function add(relative: string, stat: BigIntStats): void {
    if (stat.size) scan.files.set(relative, stampOf(stat));
    else scan.empty.add(relative);
  }

  function skipped(folder: string, others: string[]): void {
    if (!others.length) return;
    report.warn(folder, `${others.length} other ${others.length === 1 ? 'item wasn’t' : 'items weren’t'} copied: ${listed(others)}.`);
  }

  async function scanSavedCuts(): Promise<void> {
    for (const name of await entries('.studio')) {
      if (desktopMarkers.includes(fold(name))) report.block('.studio/' + name, 'belongs to a Cue Desktop project. Choose a browser project instead.');
    }
    for (const [folder, pattern] of savedCuts) {
      for (const name of await entries(folder)) {
        const relative = folder + '/' + name;
        const stat = await inspect(relative);
        if (isLeftover(folder, name, stat)) report.warn(relative, 'Left by a save that was interrupted, so it wasn’t copied.');
        else if (isLinked(stat)) report.block(relative, linked);
        else if (!stat.isFile() || !pattern.test(name)) report.block(relative, 'isn’t a saved cut Cue recognizes. Move it out of this folder and try again.');
        else if (!stat.size) report.block(relative, damagedVersion);
        else add(relative, stat);
      }
    }
  }

  async function scanMedia(): Promise<void> {
    const exports = new Set((await reading('out', () => exportFiles(path.join(root, 'out')))).map(item => item.file));
    const imported: Record<string, (relative: string, name: string) => boolean> = {
      raw: (_, name) => !name.startsWith('.') && VIDEO_EXT.test(name),
      pictures: relative => isPictureSrc(relative.replace(/\.json$/, '.png')),
      music: (_, name) => /^[\da-f-]{36}\.(?:mp3|wav|m4a)$/.test(name),
      sounds: (_, name) => /^[\da-f-]{36}\.flac$/.test(name),
      out: relative => exports.has(relative),
    };
    for (const [folder, isImported] of Object.entries(imported)) {
      const others: string[] = [];
      for (const name of await entries(folder)) {
        const relative = folder + '/' + name;
        const stat = await inspect(relative);
        if (isLeftover(folder, name, stat)) continue;
        if (/[\\\p{Cc}]/u.test(name)) report.block(relative, 'has a name Cue can’t use. Rename it without slashes or control characters.');
        else if (isLinked(stat)) report.block(relative, linked);
        else if (folder === 'out' && stat.isDirectory()) others.push(name + '/');
        else if (!stat.isFile()) report.block(relative, 'isn’t a regular file. Move it out of this folder and try again.');
        else if (isImported(relative, name)) add(relative, stat);
        else if (!name.startsWith('._')) others.push(name); // Finder keeps its own details in ._ files
      }
      skipped(folder, others);
    }
  }

  async function scanShots(): Promise<void> {
    for (const folder of ['capcut', SHOTS]) {
      const regular = await reading(folder, () => isFolder(folder));
      if (regular === false) scan.linkedShots.add(SHOTS);
      if (!regular) return;
    }
    const others: string[] = [];
    for (const name of await list(SHOTS)) {
      const relative = SHOTS + '/' + name;
      const stat = await inspect(relative);
      if (!isRecording(SHOTS, relative)) {
        if (!name.startsWith('._')) others.push(stat.isDirectory() ? name + '/' : name);
        continue;
      }
      if (!stat.isFile() || stat.nlink !== 1n) scan.linkedShots.add(relative);
      else scan.shots.set(relative, stampOf(stat));
    }
    skipped(SHOTS, others);
  }

  const top = await list('');
  if (!top.includes('edit.json')) report.block('edit.json', 'is missing. Choose the project folder that contains it.');
  else {
    const stat = await inspect('edit.json');
    if (!stat.isFile() || isLinked(stat)) report.block('edit.json', linked);
    else if (!stat.size) report.block('edit.json', damaged);
    else add('edit.json', stat);
  }
  if (top.includes('.importing')) report.block('.importing', 'marks an unfinished Cue Desktop import. Choose the original project.');
  await scanSavedCuts();
  await scanMedia();
  await scanShots();
  report.requireClear();
  return scan;
}

async function* hashed(chunks: AsyncIterable<Buffer>, hash: Hash): AsyncGenerator<Buffer> {
  for await (const chunk of chunks) {
    hash.update(chunk);
    yield chunk;
  }
}

// The opened handle must still be the inventoried file, even if a parent was swapped for a link.
async function hashFile(
  file: string, expected: FileStamp, name: string, copy?: (chunks: AsyncIterable<Buffer>) => Promise<void>,
): Promise<string> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const requireSame = async (): Promise<void> => {
    const stat = await handle.stat({bigint: true});
    check(stat.isFile() && stat.nlink === 1n && isDeepStrictEqual(stampOf(stat), expected), changed(name));
  };
  try {
    await requireSame();
    const hash = createHash('sha256');
    const chunks = hashed(handle.createReadStream({autoClose: false, highWaterMark: 1 << 20}), hash);
    if (copy) await copy(chunks);
    else for await (const _ of chunks);
    await requireSame();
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
// The duration (0 for a picture), or null when the file itself can't be played.
async function probe(file: string, relative: string, name: string): Promise<number | null> {
  const audio = /^(music|sounds)\//.test(relative);
  const format = formats[path.extname(file).toLowerCase()];
  const output = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', format,
    // Autodetection can choose the image sequence demuxer for a large JPEG.
    // Read exactly one file and keep sequence expansion disabled.
    ...(format === 'jpeg_pipe' ? ['-f', format] : []),
    '-select_streams', audio ? 'a:0' : 'v:0', '-show_entries', 'format=duration:stream=duration,width,height,channels',
    '-of', 'json', file,
  ], {timeout: 20000}).catch((error: {code?: unknown; killed?: boolean}) => {
    // A checker that never ran or didn't finish says nothing about the file.
    check(!error.killed, `Checking “${shown(name)}” took too long. Try again when this Mac is less busy.`);
    check(typeof error.code !== 'string', 'Cue couldn’t start its media checker. Reopen Cue and try again.');
    return null;
  });
  if (!output) return null;
  const data = JSON.parse(output.stdout);
  const track = data.streams?.[0];
  if (audio ? !(track?.channels > 0) : !(track?.width > 0 && track?.height > 0)) return null;
  if (relative.startsWith('pictures/')) return 0;
  // As the editor measured each when it was added: sound by its own track, a recording by the whole file,
  // whose sound can outlast its picture.
  const [own, whole] = [Number(track.duration), Number(data.format?.duration)];
  const duration = audio ? own || whole : whole || own;
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

function restore(text: string, kept: boolean): EditDoc {
  const saved = JSON.parse(text);
  const input = kept ? saved.edit : saved;
  check(input?.version === 1 || input?.version === 2);
  const edit = kept ? parseKept(text).edit : normalizeEdit(input).edit;
  validate(edit);
  for (const key of ['clips', 'texts', 'sounds', 'comments', 'scenes'] as const) {
    const items = input[key];
    if (items === undefined && key !== 'clips' && (key !== 'texts' || input.version === 1)) continue;
    check(Array.isArray(items) && items.length === (edit[key]?.length ?? 0));
    const ids = items.map(item => String(item?.id));
    check(new Set(ids).size === ids.length);
  }
  check(!input.soundtrack || edit.soundtrack);
  return edit;
}

type Clip = {src?: unknown; blur?: unknown; visuals?: import('../shared/visuals.ts').Visual[]};
type SavedCut = {file: string; kept: boolean; data: unknown; clips: Clip[]};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isKept = (file: string): boolean => file.startsWith('.studio/kept/');
const isSavedCut = (file: string): boolean => file === 'edit.json' || savedCuts.some(([folder]) => file.startsWith(folder + '/'));
const stem = (src: string): string => path.basename(src, path.extname(src));

// A direct child with a name the desktop library accepts, as its own manifest checks.
function isRecording(folder: string, src: unknown): src is string {
  if (typeof src !== 'string' || !src.startsWith(folder + '/')) return false;
  const leaf = src.slice(folder.length + 1);
  return /^[^./\\\p{Cc}][^/\\\p{Cc}]*$/u.test(leaf) && VIDEO_EXT.test(leaf);
}

function parseCut(file: string, text: string): SavedCut {
  const data: unknown = JSON.parse(text);
  const kept = isKept(file);
  const edit = kept && isObject(data) ? data.edit : data;
  if (!isObject(edit) || !Array.isArray(edit.clips) || !edit.clips.every(isObject)) throw new Error('No clips.');
  return {file, kept, data, clips: edit.clips};
}

// A shot names the recording it plays, and its masks keep their times on the ones it played before.
// An older project can have a lone mask in place of a list.
function masksWithHistory(clip: Clip): {was: Record<string, unknown>}[] {
  const boxes = Array.isArray(clip.blur) ? clip.blur : [clip.blur];
  return boxes.filter((box): box is {was: Record<string, unknown>} => isObject(box) && isObject(box.was));
}

const recordingNames = (clip: Clip): unknown[] => [clip.src, ...clip.visuals?.flatMap(item => item.kind === 'punch' ? [] : [item.src]) ?? [], ...masksWithHistory(clip).flatMap(box => Object.keys(box.was))];

function renameRecordings(clips: Clip[], names: ReadonlyMap<string, string>): void {
  const renamed = (src: string): string => names.get(src) ?? src;
  for (const clip of clips) {
    if (typeof clip.src === 'string') clip.src = renamed(clip.src);
    for (const item of clip.visuals ?? []) if (item.kind !== 'punch') item.src = renamed(item.src);
    for (const box of masksWithHistory(clip)) {
      box.was = Object.fromEntries(Object.entries(box.was).map(([src, times]) => [renamed(src), times]));
    }
  }
}

// The desktop library keeps recordings in raw/ only. Recordings with one stem share their masks and previews,
// so a shot never takes the stem of another file, nor of an original that only a saved cut remembers.
function nameShots(cuts: SavedCut[], scan: Scan): Map<string, string> {
  const named = new Set(cuts.flatMap(cut => cut.clips.flatMap(recordingNames)));
  const taken = new Set<string>();
  for (const src of [...scan.files.keys(), ...scan.empty, ...named]) {
    if (typeof src === 'string' && src.startsWith('raw/')) taken.add(fold(stem(src)));
  }
  const names = new Map<string, string>();
  for (const src of [...named].filter(name => isRecording(SHOTS, name)).sort()) {
    let candidate = stem(src);
    for (let n = 2; taken.has(fold(candidate)); n++) candidate = stem(src) + '-' + n;
    taken.add(fold(candidate));
    names.set(src, 'raw/' + candidate + path.extname(src));
  }
  return names;
}

// Recordings with one name share their masks in the browser editor, and a shot can keep a mask from the recording it
// played before. A moved shot loses that name, so say which recordings it goes with. Not so for two that stay in
// raw/: any swap leaves a mask's history there, and tying unrelated footage together can't be undone.
function relatedRecordings(cuts: SavedCut[], scan: Scan, names: ReadonlyMap<string, string>): [string, string][] {
  const pairs = new Map<string, [string, string]>();
  const relate = (a: unknown, b: unknown): void => {
    if (typeof a !== 'string' || typeof b !== 'string' || a === b || !(names.has(a) || names.has(b))) return;
    const pair = [a, b].map(src => names.get(src) ?? src).sort() as [string, string];
    if (pair.every(src => isRecording('raw', src) && sourceKey(src))) pairs.set(JSON.stringify(pair), pair);
  };
  const clips = cuts.flatMap(cut => cut.clips);
  const recordings = new Set([...scan.files.keys(), ...scan.empty, ...clips.flatMap(recordingNames)]);
  for (const shot of names.keys()) {
    for (const src of recordings) if (typeof src === 'string' && fold(stem(src)) === fold(stem(shot))) relate(shot, src);
  }
  for (const clip of clips) {
    for (const box of masksWithHistory(clip)) for (const src of Object.keys(box.was)) relate(clip.src, src);
  }
  return [...pairs.values()];
}

// The same document with only the names of moved recordings changed, proven by changing them back.
function movedText(cut: SavedCut, names: ReadonlyMap<string, string>): string {
  const before = JSON.stringify(cut.data);
  renameRecordings(cut.clips, names);
  const text = JSON.stringify(cut.data, null, 2) + '\n';
  const back = parseCut(cut.file, text);
  renameRecordings(back.clips, new Map([...names].map(([src, target]) => [target, src])));
  check(JSON.stringify(back.data) === before, `“${shown(cut.file)}” couldn’t be updated for its CapCut shots. The original is unchanged.`);
  return text;
}

const FAULTS = {
  missing: {problem: 'is missing', note: 'Missing from the project folder.'},
  empty: {problem: 'is empty', note: 'Empty, so it wasn’t copied.'},
  unplayable: {problem: 'can’t be played', note: 'Couldn’t be played, so it wasn’t copied. It is still in the original project.'},
  length: {problem: 'has a different length than the cut expects', note: 'Its length changed after it was used.'},
} as const;
type Fault = keyof typeof FAULTS;

// Media by its name in the copy. The current cut must have all it plays. An older one is kept as it is,
// with a warning, since it lost its files before this import.
class MediaCheck {
  readonly durations = new Map<string, number>();
  private readonly faults = new Map<string, {fault: Fault; versions: Set<string>; kept: Set<string>}>();
  private readonly report: ImportReport;
  private readonly originalName: (src: string) => string;

  constructor(report: ImportReport, originalName: (src: string) => string) {
    this.report = report;
    this.originalName = originalName;
  }

  fail(src: string, fault: Fault): void {
    if (!this.faults.has(src)) this.faults.set(src, {fault, versions: new Set(), kept: new Set()});
  }

  need(cut: string, src: string, lasts: (duration: number) => boolean = () => true): void {
    const duration = this.durations.get(src);
    if (duration !== undefined && lasts(duration)) return;
    this.fail(src, duration === undefined ? 'missing' : 'length');
    const row = this.faults.get(src)!;
    if (cut === 'edit.json') {
      this.report.block(this.originalName(src), FAULTS[row.fault].problem + ', and the current cut needs it. Restore the original file and try again.');
    } else {
      (isKept(cut) ? row.kept : row.versions).add(cut);
    }
  }

  needAll(cut: string, edit: EditDoc): void {
    for (const clip of edit.clips) {
      this.need(cut, clip.src, duration => clip.out <= duration + 1 / edit.fps);
      for (const item of clip.visuals ?? []) if (item.kind !== 'punch') {
        this.need(cut, item.src, duration => item.in + item.frames / edit.fps <= duration + 1 / edit.fps);
      }
    }
    for (const item of edit.texts) {
      if (item.kind !== 'picture' || !item.src) continue; // validate() requires a picture's src
      this.need(cut, item.src);
      if (item.whole) this.need(cut, item.whole.src);
    }
    // Hidden groups and offscreen overlays can be revealed again after a restore.
    for (const scene of edit.scenes ?? []) for (const src of sceneAssets(scene)) this.need(cut, src);
    const needAudio = (src: string, expected = 0): void => this.need(cut, src, duration => sameLength(duration, expected));
    if (edit.soundtrack) needAudio(edit.soundtrack.src, edit.soundtrack.duration);
    for (const sound of edit.sounds ?? []) {
      if (!isStudioSound(sound.src)) needAudio(sound.src, sound.duration);
    }
  }

  finish(): void {
    for (const [src, {fault, versions, kept}] of this.faults) {
      const uses = [[versions.size, 'saved version'], [kept.size, 'named cut']] as const;
      const used = uses.filter(([count]) => count).map(([count, what]) => `${count} ${what}${count === 1 ? '' : 's'}`).join(' and ');
      this.report.warn(this.originalName(src), FAULTS[fault].note + (used ? ` Used by ${used}, copied as saved.` : ''));
    }
  }
}

// Unlike the source folder, a private stage must contain exactly the expected files.
// Never descend into an extra directory or one replaced by a symlink.
async function requireExact(stage: string, folders: ReadonlySet<string>, copies: Inventory): Promise<void> {
  let count = 0;
  for (const dir of folders) {
    const folder = path.join(stage, dir);
    check((await fs.lstat(folder)).isDirectory(), stageChanged);
    for (const name of await fs.readdir(folder)) {
      const relative = path.join(dir, name);
      if (folders.has(relative) || relative === '.importing') continue; // the library's own marker
      await requireCopy(stage, relative, copies.get(relative));
      count++;
    }
  }
  check(count === copies.size, stageChanged);
}

async function requireCopy(folder: string, relative: string, expected: FileStamp | undefined): Promise<void> {
  const stat = await fs.lstat(path.join(folder, relative), {bigint: true});
  check(expected && stat.isFile() && stat.nlink === 1n && isDeepStrictEqual(stampOf(stat), expected), stageChanged);
}

class StagedProject {
  readonly digests = new Map<string, string>(); // by name in the copy: what its bytes must be
  readonly sources: Inventory = new Map(); // by name in the original: every file read
  readonly missingSources: string[] = [];
  related: [string, string][] = [];
  // Taken as each copy is written, and never again: a later one would accept whatever had changed by then.
  private readonly copies: Inventory = new Map();
  private readonly folders = new Set(['']);
  private readonly root: string;
  private readonly journal: ImportJournal;
  private readonly stage: string;
  private readonly scan: Scan;
  private readonly report: ImportReport;
  private shotNames = new Map<string, string>();

  constructor(root: string, journal: ImportJournal, scan: Scan, report: ImportReport) {
    this.root = root;
    this.journal = journal;
    this.stage = journal.stage;
    this.scan = scan;
    this.report = report;
  }

  private async copy(source: string, stamp: FileStamp, target = source): Promise<void> {
    this.sources.set(source, stamp);
    const digest = await reading(source, async () => {
      await this.addFolder(path.dirname(target));
      return hashFile(path.join(this.root, source), stamp, source, chunks => this.write(target, stamp.size, stamp, chunks));
    });
    this.digests.set(target, digest);
  }

  private async write(target: string, size: bigint, {mtime}: FileStamp, chunks: AsyncIterable<Buffer> | Iterable<Buffer>): Promise<void> {
    this.copies.set(target, stampOf(await this.journal.write(target, {size, time: Number(mtime) / 1e9, chunks})));
  }

  private async addFolder(folder: string): Promise<void> {
    if (folder === '.' || this.folders.has(folder)) return;
    await this.addFolder(path.dirname(folder));
    await this.journal.folder(folder);
    this.folders.add(folder);
  }

  // Parse only bytes that match what was read from the original.
  private async read(file: string): Promise<string> {
    const bytes = await fs.readFile(path.join(this.stage, file));
    check(createHash('sha256').update(bytes).digest('hex') === this.digests.get(file), changed(file));
    return bytes.toString('utf8');
  }

  async copyAll(): Promise<void> {
    const cuts: SavedCut[] = [];
    await reading('.studio', () => this.addFolder('.studio')); // the library keeps its records here
    for (const [file, stamp] of this.scan.files) {
      await this.copy(file, stamp);
      if (!isSavedCut(file)) continue;
      const text = await this.read(file);
      try {
        cuts.push(parseCut(file, text));
      } catch {
        this.report.block(file, damageOf(file));
      }
    }
    this.report.requireClear();
    await this.moveShots(cuts);
  }

  private async moveShots(cuts: SavedCut[]): Promise<void> {
    const {shots, linkedShots} = this.scan;
    this.shotNames = nameShots(cuts, this.scan);
    this.related = relatedRecordings(cuts, this.scan, this.shotNames);
    for (const src of this.shotNames.keys()) {
      if (linkedShots.has(SHOTS)) this.report.block(SHOTS, 'is a link or not a folder. Replace it with the original folder and try again.');
      else if (linkedShots.has(src)) this.report.block(src, linked);
    }
    this.report.requireClear();
    for (const [src, target] of this.shotNames) {
      const stamp = shots.get(src);
      if (stamp?.size) await this.copy(src, stamp, target);
    }
    const unused = [...shots.keys(), ...linkedShots].filter(src => src !== SHOTS && !this.shotNames.has(src));
    if (unused.length) {
      this.report.warn(SHOTS, `No saved cut uses ${listed(unused.map(src => path.basename(src)))}, so ${unused.length === 1 ? 'it wasn’t' : 'they weren’t'} copied.`);
    }
    for (const cut of cuts) {
      if (!cut.clips.some(clip => recordingNames(clip).some(name => this.shotNames.has(name as string)))) continue;
      const text = movedText(cut, this.shotNames);
      const bytes = Buffer.from(text);
      await reading(cut.file, async () => {
        await fs.unlink(path.join(this.stage, cut.file));
        await this.write(cut.file, BigInt(bytes.length), this.sources.get(cut.file)!, [bytes]);
      });
      this.digests.set(cut.file, createHash('sha256').update(text).digest('hex'));
    }
  }

  async verify(): Promise<Omit<MigrationResult, 'projectId' | 'videoId' | 'warnings'>> {
    const originals = new Map([...this.shotNames].map(([src, target]) => [target, src]));
    const originalName = (src: string): string => originals.get(src) ?? src;
    const media = new MediaCheck(this.report, originalName);
    for (const file of this.scan.empty) media.fail(file, 'empty');
    for (const [src, target] of this.shotNames) if (this.scan.shots.get(src)?.size === 0n) media.fail(target, 'empty');

    await requireExact(this.stage, this.folders, this.copies);
    for (const [file, stamp] of [...this.copies]) {
      const copy = path.join(this.stage, file);
      check(await hashFile(copy, stamp, file) === this.digests.get(file), changed(originalName(file)));
      if (file.endsWith('.json')) continue;
      const duration = await probe(copy, file, originalName(file));
      if (duration !== null) {
        media.durations.set(file, duration);
        continue;
      }
      // Only media that passed the format check may enter the library, which plays it with fewer limits.
      media.fail(file, 'unplayable');
      await fs.unlink(copy);
      this.digests.delete(file);
      this.copies.delete(file);
    }

    const counts = {media: 0, comments: 0, versions: 0, keptCuts: 0, exports: 0};
    for (const file of media.durations.keys()) {
      if (file.startsWith('raw/')) counts.media++;
      if (file.startsWith('out/')) counts.exports++;
    }
    // Rehearse every restore in memory, leaving the documents on disk as they are.
    const masked = new Set<string>();
    const played = new Set<string>();
    for (const file of this.digests.keys()) {
      if (!file.endsWith('.json')) continue;
      const text = await this.read(file);
      if (!isSavedCut(file)) {
        this.checkPicture(file, text, media);
        continue;
      }
      const edit = this.rehearse(file, text, masked);
      if (!edit) continue;
      media.needAll(file, edit);
      for (const src of recordingSources(edit)) played.add(src);
      if (file === 'edit.json') counts.comments = edit.comments?.length ?? 0;
      else if (isKept(file)) counts.keptCuts++;
      else counts.versions++;
    }
    this.report.requireClear();
    media.finish();
    this.warnLookalikes(masked);
    // The library takes names that differ only in case or accents for one recording.
    const known = new Set([...media.durations.keys()].map(fold));
    for (const src of played) {
      if (known.has(fold(src))) continue;
      known.add(fold(src));
      this.missingSources.push(src);
    }
    return counts;
  }

  // The library checks masks in every saved cut again when it registers the project, but can't name the file.
  private rehearse(file: string, text: string, masked: Set<string>): EditDoc | null {
    let edit: EditDoc;
    try {
      edit = restore(text, isKept(file));
    } catch {
      this.report.block(file, damageOf(file));
      return null;
    }
    if (![...recordingSources(edit)].every(src => isRecording('raw', src))) {
      this.report.block(file, `has a shot that isn’t a recording in raw/ or ${SHOTS}/. Open it in the browser editor and replace that shot.`);
      return null;
    }
    try {
      for (const rule of sourceRulesForEdit(edit)) masked.add(rule.src);
    } catch {
      this.report.block(file, 'has a shot or privacy mask Cue can’t verify. Check its times and blur boxes in the browser editor.');
      return null;
    }
    return edit;
  }

  // The browser editor reads a picture's details if it can, and shows the picture either way.
  private checkPicture(file: string, text: string, media: MediaCheck): void {
    try {
      const whole = JSON.parse(text)?.whole?.src;
      if (isPictureSrc(whole) && !media.durations.has(whole)) media.fail(whole, 'missing');
    } catch {
      this.report.warn(file, 'The details saved with this picture can’t be read. It was copied as it is.');
    }
  }

  // Often one is a graded copy of the other. Its frames and times can differ, so a mask on one can't be placed on the other.
  private warnLookalikes(masked: ReadonlySet<string>): void {
    const recordings = [...new Set([...this.digests.keys(), ...masked])].filter(file => file.startsWith('raw/'));
    for (const [src, target] of this.shotNames) {
      if (!this.digests.has(target)) continue;
      const alike = recordings.filter(file => file !== target && fold(stem(file)) === fold(stem(src)));
      if (alike.length && [target, ...alike].some(file => masked.has(file))) {
        this.report.warn(src, 'Has the same name as another recording, and one of them has a privacy mask. Cue protects both. The mask’s position and times may not match the other one, so check both and blur its full frame if Cue asks.');
      }
    }
  }

  // What to hold still until the library has taken the files. The rename that takes them changes none of these stamps.
  async verifyCopies(folder: string): Promise<void> {
    for (const [file, stamp] of this.copies) await requireCopy(folder, file, stamp);
  }

  async verifyUnchanged(): Promise<void> {
    const again = await scanProject(this.root, new ImportReport());
    const known = new Set([...this.sources.keys(), ...again.files.keys()]);
    for (const file of known) {
      const now = again.files.get(file) ?? again.shots.get(file);
      check(isDeepStrictEqual(now, this.sources.get(file)), changed(file));
    }
    await requireExact(this.stage, this.folders, this.copies);
  }
}

// Called only with a native folder selection from the main process.
export async function importBrowserProject(directory: string): Promise<MigrationResult> {
  try {
    const root = await sourceRoot(directory);
    const report = new ImportReport();
    const scan = await scanProject(root, report);
    const journal = await ImportJournal.begin();
    const {id, stage} = journal;
    try {
      const created = await fs.lstat(stage, {bigint: true});
      const ownsStage = async (): Promise<boolean> => {
        const current = await fs.lstat(stage, {bigint: true}).catch(() => null);
        return !!current?.isDirectory() && current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs;
      };
      try {
        const project = new StagedProject(root, journal, scan, report);
        await project.copyAll();
        const counts = await project.verify();
        const verifyStage = async (): Promise<void> => {
          check(await ownsStage(), stageChanged);
          await project.verifyUnchanged();
        };
        const hashes = new Map([...project.digests].filter(([file]) => file.startsWith('raw/')));
        const {related, missingSources} = project;
        await registerImportedProject({
          stage, id, title: path.basename(root), hashes, related, missingSources, verifyStage,
          verifyCopies: folder => project.verifyCopies(folder),
        });
        return {projectId: id, videoId: id, ...counts, warnings: report.warnings()};
      } catch (error) {
        try {
          await journal.discardStage();
        } catch (cleanupError) {
          const reason = error instanceof MigrationError ? error.message : 'Cue couldn’t finish importing this project.';
          throw new MigrationError(`${reason} Check the unfinished “${path.basename(stage)}” folder in your library. Cue couldn’t safely remove it.`,
            {cause: cleanupError});
        }
        throw error;
      }
    } finally {
      await journal.finish();
    }
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError('Could not verify the browser project. Check its files, permissions and available disk space.');
  }
}
