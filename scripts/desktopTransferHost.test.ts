import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {chooseBrowserProject, isChooserRequest, saveCopyOptions} from '../desktop/import.ts';

const directory = await mkdtemp(path.join(tmpdir(), 'cue-selection-'));
after(() => rm(directory, {recursive:true, force:true}));
const request = {type:'choose-browser-project', id:randomUUID()};

test('the chooser accepts a nonce only, never a supplied path or dialog options', () => {
  assert.ok(isChooserRequest(request));
  assert.ok(isChooserRequest({...request, type:'choose-skill-folder'}));
  assert.equal(isChooserRequest({...request, type:'choose-skill-folder', directory}), false);
  for (const invalid of [null, {}, {activeExports:1}, {...request, id:'123'}, {...request, directory},
    {...request, defaultPath:directory}, {...request, type:'browser-project'}]) {
    assert.equal(isChooserRequest(invalid), false);
  }
});

test('a native choice is limited to a single absolute directory, with explicit cancellation', async () => {
  const choice = {canceled:false, filePaths:[directory]};
  const current = () => true;
  const selected = {type:'browser-project', id:request.id, directory};
  assert.deepEqual(await chooseBrowserProject(request.id, async () => choice, current), selected);
  assert.deepEqual(await chooseBrowserProject(request.id, async () => ({...choice, canceled:true}), current),
    {...selected, directory:null});
  for (const filePaths of [[], [directory, directory], ['relative'], ['/'], [directory + '/..'], [directory + '\0'], ['/' + 'a'.repeat(4096)]]) {
    assert.deepEqual(await chooseBrowserProject(request.id, async () => ({...choice, filePaths}), current),
      {type:'browser-project', id:request.id});
  }
});

test('lost editor, stale window or dialog failure never sends a path', async () => {
  const failed = {type:'browser-project', id:request.id};
  let current = true;
  const open = async () => { current = false; return {canceled:false, filePaths:[directory]}; };
  assert.deepEqual(await chooseBrowserProject(request.id, open, () => current), failed);
  assert.deepEqual(await chooseBrowserProject(request.id, async () => {throw new Error(directory);}, () => true), failed);
  let opened = false;
  assert.deepEqual(await chooseBrowserProject(request.id, async () => {opened = true; return open();}, () => false), failed);
  assert.equal(opened, false);
});

test('Save a Copy offers native format filters without forcing a directory', () => {
  for (const extension of ['png', 'mp4', 'mov']) {
    const options = saveCopyOptions('My cut.' + extension);
    assert.equal(options?.title, 'Save a Copy');
    assert.deepEqual(options?.filters?.[0].extensions, [extension]);
    assert.equal(options?.defaultPath, undefined);
  }
  assert.equal(saveCopyOptions('captions.vtt'), undefined);
  assert.equal(saveCopyOptions('clip.webm'), undefined);
  assert.equal(saveCopyOptions('My cut.MOV')?.filters?.[0].name, 'QuickTime movie');
});
