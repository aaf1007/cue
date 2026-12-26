import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const root = await mkdtemp(path.join(tmpdir(), 'cue-words-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {cachedSpeech} = await import('../server/speech.ts');
const video = path.join(root, 'videos/demo');
const src = 'raw/speech.mp4';
const file = path.join(video, src);
const cache = path.join(video, '.studio/speech.json');
await mkdir(path.dirname(file), {recursive:true});
await mkdir(path.dirname(cache), {recursive:true});
await writeFile(file, 'fixture');
const {size, mtimeMs} = await stat(file);
const key = 'raw:' + size + ':' + mtimeMs;
const words = [{from: 1, to: 1.2, text: 'Once'}];

test('Library search reads only current local speech and never starts recognition or writes a cache', async () => {
  assert.deepEqual(await cachedSpeech('demo', src), []);
  await assert.rejects(stat(cache), {code:'ENOENT'});
  const raw = JSON.stringify({[src]: {key, words}});
  await writeFile(cache, raw);
  assert.deepEqual(await cachedSpeech('demo', src), words);
  await writeFile(file, 'changed fixture');
  assert.deepEqual(await cachedSpeech('demo', src), []);
  assert.equal(await readFile(cache, 'utf8'), raw);
});

test('invalid source and stale or malformed word data cannot supply outgoing speech', async () => {
  await assert.rejects(cachedSpeech('demo', 'raw/../edit.json'), /recording/i);
  const current = await stat(file);
  const key = 'raw:' + current.size + ':' + current.mtimeMs;
  await writeFile(cache, JSON.stringify({[src]:{key, words:[{from:1, to:0, text:'bad'}]}}));
  assert.deepEqual(await cachedSpeech('demo', src), []);
});
