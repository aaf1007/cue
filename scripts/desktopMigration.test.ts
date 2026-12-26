import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-browser-import-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = path.join(root, 'desktop');
process.env.STUDIO_STATE = path.join(root, 'state');
process.env.CUE_DESKTOP_ROOT = path.join(root, 'app');
const {VIDEOS, projectPath} = await import('../server/paths.ts');
const {desktopLibrary, initializeDesktopLibrary} = await import('../server/desktopLibrary.ts');
const {importBrowserProject} = await import('../server/desktopMigration.ts');
const {getVersion} = await import('../server/versions.ts');
const {getKeptCut} = await import('../server/keptCuts.ts');
const {listExports} = await import('../server/exports.ts');
const {protectedSourceFor} = await import('../server/sourcePrivacy.ts');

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
  assert.deepEqual(result, {projectId: id, videoId: id, media: 1, versions: 1, comments: 1, keptCuts: 1, exports: 1});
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

async function unchanged(dir: string): Promise<void> {
  const before = await desktopLibrary();
  const folders = await fs.readdir(VIDEOS);
  await assert.rejects(importBrowserProject(dir), error => error instanceof Error && !error.message.includes(root));
  assert.deepEqual(await fs.readdir(VIDEOS), folders);
  assert.deepEqual(await desktopLibrary(), before);
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath('previous', 'edit.json'), 'utf8')), blank);
}

const corruptions: Record<string, (dir: string) => Promise<void>> = {
  'no current edit': dir => fs.unlink(path.join(dir, 'edit.json')),
  'unsafe current source': dir => write(dir, 'edit.json', {...current, clips: [{...clip, src: 'raw/../edit.json'}]}),
  'duplicate clips': dir => write(dir, 'edit.json', {...current, clips: [clip, clip]}),
  'duplicate comments': dir => write(dir, 'edit.json', {...current, comments: [...current.comments, ...current.comments]}),
  'invalid comment': dir => write(dir, 'edit.json', {...current, comments: [{id: 'n'}]}),
  'missing original despite a proxy': dir => fs.unlink(path.join(dir, clip.src)),
  'unreadable recording': dir => write(dir, clip.src, 'broken'),
  'damaged version': dir => write(dir, history, '{'),
  'an original missing from history only': dir => write(dir, history, {...earlier, clips: [{...clip, src: 'raw/gone.mov'}]}),
  'unrestorable kept cut': dir => write(dir, kept, {...named, name: '/'}),
  'missing music in history': dir => fs.unlink(path.join(dir, music)),
  'missing whole image in history': dir => fs.unlink(path.join(dir, whole)),
  'missing sound in kept cut': dir => fs.unlink(path.join(dir, effect)),
  'nested file in recordings': dir => write(dir, 'raw/nested/clip.mp4', 'outside'),
  'linked edit': async dir => {
    await fs.unlink(path.join(dir, 'edit.json'));
    await fs.symlink(path.join(source, 'edit.json'), path.join(dir, 'edit.json'));
  },
  'linked history directory': async dir => {
    await fs.rm(path.join(dir, '.studio/history'), {recursive: true});
    await fs.symlink(path.join(source, '.studio/history'), path.join(dir, '.studio/history'));
  },
  'linked export': dir => fs.symlink(path.join(source, output), path.join(dir, 'out/link.mp4')),
  'hardlinked recording': dir => fs.link(path.join(source, clip.src), path.join(dir, 'raw/alias.mp4')),
  'foreign manifest': dir => write(dir, '.studio/library.json', {}),
  'foreign membership': dir => write(dir, '.studio/membership.json', {}),
  'foreign privacy ledger': dir => write(dir, '.studio/protection.json', {}),
};
for (const [name, corrupt] of Object.entries(corruptions)) {
  test('leaves the active library unchanged for ' + name, async t => {
    const dir = await fs.mkdtemp(path.join(root, 'copy-'));
    t.after(() => fs.rm(dir, {recursive: true, force: true}));
    await fs.cp(source, dir, {recursive: true});
    await corrupt(dir);
    await unchanged(dir);
  });
}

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
    await unchanged(dir);
    assert.ok(injected);
  });
}

test('failed final publication rolls back membership, privacy and moved files before reopening', async t => {
  const unlink = fs.unlink;
  let failedId = '';
  t.mock.method(fs, 'unlink', async (file: Parameters<typeof fs.unlink>[0]) => {
    if (String(file).endsWith('/.importing')) {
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
    const before = await desktopLibrary();
    const folders = await fs.readdir(VIDEOS);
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
    await assert.rejects(importBrowserProject(dir));
    assert.ok(stage);
    if (fault === 'replaced stage') {
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(stage, 'edit.json'), 'utf8')), blank);
      await fs.rm(stage, {recursive: true});
    }
    assert.deepEqual(await desktopLibrary(), before);
    assert.deepEqual(await fs.readdir(VIDEOS), folders);
  });
}
