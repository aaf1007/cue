import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-media-owners-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
process.env.CUE_DESKTOP_ROOT = root;
process.env.STUDIO_STATE = path.join(root, 'state');
const {VIDEOS, mediaOwner, projectPath, setDesktopMediaOwners} = await import('../server/paths.ts');
await fs.mkdir(path.join(VIDEOS, 'proj', 'raw'), {recursive: true});

test('only registered siblings share source paths, other files always use the video ID', () => {
  assert.throws(() => projectPath('v-720e6c3f-0446-4533-ab42-82e003ee12ca', 'raw'));
  setDesktopMediaOwners(new Map([['proj', 'proj'], ['a', 'proj'], ['b', 'proj']]));
  assert.equal(mediaOwner('a'), 'proj');
  for (const rel of ['raw', 'raw/a.mov', 'mezz/a.mp4', 'thumbs/a.jpg', 'mattes/m.mp4', 'proxies/by-source/p.mp4', '.studio/probe.json', '.studio/speech.json']) {
    assert.equal(projectPath('a', rel), projectPath('b', rel));
    assert.equal(projectPath('a', rel), path.join(VIDEOS, 'proj', rel));
  }
  for (const rel of ['', 'raws', 'sounds/a.wav', 'music/a.mp3', 'pictures/a.jpg', 'edit.json', 'out', '.studio/history', '.studio/kept', '.studio/turns', '.studio/sound-speech.json']) {
    assert.equal(projectPath('a', rel), path.join(VIDEOS, 'a', rel));
    assert.notEqual(projectPath('a', rel), projectPath('b', rel));
  }
  for (const id of ['A', 'unknown', '../a', 'a/b', 'constructor', '__proto__']) {
    assert.throws(() => mediaOwner(id));
    assert.throws(() => projectPath(id, 'edit.json'));
  }
  for (const rel of ['/etc/passwd', 'raw/../edit.json', 'raw//a.mov', 'raw/./a.mov', 'raw/../../b', 'raw\\a.mov']) {
    assert.throws(() => projectPath('a', rel));
  }
});

test('rejects links within the library, including on parent folders and hardlinked files', async () => {
  setDesktopMediaOwners(new Map([['proj', 'proj'], ['a', 'proj']]));
  const src = path.join(VIDEOS, 'proj', 'raw', 'a.mp4');
  await fs.writeFile(src, 'fake');
  await fs.symlink(src, path.join(VIDEOS, 'proj', 'raw', 'b.mp4'));
  await fs.symlink(path.dirname(src), path.join(VIDEOS, 'proj', 'proxies'));
  assert.throws(() => projectPath('a', 'raw/b.mp4'));
  assert.throws(() => projectPath('a', 'proxies/a.mp4'));
  assert.equal(projectPath('a', 'raw/a.mp4'), src);
  await fs.link(src, path.join(root, 'link.mp4'));
  assert.throws(() => projectPath('a', 'raw/a.mp4'));
});
