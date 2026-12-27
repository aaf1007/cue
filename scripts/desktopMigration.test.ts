import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {after, test, type TestContext} from 'node:test';
import type {MigrationResult} from '../shared/desktopMigration.ts';
import type {DesktopVideo} from '../shared/desktopLibrary.ts';
import type {EditDoc} from '../shared/types.ts';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-browser-import-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = path.join(root, 'desktop');
process.env.STUDIO_STATE = path.join(root, 'state');
process.env.CUE_DESKTOP_ROOT = path.join(root, 'app');
const {STATE, VIDEOS, projectPath} = await import('../server/paths.ts');
const {desktopLibrary, desktopMedia, importDesktopMedia, initializeDesktopLibrary, mediaById, requireDesktopSource, videoMedia} = await import('../server/desktopLibrary.ts');
const {validateRecordingChanges} = await import('../server/desktopRoutes.ts');
const {importBrowserProject} = await import('../server/desktopMigration.ts');
const {getVersion} = await import('../server/versions.ts');
const {getKeptCut} = await import('../server/keptCuts.ts');
const {listExports} = await import('../server/exports.ts');
const {assertSourcePrivacy, protectedSourceFor, registerSourcePrivacy, sourcePrivacyRules} = await import('../server/sourcePrivacy.ts');
const {requestImport} = await import('../src/desktop/importProject.ts');

const source = path.join(root, 'Interview');
const previous = path.join(VIDEOS, 'previous');
const blank = {version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []};
const clip = {id: 'a', src: 'raw/Interview.mp4', in: 0, out: 0.5};
const picture = 'pictures/sign-aabbccdd.png';
const whole = 'pictures/original-12345678.png';
const music = 'music/00000000-0000-4000-8000-000000000001.wav';
const effect = 'sounds/00000000-0000-4000-8000-000000000002.flac';
const history = '.studio/history/edit-1700000000001.json';
const kept = '.studio/kept/cut-1700000000002.json';
const current = {...blank, clips: [clip], comments: [{id: 'n', clip: 'a', text: 'Check timing', future: 42}], future: {retain: true}};
const earlier = {...blank, clips: [{...clip, blur: [{x: 0, y: 0, w: 0.5, h: 0.5}]}],
  texts: [{id: 'p', kind: 'picture', text: '', src: picture, whole: {src: whole}}],
  soundtrack: {name: 'Music', src: music, duration: 1}};
const named = {name: 'Opening', edit: {...blank, clips: [clip], sounds: [{id: 's', name: 'Tap', src: effect, duration: 1}, {id: 'b', src: 'pop'}]}, future: true};

async function write(dir: string, file: string, data: unknown): Promise<void> {
  const dest = path.join(dir, file);
  await fs.mkdir(path.dirname(dest), {recursive: true});
  await fs.writeFile(dest, typeof data === 'string' ? data : JSON.stringify(data));
}
await write(previous, 'edit.json', blank);
await initializeDesktopLibrary();
await write(source, 'edit.json', current);
await write(source, history, earlier);
await write(source, kept, named);
await write(source, picture.replace('.png', '.json'), {whole: {src: whole}, future: 9});
for (const file of ['.studio/turns/from-web.json', '.state/chat.json', '.studio/speech.json', 'prefs.json', 'proxies/Interview.mp4', 'thumbs/Interview.jpg']) {
  await write(source, file, 'private');
}
for (const [file, input] of [[clip.src, 'color=s=32x32:r=30:d=1'], [picture, 'color=s=32x32:d=0.04'], [music, 'anullsrc=d=1'], [effect, 'anullsrc=d=1']]) {
  const dest = path.join(source, file);
  await fs.mkdir(path.dirname(dest), {recursive: true});
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', input, dest]);
}
await fs.copyFile(path.join(source, picture), path.join(source, whole));
await fs.mkdir(path.join(source, 'out'));
const output = 'out/Interview.mp4';
await fs.copyFile(path.join(source, clip.src), path.join(source, output));
await fs.utimes(path.join(source, output), 1700000000, 1700000000);

test('copies an independent video, checks retained privacy before return and reopens every saved cut', async () => {
  const result = await importBrowserProject(source);
  const id = result.projectId;
  assert.match(id, /^import-[a-f0-9-]{36}$/);
  assert.deepEqual(result, {projectId: id, videoId: id, media: 1, versions: 1, comments: 1, keptCuts: 1, exports: 1, warnings: []});
  assert.ok((await protectedSourceFor(id))(clip.src));
  await initializeDesktopLibrary();
  const library = await desktopLibrary();
  assert.equal(library.projects.find(p => p.id === id)?.title, 'Interview');
  assert.equal(library.videos.find(v => v.projectId === id)?.mediaIds.length, 1);
  for (const file of ['edit.json', history, kept, picture, whole, picture.replace('.png', '.json'), music, effect, output, clip.src]) {
    const original = path.join(source, file);
    const copy = projectPath(id, file);
    assert.deepEqual(await fs.readFile(copy), await fs.readFile(original));
    assert.notEqual((await fs.stat(copy)).ino, (await fs.stat(original)).ino);
  }
  assert.deepEqual(await getVersion(id, '1700000000001'), earlier);
  assert.deepEqual(await getKeptCut(id, '1700000000002'), named.edit);
  assert.equal((await listExports(id))[0].at, 1700000000000);
  for (const file of ['.studio/turns', '.state', '.studio/speech.json', 'prefs.json', 'proxies/Interview.mp4', 'thumbs/Interview.jpg']) {
    await assert.rejects(fs.stat(projectPath(id, file)), {code: 'ENOENT'});
  }
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(source, 'edit.json'), 'utf8')), current);
  await assert.rejects(fs.stat(path.join(source, '.studio/library.json')), {code: 'ENOENT'});
});

// The private record of an import goes once the import is done or undone.
const records = (): Promise<string[]> => fs.readdir(path.join(STATE, 'imports')).catch(() => []);

async function unchanged(dir: string, ...expected: (string | RegExp)[]): Promise<void> {
  const before = await desktopLibrary();
  const folders = await fs.readdir(VIDEOS);
  await assert.rejects(importBrowserProject(dir), error => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes(root), error.message);
    for (const part of expected) assert.ok(typeof part === 'string' ? error.message.includes(part) : part.test(error.message), error.message);
    return true;
  });
  assert.deepEqual(await fs.readdir(VIDEOS), folders);
  assert.deepEqual(await records(), []);
  assert.deepEqual(await desktopLibrary(), before);
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath('previous', 'edit.json'), 'utf8')), blank);
}

// These fixtures change a private copy after Cue created it. Failed imports must leave it for its owner.
async function retainedStage(t: TestContext, dir: string): Promise<string> {
  const before = await desktopLibrary();
  const folders = new Set(await fs.readdir(VIDEOS));
  const logs = new Set(await records());
  const result = await importBrowserProject(dir).then(() => null, (error: Error) => error);
  assert.ok(result instanceof Error);
  assert.deepEqual(await desktopLibrary(), before);
  const added = (await fs.readdir(VIDEOS)).filter(folder => !folders.has(folder));
  const journal = (await records()).filter(file => !logs.has(file));
  assert.equal(added.length, 1);
  assert.match(added[0], /^\.import-[a-zA-Z0-9]+$/);
  const stage = path.join(VIDEOS, added[0]);
  t.after(async () => {
    await fs.rm(stage, {recursive: true, force: true});
    for (const file of journal) await fs.rm(path.join(STATE, 'imports', file), {force: true});
  });
  assert.equal(journal.length, 1);
  assert.ok(result.message.includes(added[0]), result.message);
  assert.ok(!result.message.includes(root));
  return stage;
}

async function copyOf(t: TestContext, from = source): Promise<string> {
  const dir = await fs.mkdtemp(path.join(root, 'copy-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  await fs.cp(from, dir, {recursive: true, preserveTimestamps: true});
  return dir;
}

// Every import must leave the folder it read exactly as it was.
async function contents(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, {recursive: true, withFileTypes: true})) {
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, file)] = entry.isFile() ? (await fs.readFile(file)).toString('base64') : entry.isSymbolicLink() ? 'link' : 'folder';
  }
  return files;
}

async function imports(dir: string): Promise<MigrationResult> {
  const before = await contents(dir);
  const result = await importBrowserProject(dir);
  assert.deepEqual(await contents(dir), before);
  assert.deepEqual(await records(), []);
  await initializeDesktopLibrary();
  // Listed is not enough: a video whose saved cuts can't be verified is listed too, but closed.
  const {projects, videos, unavailable = []} = await desktopLibrary();
  const video = videos.find(item => item.id === result.videoId);
  const project = projects.find(item => item.id === result.projectId);
  assert.ok(video && project);
  assert.deepEqual([video.damage, project.damage, unavailable.filter(item => item.id === result.projectId)], [undefined, undefined, []]);
  return result;
}

const remove = (file: string) => (dir: string): Promise<void> => fs.unlink(path.join(dir, file));
const counts = ({media, versions, comments, keptCuts, exports}: MigrationResult): number[] => [media, versions, comments, keptCuts, exports];
const warned = ({warnings}: MigrationResult, file: string): string => {
  const found = warnings.filter(warning => warning.file === file);
  assert.equal(found.length, 1, file + ' in ' + JSON.stringify(warnings));
  return found[0].message;
};

const graphicsOnly = (src: string) => ({...blank, scenes: [{
  version: 1, from: 0, frames: 60, id: 'opening', name: 'Opening',
  layers: [{id: 'group', type: 'group', layers: [{id: 'art', type: 'image', src, width: 200, height: 200}]}],
}]});

test('imports standalone motion with independent pictures for the current, historical and named versions', async () => {
  const dir = await fs.mkdtemp(path.join(root, 'animation-'));
  const alternate = 'pictures/alternative-1234abcd.png';
  await write(dir, 'edit.json', graphicsOnly(picture));
  await write(dir, history, graphicsOnly(whole));
  await write(dir, kept, {name: 'Alternatives', edit: graphicsOnly(alternate)});
  await fs.mkdir(path.join(dir, 'pictures'));
  for (const file of [picture, whole, alternate]) await fs.copyFile(path.join(source, picture), path.join(dir, file));
  const result = await imports(dir);
  assert.deepEqual(counts(result), [0, 1, 0, 1, 0]);
  assert.deepEqual(result.warnings, []);
  const id = result.videoId;
  await fs.rm(dir, {recursive: true});
  for (const file of [picture, whole, alternate]) assert.deepEqual(await fs.readFile(projectPath(id, file)), await fs.readFile(path.join(source, picture)));
  assert.deepEqual(await getVersion(id, '1700000000001'), graphicsOnly(whole));
  assert.deepEqual(await getKeptCut(id, '1700000000002'), graphicsOnly(alternate));
});

test('a missing scene picture blocks a current cut and identifies every older cut that lost it', async () => {
  const dir = await fs.mkdtemp(path.join(root, 'missing-animation-'));
  await write(dir, 'edit.json', graphicsOnly(picture));
  await unchanged(dir, picture, /current cut needs it/);
  await write(dir, 'edit.json', blank);
  await write(dir, history, graphicsOnly(picture));
  await write(dir, kept, {name: 'Opening', edit: graphicsOnly(picture)});
  const warning = warned(await imports(dir), picture);
  assert.match(warning, /1 saved version/);
  assert.match(warning, /1 named cut/);
});

const corruptions: Record<string, {file: string; corrupt: (dir: string) => Promise<void>}> = {
  'no current edit': {file: 'edit.json', corrupt: remove('edit.json')},
  'unsafe current source': {file: 'edit.json', corrupt: dir => write(dir, 'edit.json', {...current, clips: [{...clip, src: 'raw/../edit.json'}]})},
  'unsafe source in history': {file: history, corrupt: dir => write(dir, history, {...earlier, clips: [{...clip, src: '../other/raw/a.mp4'}]})},
  'unsafe capcut source': {file: 'edit.json', corrupt: dir => write(dir, 'edit.json', {...current, clips: [{...clip, src: 'capcut/shots/../../a.mp4'}]})},
  'duplicate clips': {file: 'edit.json', corrupt: dir => write(dir, 'edit.json', {...current, clips: [clip, clip]})},
  'duplicate comments': {file: 'edit.json', corrupt: dir => write(dir, 'edit.json', {...current, comments: [...current.comments, ...current.comments]})},
  'invalid comment': {file: 'edit.json', corrupt: dir => write(dir, 'edit.json', {...current, comments: [{id: 'n'}]})},
  'missing original despite a proxy': {file: clip.src, corrupt: remove(clip.src)},
  'unreadable recording': {file: clip.src, corrupt: dir => write(dir, clip.src, 'broken')},
  'empty recording': {file: clip.src, corrupt: dir => write(dir, clip.src, '')},
  'recording shorter than the current cut': {file: clip.src, corrupt: dir => write(dir, 'edit.json', {...current, clips: [{...clip, out: 9}]})},
  'missing CapCut shot in the current cut': {file: 'capcut/shots/gone.mp4', corrupt: dir => write(dir, 'edit.json', {...current, clips: [{...clip, src: 'capcut/shots/gone.mp4'}]})},
  'damaged version': {file: history, corrupt: dir => write(dir, history, '{')},
  'empty version': {file: history, corrupt: dir => write(dir, history, '')},
  'a mask in history that cannot be verified': {file: history, corrupt: dir => write(dir, history, {...earlier, clips: [{...clip, blur: [{x: 2, y: 0, w: 0, h: 1}]}]})},
  'an unrecognized file in history': {file: '.studio/history/edit-latest.json', corrupt: dir => write(dir, '.studio/history/edit-latest.json', current)},
  'a near miss for an interrupted save': {file: history + '.old.tmp', corrupt: dir => write(dir, history + '.old.tmp', current)},
  'a link named like an interrupted save': {file: history + '.123-1700000000001.tmp', corrupt: dir => fs.symlink(path.join(source, history), path.join(dir, history + '.123-1700000000001.tmp'))},
  'unrestorable kept cut': {file: kept, corrupt: dir => write(dir, kept, {...named, name: '/'})},
  'nested file in recordings': {file: 'raw/nested', corrupt: dir => write(dir, 'raw/nested/clip.mp4', 'outside')},
  'linked edit': {file: 'edit.json', corrupt: async dir => {
    await fs.unlink(path.join(dir, 'edit.json'));
    await fs.symlink(path.join(source, 'edit.json'), path.join(dir, 'edit.json'));
  }},
  'linked history directory': {file: '.studio/history', corrupt: async dir => {
    await fs.rm(path.join(dir, '.studio/history'), {recursive: true});
    await fs.symlink(path.join(source, '.studio/history'), path.join(dir, '.studio/history'));
  }},
  'linked export': {file: 'out/link.mp4', corrupt: dir => fs.symlink(path.join(source, output), path.join(dir, 'out/link.mp4'))},
  'hardlinked recording': {file: 'raw/alias.mp4', corrupt: async dir => {
    await fs.copyFile(path.join(source, clip.src), path.join(dir, 'spare.mp4'));
    await fs.link(path.join(dir, 'spare.mp4'), path.join(dir, 'raw/alias.mp4'));
  }},
  'linked CapCut shot in a saved version': {file: 'capcut/shots/link.mp4', corrupt: async dir => {
    await write(dir, history, {...earlier, clips: [{...clip, src: 'capcut/shots/link.mp4'}]});
    await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
    await fs.symlink(path.join(source, clip.src), path.join(dir, 'capcut/shots/link.mp4'));
  }},
  'linked CapCut folder': {file: 'capcut/shots', corrupt: async dir => {
    await write(dir, 'edit.json', {...current, clips: [{...clip, src: 'capcut/shots/Interview.mp4'}]});
    await fs.mkdir(path.join(dir, 'capcut'));
    await fs.symlink(path.join(source, 'raw'), path.join(dir, 'capcut/shots'));
  }},
  'foreign manifest': {file: '.studio/library.json', corrupt: dir => write(dir, '.studio/library.json', {})},
  'foreign membership': {file: '.studio/membership.json', corrupt: dir => write(dir, '.studio/membership.json', {})},
  'foreign privacy ledger': {file: '.studio/protection.json', corrupt: dir => write(dir, '.studio/protection.json', {})},
};
for (const [name, {file, corrupt}] of Object.entries(corruptions)) {
  test('names the file and leaves the active library unchanged for ' + name, async t => {
    const dir = await copyOf(t);
    await corrupt(dir);
    await unchanged(dir, file);
  });
}

test('reports every file to fix at once', async t => {
  const dir = await copyOf(t);
  await write(dir, history, '{');
  await write(dir, kept, '{');
  await unchanged(dir, history, kept);
});

test('ignores interrupted saves and folders left by a stopped render or picture import', async t => {
  const dir = await copyOf(t);
  await write(dir, history + '.4242-1700000000009.tmp', '{"version": 2, "cl');
  await write(dir, '.studio/kept/.keep-00000000-0000-4000-8000-000000000003.tmp', '{');
  await write(dir, 'raw/.import-00000000-0000-4000-8000-000000000004', 'partial');
  await write(dir, 'music/.import-00000000-0000-4000-8000-000000000005.mp3', 'partial');
  await write(dir, 'sounds/.stereo-00000000-0000-4000-8000-000000000006.flac', 'partial');
  await write(dir, 'out/.render-a1B2c3/frame.png', 'partial');
  await write(dir, 'pictures/.read-a1B2c3/picture.png', 'partial');
  const result = await imports(dir);
  assert.deepEqual(counts(result), [1, 1, 1, 1, 1]);
  assert.equal(result.warnings.length, 2);
  assert.match(warned(result, history + '.4242-1700000000009.tmp'), /interrupted/);
  for (const file of ['.studio/history', '.studio/kept', 'raw', 'out', 'pictures', 'music', 'sounds']) {
    const names = await fs.readdir(projectPath(result.videoId, file));
    assert.ok(names.every(name => !/^\.|\.tmp$/.test(name)), names.join());
  }
});

test('an unplayable old export or unused recording stays in the original with a warning', async t => {
  const dir = await copyOf(t);
  await write(dir, 'out/broken.mp4', 'not a video');
  await write(dir, 'raw/broken.mov', 'not a video');
  await write(dir, 'raw/empty.mov', '');
  const result = await imports(dir);
  assert.deepEqual(counts(result), [1, 1, 1, 1, 1]);
  assert.equal(result.warnings.length, 3);
  for (const file of ['out/broken.mp4', 'raw/broken.mov', 'raw/empty.mov']) {
    assert.match(warned(result, file), /wasn’t copied/);
    await assert.rejects(fs.stat(projectPath(result.videoId, file)), {code: 'ENOENT'});
  }
  assert.deepEqual((await listExports(result.videoId)).map(item => item.file), [output]);
});

test('accepts an untrimmed shot of a recording whose sound outlasts its picture', async t => {
  const dir = await copyOf(t);
  const file = path.join(dir, 'raw/long.mov');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=32x32:r=30:d=1', '-f', 'lavfi', '-i', 'anullsrc=d=1.3', '-c:a', 'pcm_s16le', file]);
  const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));
  assert.ok(duration > 1.2);
  const whole = {...clip, src: 'raw/long.mov', out: duration}; // the length the browser editor gives a new shot
  await write(dir, 'edit.json', {...current, clips: [whole]});
  await write(dir, history, {...earlier, clips: [whole]});
  assert.deepEqual((await imports(dir)).warnings, []);
});

test('names an exports folder it cannot read', async t => {
  const dir = await copyOf(t);
  await fs.chmod(path.join(dir, 'out'), 0);
  try {
    await unchanged(dir, '“out”');
  } finally {
    await fs.chmod(path.join(dir, 'out'), 0o700);
  }
});

test('names the files it does not carry over from a media folder', async t => {
  const dir = await copyOf(t);
  for (const file of ['out/still-0.50s.png', 'out/old/first.mp4', 'raw/notes.txt', 'capcut/shots/unused.mp4', 'capcut/shots/cover.png', 'capcut/shots/old/a.mp4']) await write(dir, file, 'x');
  const result = await imports(dir);
  assert.match(warned(result, 'out'), /2 .*old.*still-0\.50s\.png/);
  assert.match(warned(result, 'raw'), /notes\.txt/);
  assert.match(warned(result, 'capcut/shots'), /2 other items weren’t copied: cover\.png, old\/.*unused\.mp4/);
});

// The saved cut is still whole. Only what it plays is gone, as it already was in the browser editor.
const absences: Record<string, {file: string; saved: string; change: (dir: string) => Promise<void>}> = {
  'original': {file: 'raw/gone.mov', saved: history, change: dir => write(dir, history, {...earlier, clips: [{...earlier.clips[0], src: 'raw/gone.mov'}]})},
  'recording cut shorter': {file: clip.src, saved: history, change: dir => write(dir, history, {...earlier, clips: [{...clip, out: 9}]})},
  'music': {file: music, saved: history, change: remove(music)},
  'whole picture': {file: whole, saved: history, change: remove(whole)},
  'sound': {file: effect, saved: kept, change: remove(effect)},
};
for (const [name, {file, saved, change}] of Object.entries(absences)) {
  test('keeps an older cut with a warning when it has lost its ' + name, async t => {
    const dir = await copyOf(t);
    await change(dir);
    const result = await imports(dir);
    assert.deepEqual(counts(result), [1, 1, 1, 1, 1]);
    assert.match(warned(result, file), saved === kept ? /1 named cut/ : /1 saved version/);
    assert.deepEqual(await fs.readFile(projectPath(result.videoId, saved)), await fs.readFile(path.join(dir, saved)));
  });
}

test('a mask on a missing original still protects that recording after reopening', async t => {
  const dir = await copyOf(t);
  await write(dir, history, {...earlier, clips: [{...earlier.clips[0], src: 'raw/gone.mov'}]});
  const {videoId} = await imports(dir);
  assert.deepEqual((await sourcePrivacyRules(videoId)).map(rule => rule.src), ['raw/gone.mov']);
  assert.ok((await protectedSourceFor(videoId))('raw/gone.mov'));
});

test('moves CapCut shots into the recordings without touching anything else in a cut', async t => {
  const dir = await copyOf(t);
  const shot = 'capcut/shots/Interview.mp4'; // the name of a different recording
  const reserved = 'capcut/shots/gone.mp4'; // the name of an original only an older cut remembers
  const lost = 'capcut/shots/lost.mp4';
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  for (const [file, color] of [[shot, 'red'], [reserved, 'blue']]) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=32x32:r=30:d=1`, path.join(dir, file)]);
  }
  const mask = {x: 0, y: 0, w: 0.5, h: 0.5, from: 0, to: 0.5};
  const at = (src: string, was: string, more = {}) => ({
    ...clip, src, blur: [{...mask, was: {[was]: {from: 0.1, future: shot}}, track: 7}], future: {src: shot}, ...more,
  });
  const cut = (map: (src: string) => string) => ({...current, notes: 'From ' + shot, clips: [at(map(shot), clip.src), at(clip.src, map(shot), {id: 'b'})]});
  const version = (map: (src: string) => string) => ({...earlier, clips: [at(map(reserved), 'raw/gone.mov'), at(map(lost), map(reserved), {id: 'b'})]});
  const opening = (map: (src: string) => string) => ({...named, edit: {...named.edit, clips: [at(map(shot), map(lost))]}});
  const same = (src: string): string => src;
  await write(dir, 'edit.json', cut(same));
  await write(dir, history, version(same));
  await write(dir, kept, opening(same));

  const result = await imports(dir);
  assert.deepEqual(counts(result), [3, 1, 1, 1, 1]);
  assert.match(warned(result, lost), /1 saved version/);
  const names: Record<string, string> = {[shot]: 'raw/Interview-2.mp4', [reserved]: 'raw/gone-2.mp4', [lost]: 'raw/lost.mp4'};
  const moved = (src: string): string => names[src] ?? src;
  const read = async (file: string): Promise<unknown> => JSON.parse(await fs.readFile(projectPath(result.videoId, file), 'utf8'));
  assert.deepEqual(await read('edit.json'), cut(moved));
  assert.deepEqual(await read(history), version(moved));
  assert.deepEqual(await read(kept), opening(moved));
  for (const file of [shot, reserved]) {
    assert.deepEqual(await fs.readFile(projectPath(result.videoId, moved(file))), await fs.readFile(path.join(dir, file)));
  }
  assert.deepEqual((await getVersion(result.videoId, '1700000000001')).clips.map(item => item.src), [names[reserved], names[lost]]);
  assert.equal((await getKeptCut(result.videoId, '1700000000002')).clips[0].src, names[shot]);
  const hidden = await protectedSourceFor(result.videoId);
  for (const src of [clip.src, ...Object.values(names)]) assert.ok(hidden(src), src);
  assert.ok(!hidden('raw/other.mp4'));
});

test('a shot identical to a masked recording is protected with it, even with a lone mask in place of a list', async t => {
  const dir = await copyOf(t);
  const shot = 'capcut/shots/copy.mp4';
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  await fs.copyFile(path.join(dir, clip.src), path.join(dir, shot));
  await write(dir, history, {...earlier, clips: [{...clip, blur: {x: 0, y: 0, w: 0.5, h: 0.5, was: {[shot]: {}}}}]});
  const {videoId} = await imports(dir);
  assert.ok((await protectedSourceFor(videoId))('raw/copy.mp4'));
  const saved = JSON.parse(await fs.readFile(projectPath(videoId, history), 'utf8'));
  assert.deepEqual(saved.clips[0].blur, {x: 0, y: 0, w: 0.5, h: 0.5, was: {'raw/copy.mp4': {}}});
});

test('a media checker that cannot start is never taken for unplayable files', async t => {
  const dir = await copyOf(t);
  const {PATH} = process.env;
  t.after(() => {process.env.PATH = PATH;});
  process.env.PATH = path.join(root, 'nowhere');
  await unchanged(dir, 'media checker');
});

test('names a CapCut shot that changed after it was verified', async t => {
  const dir = await copyOf(t);
  const shot = 'capcut/shots/late.mp4';
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  await fs.copyFile(path.join(dir, clip.src), path.join(dir, shot));
  await write(dir, 'edit.json', {...current, clips: [{...clip, src: shot}]});
  const writeFile = fs.writeFile;
  t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
    await writeFile(...args);
    if (String(args[0]).endsWith('/.importing')) await fs.appendFile(path.join(dir, shot), 'more');
  });
  await unchanged(dir, shot, /changed/);
});

test('warns when a masked recording and a CapCut shot share a name', async t => {
  const dir = await copyOf(t);
  const shot = 'capcut/shots/interview.mp4';
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32:r=30:d=1', path.join(dir, shot)]);
  await write(dir, 'edit.json', {...current, clips: [clip, {...clip, id: 'b', src: shot}]});
  assert.match(warned(await imports(dir), shot), /mask/);
});

function shotFile(dir: string, file: string, color: string): void {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=32x32:r=30:d=1`, path.join(dir, file)]);
}
const half = {x: 0, y: 0, w: 0.5, h: 0.5, from: 0, to: 0.5};
const full = {x: 0, y: 0, w: 1, h: 1, from: 0, to: 0.5};
const cutOf = (src: string, blur?: typeof half): EditDoc => ({...blank, version: 2, texts: [], clips: [{...clip, src, ...(blur ? {blur: [blur]} : {})}]});

test('a graded CapCut shot needs a full-frame mask where its original has one, and an identical one only the same mask', async t => {
  const dir = await copyOf(t);
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  const [graded, exact] = ['capcut/shots/Interview.mp4', 'capcut/shots/exact.mp4'];
  shotFile(dir, graded, 'gray');
  await fs.copyFile(path.join(dir, clip.src), path.join(dir, exact));
  await write(dir, 'edit.json', {...current, clips: [clip, {...clip, id: 'b', src: graded}, {...clip, id: 'c', src: exact}]});
  const {videoId} = await imports(dir);
  const moved = 'raw/Interview-2.mp4';
  assert.ok((await protectedSourceFor(videoId))(moved));
  await assert.rejects(assertSourcePrivacy(videoId, cutOf(moved)), /full frame/);
  await assert.rejects(assertSourcePrivacy(videoId, cutOf(moved, half)), /full frame/);
  await assertSourcePrivacy(videoId, cutOf(moved, full));
  await assert.rejects(assertSourcePrivacy(videoId, cutOf('raw/exact.mp4')), /Copy the privacy mask/);
  await assertSourcePrivacy(videoId, cutOf('raw/exact.mp4', half));
});

test('a mask added after the import, or after its original was lost, still covers the shot that shared its name', async t => {
  const dir = await copyOf(t);
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  shotFile(dir, 'capcut/shots/gone.mp4', 'gray');
  await write(dir, 'edit.json', {...current, clips: [{...clip, src: 'capcut/shots/gone.mp4'}]});
  await write(dir, history, {...earlier, clips: [{...clip, src: 'raw/gone.mov'}]});
  const {videoId} = await imports(dir);
  assert.ok(!(await protectedSourceFor(videoId))('raw/gone-2.mp4'));
  await registerSourcePrivacy(videoId, cutOf('raw/gone.mov', half));
  assert.ok((await protectedSourceFor(videoId))('raw/gone-2.mp4'));
  await assert.rejects(assertSourcePrivacy(videoId, cutOf('raw/gone-2.mp4', half)), /full frame/);
});

test('a mask’s history ties a moved shot to the recording it replaced, but never two recordings that stay', async t => {
  const dir = await copyOf(t);
  await fs.mkdir(path.join(dir, 'capcut/shots'), {recursive: true});
  shotFile(dir, 'capcut/shots/graded.mp4', 'gray');
  shotFile(dir, 'raw/camera.mp4', 'red');
  shotFile(dir, 'raw/unrelated.mp4', 'blue');
  await write(dir, history, blank);
  await write(dir, 'edit.json', {...current, clips: [
    {...clip, src: 'capcut/shots/graded.mp4', blur: [{...half, was: {'raw/camera.mp4': {from: 0.2}, '../bad.mp4': {}}}]},
    {...clip, id: 'b', blur: [{...half, was: {'raw/unrelated.mp4': {}}}]},
  ]});
  const hidden = await protectedSourceFor((await imports(dir)).videoId);
  assert.deepEqual(['raw/graded.mp4', 'raw/camera.mp4', clip.src, 'raw/unrelated.mp4'].map(hidden), [true, true, true, false]);
});

test('an older cut that lost its original can be restored and saved, and a file put in its place is never trusted', async t => {
  const dir = await copyOf(t);
  const lost = 'raw/gone.mov';
  await write(dir, history, {...earlier, clips: [{...clip, src: lost}, {...clip, id: 'b', src: 'raw/interview.MP4'}]});
  const {videoId, projectId} = await imports(dir);
  const restored = await getVersion(videoId, '1700000000001');
  const now = current as unknown as EditDoc;
  await validateRecordingChanges(videoId, restored, now);
  await assert.rejects(validateRecordingChanges(videoId, cutOf('raw/INTERVIEW.mp4'), now));
  await assert.rejects(validateRecordingChanges(videoId, cutOf('raw/never.mov'), now));

  const placeholder = (await desktopMedia(projectId)).filter(item => item.missing);
  assert.deepEqual(placeholder.map(item => [item.src, item.unverified]), [[lost, true]]); // once per name, whatever its case
  shotFile(dir, 'planted.mov', 'red');
  await fs.copyFile(path.join(dir, 'planted.mov'), projectPath(projectId, lost));
  await initializeDesktopLibrary();
  await assert.rejects(requireDesktopSource(projectId, lost));
  await assert.rejects(requireDesktopSource(videoId, lost));
  await assert.rejects(mediaById(projectId, placeholder[0].id));
  assert.ok((await desktopMedia(projectId)).some(item => item.src === lost && item.missing && item.unverified));
  assert.ok(!(await videoMedia(videoId, undefined, {...restored, clips: [restored.clips[0]]})).some(item => item.src === lost));
  // New footage with that name gets another one, so the old cut never starts playing it.
  const added = await importDesktopMedia(videoId, 'gone.mov', Readable.from([await fs.readFile(path.join(dir, 'planted.mov'))]));
  assert.notEqual(added.src, lost);
  assert.ok(!((await desktopLibrary()).videos.find(item => item.id === videoId) as DesktopVideo).mediaIds.includes(placeholder[0].id));
});

test('the dialog accepts verified warnings and refuses a reply it cannot trust', async t => {
  const reply = {projectId: 'import-a', videoId: 'import-a', media: 1, versions: 0, comments: 0, keptCuts: 0, exports: 0};
  const warnings = [{file: 'raw/gone.mov', message: 'Missing.'}];
  const ask = (body: unknown): Promise<MigrationResult | null> => {
    t.mock.method(globalThis, 'fetch', async () => Response.json(body));
    return requestImport(new AbortController().signal);
  };
  assert.deepEqual(await ask({...reply, warnings}), {...reply, warnings});
  assert.deepEqual(await ask(reply), {...reply, warnings: []});
  await assert.rejects(ask({...reply, warnings: [{file: 1}]}), /confirm the import/);
});

test('rejects relative paths, a linked project, the active library and its ancestors', async () => {
  const link = path.join(root, 'alias');
  await fs.symlink(source, link);
  for (const dir of ['Interview', link, previous, VIDEOS, root]) await unchanged(dir);
});

test('accepts a version 1 project with no optional folders and leaves the original JSON intact', async () => {
  const dir = path.join(root, 'First edit');
  const old = {version: 1, width: 1080, height: 1920, fps: 30, clips: [{...clip, id: 1, caption: 'One'}], future: 77};
  await write(dir, 'edit.json', old);
  await fs.mkdir(path.join(dir, 'raw'));
  await fs.copyFile(path.join(source, clip.src), path.join(dir, clip.src));
  const result = await importBrowserProject(dir);
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath(result.videoId, 'edit.json'), 'utf8')), old);
  assert.equal(result.media, 1);
  assert.equal(result.versions + result.comments + result.keptCuts + result.exports, 0);
});

for (const fault of ['disk full', 'changed source', 'same-size copy corruption']) {
  test('rolls back the private stage on ' + fault, async t => {
    const dir = await fs.mkdtemp(path.join(root, 'fault-'));
    await write(dir, 'edit.json', blank);
    const utimes = fs.utimes;
    let injected = false;
    t.mock.method(fs, 'utimes', async (...args: Parameters<typeof fs.utimes>) => {
      await utimes(...args);
      const file = String(args[0]);
      if (!file.startsWith(path.join(VIDEOS, '.import-')) || !file.endsWith('edit.json')) return;
      injected = true;
      if (fault === 'disk full') throw Object.assign(new Error('no space'), {code: 'ENOSPC'});
      if (fault === 'changed source') await write(dir, 'edit.json', {...blank, notes: 'later'});
      if (fault === 'same-size copy corruption') await fs.writeFile(file, JSON.stringify({...blank, fps: 31}));
    });
    await unchanged(dir, ...(fault === 'disk full' ? [/space/] : []), 'edit.json');
    assert.ok(injected);
  });
}

// The very last time the import reads a document, before and after it is moved into the library.
for (const [name, inLibrary, reads] of [['in the stage', false, 2], ['once in the library', true, 1]] as const) {
  test('refuses a document that changed right after its last verified read ' + name, async t => {
    const dir = await copyOf(t);
    const readFile = fs.readFile;
    let count = 0;
    t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
      const data = await readFile(...args);
      const file = String(args[0]);
      const project = path.relative(VIDEOS, file).split(path.sep);
      if (project[1] === 'edit.json' && project[0].startsWith(inLibrary ? 'import-' : '.import-') && ++count === reads) {
        const {atime, mtime} = await fs.stat(file);
        await fs.writeFile(file, String(data).replace('Check timing', 'Other timing'));
        await fs.utimes(file, atime, mtime);
      }
      return data;
    });
    const copy = await retainedStage(t, dir);
    assert.match(await fs.readFile(path.join(copy, 'edit.json'), 'utf8'), /Other timing/);
    assert.ok(count >= reads);
  });
}

test('failed final publication rolls back membership, privacy and moved files before reopening', async t => {
  const unlink = fs.unlink;
  let failedId = '';
  t.mock.method(fs, 'unlink', async (file: Parameters<typeof fs.unlink>[0]) => {
    if (String(file).endsWith('/.importing') && path.basename(path.dirname(String(file))).startsWith('import-')) {
      failedId = path.basename(path.dirname(String(file)));
      throw Object.assign(new Error('interrupted'), {code: 'EIO'});
    }
    return unlink(file);
  });
  await unchanged(source);
  assert.match(failedId, /^import-/);
  await initializeDesktopLibrary();
  assert.throws(() => projectPath(failedId));
});

test('restart excludes a partially promoted project until the marker is removed', async () => {
  const id = 'import-10000000-0000-4000-8000-000000000001';
  const dir = path.join(VIDEOS, id);
  await write(dir, '.importing', '');
  await write(dir, 'edit.json', blank);
  await initializeDesktopLibrary();
  assert.throws(() => projectPath(id));
  assert.ok(!(await desktopLibrary()).projects.some(project => project.id === id));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'edit.json'), 'utf8')), blank);
});

for (const fault of ['private file', 'modified document', 'replaced stage']) {
  test('rejects a queued import with a ' + fault, async t => {
    const dir = await fs.mkdtemp(path.join(root, 'tampering-'));
    await write(dir, 'edit.json', blank);
    const writeFile = fs.writeFile;
    let stage = '';
    t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
      await writeFile(...args);
      if (!String(args[0]).endsWith('/.importing')) return;
      stage = path.join(VIDEOS, (await fs.readdir(VIDEOS)).find(file => file.startsWith('.import-'))!);
      if (fault === 'replaced stage') {
        await fs.rename(stage, path.join(dir, 'moved'));
        await fs.mkdir(stage);
        await writeFile(path.join(stage, 'edit.json'), JSON.stringify(blank));
      }
      if (fault === 'private file') await writeFile(path.join(stage, 'secret.txt'), 'private');
      if (fault === 'modified document') await writeFile(path.join(stage, 'edit.json'), JSON.stringify({...blank, fps: 31}));
    });
    assert.equal(await retainedStage(t, dir), stage);
    assert.ok(stage);
    if (fault === 'private file') assert.equal(await fs.readFile(path.join(stage, 'secret.txt'), 'utf8'), 'private');
    const expected = fault === 'modified document' ? {...blank, fps: 31} : blank;
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(stage, 'edit.json'), 'utf8')), expected);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'edit.json'), 'utf8')), blank);
  });
}

test('a standalone JPEG imports as one picture and a renamed PNG cannot pass as a JPEG', async () => {
  const dir = await fs.mkdtemp(path.join(root, 'poster-'));
  const file = 'pictures/poster-3152abcd.jpg';
  const image = path.join(dir, file);
  await write(dir, 'edit.json', graphicsOnly(file));
  await fs.mkdir(path.dirname(image));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240', '-frames:v', '1', '-q:v', '2', image]);
  const imported = await imports(dir);
  assert.deepEqual(imported.warnings, []);
  assert.deepEqual(await fs.readFile(projectPath(imported.videoId, file)), await fs.readFile(image));
  await fs.copyFile(path.join(source, picture), image);
  await unchanged(dir, file, /current cut needs it/);
  await fs.writeFile(image, Buffer.from([255, 216, 255]));
  await unchanged(dir, file, /current cut needs it/);
});
