// Which file the still and overlay scripts read for each clip. Small text files in a temp folder stand
// in for footage, and what each URL serves shows which one was chosen.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'cue-still-')));
const library = path.join(temp, 'library/videos');
const sandbox = path.join(temp, 'sandbox/videos');
for (const videos of [library, sandbox]) mkdirSync(videos, {recursive: true});
after(() => rmSync(temp, {recursive: true, force: true}));

// `seconds` moves the file's change time from now.
function put(videos: string, rel: string, content: string, seconds = 0): void {
  const file = path.join(videos, 'trip', rel);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, content);
  const modified = new Date(Date.now() + seconds * 1000);
  utimesSync(file, modified, modified);
}

const READ = `
  const {renderUrls, serveVideos} = await import(${JSON.stringify(new URL('./render-lib.ts', import.meta.url).href)});
  const [videos, sources] = JSON.parse(process.argv[1]);
  const media = await serveVideos(videos);
  const clips = sources.map((src, i) => ({id: String(i), src, in: 0, out: 1}));
  const served = {};
  for (const [src, url] of Object.entries(await renderUrls(videos, 'trip', {fps: 30, clips, texts: []}, media.origin))) {
    const response = await fetch(url);
    const body = await response.text();
    served[src] = response.ok ? body : null;
  }
  media.close();
  process.stdout.write(JSON.stringify(served));
`;

// What each source serves, or null for a 404. A child process, so the library is set for it alone.
function served(videos: string, sources: string[]): Record<string, string | null> {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', READ, JSON.stringify([videos, sources])], {
    env: {...process.env, STUDIO_REPO: path.dirname(library)}, encoding: 'utf8',
  });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test('the configured library reads the same copy as an export', () => {
  put(library, 'raw/clip # café?.mp4', 'new recording');
  put(library, 'mezz/clip # café?.mp4', 'old export', -60);
  put(library, 'raw/graded.mov', 'recording');
  put(library, 'mezz/graded.mp4', 'fresh export', 60);
  put(library, 'mezz/archived.mp4', 'archived export');
  put(library, 'raw/failed.mov', 'recording');
  put(library, 'mezz/failed.mp4', '', 60);
  put(library, 'capcut/shots/graded.mp4', 'shot');
  assert.deepEqual(served(library, [
    'raw/clip # café?.mp4', 'raw/graded.mov', 'raw/archived.mov', 'raw/failed.mov', 'capcut/shots/graded.mp4', 'raw/clip # café?.mp4',
  ]), {
    'raw/clip # café?.mp4': 'new recording',
    'raw/graded.mov': 'fresh export',
    'raw/archived.mov': 'archived export',
    'raw/failed.mov': 'recording',
    'capcut/shots/graded.mp4': 'shot',
  });
  const link = path.join(temp, 'link');
  symlinkSync(library, link, 'dir');
  assert.deepEqual(served(link, ['raw/graded.mov']), {'raw/graded.mov': 'fresh export'});
});

test('a separate folder reads the recording, or its archived copy once the recording is gone', () => {
  put(sandbox, 'raw/clip # café?.mp4', 'new recording');
  put(sandbox, 'mezz/clip # café?.mp4', 'old export', -60);
  put(sandbox, 'raw/graded.mov', 'recording');
  put(sandbox, 'mezz/graded.mp4', 'fresh export', 60);
  put(sandbox, 'mezz/gone # 50%?.mp4', 'archived export');
  put(sandbox, 'mezz/failed.mp4', '');
  put(sandbox, 'raw/blank.mov', '');
  put(sandbox, 'mezz/blank.mp4', 'some export');
  assert.deepEqual(served(sandbox, [
    'raw/clip # café?.mp4', 'raw/graded.mov', 'raw/gone # 50%?.mov', 'raw/gone # 50%?.mov', 'raw/failed.mov', 'raw/blank.mov',
    'capcut/shots/graded.mp4',
  ]), {
    'raw/clip # café?.mp4': 'new recording',
    'raw/graded.mov': 'recording',
    'raw/gone # 50%?.mov': 'archived export',
    'raw/failed.mov': null,
    'raw/blank.mov': '',
    'capcut/shots/graded.mp4': null,
  });
});

test('an archived copy that could belong to two recordings is not used', () => {
  put(sandbox, 'raw/Take.mp4', 'another recording');
  put(sandbox, 'mezz/take.mp4', 'some export');
  put(sandbox, 'mezz/pair.mp4', 'some export');
  assert.deepEqual(served(sandbox, ['raw/take.mov', 'raw/pair.mov', 'raw/pair.mp4']), {
    'raw/take.mov': null, 'raw/pair.mov': null, 'raw/pair.mp4': null,
  });
});

test('a separate folder never reads the configured library', () => {
  for (const name of ['shared', 'live']) {
    put(library, `raw/${name}.mov`, 'live recording');
    put(library, `mezz/${name}.mp4`, 'live export', 60);
  }
  put(sandbox, 'raw/shared.mov', 'sandbox recording');
  assert.deepEqual(served(sandbox, ['raw/shared.mov', 'raw/live.mov']), {'raw/shared.mov': 'sandbox recording', 'raw/live.mov': null});
});

test('an archived graphics-only version resolves the picture inside a nested layer', async () => {
  const {renderUrls} = await import('./render-lib.ts');
  const {emptyEdit} = await import('../shared/types.ts');
  const src = 'pictures/mark-aabbccdd.png';
  const urls = await renderUrls(sandbox, 'trip', {...emptyEdit(), texts: [], scenes: [{
    version: 1, name: 'Opening', id: 'opening', from: 0, frames: 10,
    layers: [{id: 'group', type: 'group', layers: [{id: 'logo', type: 'image', src, width: 120, height: 120}]}],
  }]}, 'http://127.0.0.1:4000');
  assert.match(urls[src], /\/trip\/pictures\/mark-aabbccdd\.png$/);
});
