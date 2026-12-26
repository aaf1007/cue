// After npm run build:desktop, run node scripts/check-desktop-isolation.mjs [--migrated] on a Mac.
// With --migrated, one of the two videos comes from a browser-era project.
// Only the test process sees the temporary files. All editor actions go through cue://app/.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {MODELS} from '../shared/assistant.ts';
import {sourcePrivacyRepair} from '../shared/sourcePrivacy.ts';
import {emptyEdit} from '../shared/types.ts';
import {makeCueRoot, startCue} from './desktop-test.mjs';
import {fingerprint, importIntoCue, writeBrowserProject} from './desktopIsolationImport.mjs';

const ffmpeg = args => execFileSync('node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg',
  ['-nostdin', '-v', 'error', ...args], {maxBuffer: 16 * 1024 ** 2});
const mask = {x: 0.25, y: 0.25, w: 0.5, h: 0.5, from: 24 / 30, to: 33 / 30};

// Binary frame numbers across the top and a fine checkerboard where the mask goes.
function makeRecording(file) {
  ffmpeg(['-f', 'lavfi', '-i', 'color=black:s=270x480:r=30:d=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.5',
    '-vf', "geq=lum='16+219*if(lt(Y,90),mod(floor(N/pow(2,floor((X-15)/30))),2),mod(floor(X/6)+floor(Y/6),2))':cb=128:cr=128",
    '-c:v', 'libx264', '-crf', '12', '-g', '15', '-c:a', 'aac', file]);
}

function checkFrames(file, {first, count, masked = false, zoom = 1}) {
  const gray = ffmpeg(['-i', file, '-vf', 'scale=270:480:flags=area', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  assert.equal(gray.length, count * 270 * 480, 'Wrong number of decoded frames');
  for (let i = 0; i < count; i++) {
    const frame = first + i;
    const start = i * 270 * 480;
    const covered = masked && frame >= 24 && frame < 33;
    let contrast = 0;
    for (let y = 200; y < 260; y++) {
      for (let x = 90; x < 180; x++) contrast += Math.abs(gray[start + y * 270 + x] - 128);
    }
    contrast /= 60 * 90;
    if (covered) {
      assert.ok(contrast < 20, `Source frame ${frame} exposed, checker contrast ${contrast}`);
      continue;
    }
    assert.ok(contrast > 65, `Source frame ${frame} unexpectedly obscured, checker contrast ${contrast}`);
    let number = 0;
    for (let bit = 0; bit < 8; bit++) {
      const x = Math.round(135 + (bit * 30 - 105) * zoom);
      if (gray[start + 24 * 270 + x] > 127) number += 2 ** bit;
    }
    assert.equal(number, frame, `Wrong source frame at output frame ${i}`);
  }
}

// Evaluated in the sandbox. Keep binary responses in the renderer and report only their size.
async function request(url, {method, body, bytes, base, binary}) {
  if (!location.href.startsWith('cue://app/') || !/^\/(api|media)\//.test(url)) throw new Error('Unexpected request destination');
  const headers = {};
  if (base) headers['X-Base-Hash'] = base;
  if (bytes) headers['Content-Type'] = 'application/octet-stream';
  else if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {method, headers,
    body: bytes ? Uint8Array.fromBase64(bytes) : JSON.stringify(body)});
  const data = binary || !response.headers.get('content-type')?.includes('application/json')
    ? {size: (await response.arrayBuffer()).byteLength, type: response.headers.get('content-type')}
    : await response.json();
  return {status: response.status, cache: response.headers.get('cache-control'), data};
}

const editor = id => '/api/project/' + id;
const mediaURL = (id, file) => '/media/' + id + '/' + file.split('/').map(encodeURIComponent).join('/');
const folder = (id, file) => path.join(root, 'videos', id, file);
const root = await makeCueRoot();
const staged = !process.argv.includes('--packaged');
// The importer refuses a folder inside Cue's own library, so the original has a root of its own.
const browserRoot = process.argv.includes('--migrated') ? await makeCueRoot() : null;
let page;

async function api(url, {status = 200, ...options} = {}) {
  const response = await page.evaluate(`(${request})(${JSON.stringify(url)},${JSON.stringify(options)})`);
  assert.equal(response.status, status, `${options.method ?? 'GET'} ${url} returned ${response.status} ${JSON.stringify(response.data).slice(0, 300)}`);
  if (status === 200) assert.match(response.cache, /no-store/);
  return response.data;
}

async function launch() {
  page = await startCue({root, staged});
  assert.deepEqual(await page.evaluate('[location.origin, typeof window.require, typeof window.process]'),
    ['cue://app', 'undefined', 'undefined']);
  assert.equal((await api('/api/desktop/storage')).location, root);
}

async function waitFor(label, read, ready, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (ready(value)) return value;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}, last response ${JSON.stringify(value).slice(0, 400)}`);
}

const post = (url, body, base) => api(url, {method: 'POST', body, base});
const save = (id, edit, base) => api(editor(id) + '/edit', {method: 'PUT', body: edit, base});
const timeline = async (id, src) =>
  (await post('/api/timeline/' + id + '/status', {items: [{src, film: true, peaks: true}]})).sources[src];

// Both videos use the same IDs for their clip, comment and caption.
function labelledEdit(edit, {src, label, first}) {
  return {...edit, notes: 'notes-' + label,
    clips: [{id: 'shared', src, in: first / 30, out: (first + 45) / 30}],
    comments: [{id: 'comment', clip: 'shared', text: 'comment-' + label}],
    texts: [{id: 'words', kind: 'caption', clip: 'shared', text: 'caption-' + label, dur: 0.4, y: 0.8}]};
}

async function createCut(projectId, {mediaId, src}, label, first) {
  const video = await post('/api/desktop/videos', {projectId, mediaIds: [mediaId], title: 'Same title', brief: 'Draft ' + label});
  const {id} = video;
  assert.match(id, /^v-[a-f0-9-]+$/);
  assert.deepEqual(await api(render(id) + '/history'), {jobs: []});
  const initial = await api(editor(id));
  assert.deepEqual(initial.edit.clips, []);
  assert.deepEqual(initial.edit.texts, []);
  assert.deepEqual(initial.media.map(item => item.src), [src]);
  const edit = labelledEdit(initial.edit, {src, label, first});
  const {hash} = await save(id, edit, initial.hash);
  const kept = await post(editor(id) + '/kept', {name: 'Favorite ' + label}, hash);
  assert.deepEqual(await api(editor(id) + '/kept/' + kept.stamp), edit);
  return {video, id, hash, edit, kept, oldest: initial.edit};
}

async function createOriginal(bytes) {
  assert.deepEqual(await api('/api/desktop/library'), {projects: [], videos: []});
  const project = await post('/api/desktop/projects', {title: 'Off Script'});
  assert.match(project.id, /^p-[a-f0-9-]+$/);
  const upload = await api(editor(project.id) + '/import?name=Numbered.mp4', {method: 'POST', bytes});
  return {project, upload, a: await createCut(project.id, upload, 'A', 6)};
}

async function migrateBrowserProject(recording) {
  const source = path.join(browserRoot, 'Same title');
  const src = 'raw/Numbered.mp4';
  const edit = labelledEdit(emptyEdit(), {src, label: 'A', first: 6});
  const earlier = labelledEdit(emptyEdit(), {src, label: 'A earlier', first: 12});
  await writeBrowserProject(source, {recording, src, edit, earlier, name: 'Favorite A'});
  const original = await fingerprint(source);
  const result = await importIntoCue(root, source, {staged});
  const {projectId: id} = result;
  assert.match(id, /^import-[a-f0-9-]{36}$/);
  assert.deepEqual(result, {projectId: id, videoId: id, media: 1, comments: 1, versions: 2, keptCuts: 1, exports: 0, warnings: []});
  const checkUntouched = async () => assert.deepEqual(await fingerprint(source), original, 'The browser project changed');
  await checkUntouched();
  return {id, edit, earlier, checkUntouched};
}

// The imported video takes A's place. Its project has the same ID and owns the recording.
async function openMigrated({id, edit, earlier}) {
  const {projects: [project, ...projects], videos: [video, ...videos]} = await api('/api/desktop/library');
  assert.deepEqual([projects, videos], [[], []]);
  assert.deepEqual([project.id, project.title], [id, 'Same title']);
  const [{id: mediaId, src}] = await api('/api/desktop/projects/' + id + '/media');
  assert.deepEqual([video.id, video.projectId, video.title, video.mediaIds], [id, id, 'Same title', [mediaId]]);
  const current = await api(editor(id));
  assert.deepEqual(current.edit, edit);
  const {versions: [kept]} = await api(editor(id) + '/kept');
  assert.equal(kept.name, 'Favorite A');
  const a = {video, id, hash: current.hash, edit, kept, oldest: earlier};
  assert.deepEqual(await readKept(a), edit);
  return {project, upload: {src, mediaId}, a};
}

// A migrated project shares its ID with a video. Footage added to the project must not join that video's selection.
async function checkProjectUpload(projectId, cuts, recording) {
  const file = path.join(root, 'Library.mp4');
  ffmpeg(['-i', recording, '-t', '1', '-c', 'copy', file]);
  const before = await api('/api/desktop/library');
  const media = await Promise.all(cuts.map(async ({id}) => (await api(editor(id))).media.map(item => item.src)));
  const {src, mediaId} = await api(editor(projectId) + '/import?scope=project&name=Library.mp4',
    {method: 'POST', bytes: (await readFile(file)).toString('base64')});
  assert.deepEqual(await api('/api/desktop/library'), before, 'A project upload changed a video');
  const added = (await api('/api/desktop/projects/' + projectId + '/media')).find(row => row.id === mediaId);
  assert.equal(added.src, src);
  assert.ok((await api(mediaURL(projectId, src) + '?view=library', {binary: true})).size > 0);
  for (const [i, {id, hash}] of cuts.entries()) {
    const current = await api(editor(id));
    assert.equal(current.hash, hash);
    assert.deepEqual(current.media.map(item => item.src), media[i]);
    await api(mediaURL(id, src), {status: 403});
  }
  console.log('ok    Project-only upload left both selections and saved cuts unchanged');
}

const render = id => editor(id) + '/render';
const active = status => status.stage === 'rendering' && status.progress > 0 && status.progress < 1;
async function queue(id, base) {
  const job = await post(render(id), {}, base);
  assert.equal(job.started, true, JSON.stringify(job));
  assert.ok(job.status.id);
  return job.status.id;
}

function waitForJob(id, job, stage) {
  return waitFor(stage + ' for ' + job, () => api(render(id)), status => {
    assert.equal(status?.id, job, 'Job was replaced or belongs to another video');
    if (['done', 'cancelled', 'error'].includes(status.stage)) {
      assert.equal(status.stage, stage, JSON.stringify(status));
      return true;
    }
    return stage === 'rendering' && active(status);
  }, 120000);
}

async function checkOutputs(id, expected) {
  const {exports} = await api(editor(id) + '/exports');
  const files = await readdir(folder(id, 'out')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  assert.deepEqual(files.sort(), expected.map(item => path.basename(item.file)).sort(), 'Partial or unexpected output');
  assert.deepEqual(exports.map(item => item.file).sort(), expected.map(item => item.file).sort());
  for (const {file, bytes, review = false} of expected) {
    const row = exports.find(item => item.file === file);
    assert.equal(row.size, bytes.length);
    assert.ok(bytes.equals(await readFile(folder(id, file))), file + ' changed');
    assert.equal(!!row.review, review, 'Wrong privacy state on ' + file);
    if (review) await api(mediaURL(id, file), {status: 403});
    else assert.equal((await api(mediaURL(id, file), {binary: true})).size, bytes.length);
  }
}

async function completed(id, job, frames) {
  const {out: file} = await waitForJob(id, job, 'done');
  assert.equal(path.dirname(file), 'out');
  assert.ok(path.basename(file).startsWith(id + '-') && file.endsWith('.mp4'), file);
  checkFrames(folder(id, file), frames);
  return {file, bytes: await readFile(folder(id, file))};
}

const reviseClip = (edit, changes) => ({...edit, clips: [{...edit.clips[0], ...changes}]});
const readKept = cut => api(editor(cut.id) + '/kept/' + cut.kept.stamp);

async function checkFrozenRevision(a, b) {
  const shifted = reviseClip(b.edit, {in: 0.5, out: 2});
  const saved = await save(b.id, shifted, b.hash);
  const running = await queue(b.id, saved.hash);
  const other = await queue(a.id, a.hash);
  assert.notEqual(other, running);
  const cancel = (id, job) => post(render(id) + '/' + job + '/cancel');
  assert.equal((await cancel(b.id, other)).accepted, false);
  assert.equal((await cancel(a.id, other)).accepted, true);
  await waitForJob(b.id, running, 'rendering');
  const restored = await save(b.id, await readKept(b), saved.hash);
  assert.equal(restored.hash, b.hash);
  assert.ok(active(await api(render(b.id))), 'Restore missed the running encode');
  await waitForJob(a.id, other, 'cancelled');
  const original = await completed(b.id, running, {first: 15, count: 45});
  await checkOutputs(a.id, []);
  await checkOutputs(b.id, [original]);
  await api(mediaURL(a.id, original.file), {status: 403});
  assert.deepEqual((await api(editor(b.id))).edit, b.edit);
  console.log('ok    Cancelled A, restored B mid-encode, decoded B’s original 45 frames');
  return {original, shifted};
}

async function checkPublication(a, b, original) {
  const masked = reviseClip(a.edit, {blur: [mask]});
  await api(editor(a.id) + '/edit', {method: 'PUT', body: masked, base: b.hash, status: 409});
  const job = await queue(b.id, b.hash);
  const progress = await waitForJob(b.id, job, 'rendering');
  const {hash} = await save(a.id, masked, a.hash);
  const stopped = await waitForJob(b.id, job, 'error');
  assert.match(stopped.error, /protected footage/i);
  original.review = true;
  await checkOutputs(b.id, [original]);
  assert.equal((await api(editor(b.id))).hash, b.hash, 'A’s mask changed B');
  console.log('ok    Saved A’s mask at B progress', progress.progress, 'and blocked publication without leftovers');
  return {masked, hash};
}

// A local speech cache for the synthetic recording. Check both a marked time and one
// outside it so suppression has to apply to the whole recording, even after a relink.
const interview = [{from:0.1, to:0.2, text:'fixture-intro'}, {from:0.9, to:1.05, text:'fixture-private'}];
async function cacheInterview({projectId, src}) {
  const info = await stat(folder(projectId, src));
  const key = 'raw:' + info.size + ':' + info.mtimeMs;
  await writeFile(folder(projectId, '.studio/speech.json'), JSON.stringify({[src]: {key, words:interview}}));
}

// Inspect only the local consent preview. No provider or send route participates.
async function checkPreview(b, {protectedSource, uncovered = false}) {
  const endpoint = '/api/desktop/requests';
  const body = {
    project: b.id, base: b.hash, conversation: 'isolation', turn: 'preview', model: MODELS[0].id, policy: 'Ask',
    message: 'Review locally', selection: null, guidance: 'guidance-B', history: [{role: 'assistant', text: 'prior-reply-B'}],
    sharing: {frames: true, transcript: true, details: true, history: true, notes: true},
  };
  if (uncovered) {
    const refusal = await api(endpoint, {method: 'POST', body, status: 409});
    assert.match(refusal.error, /protected footage.+fix this in the editor/i);
    assert.equal(refusal.id, undefined);
    return;
  }
  const preview = await post(endpoint, body);
  assert.deepEqual(await api(endpoint + '/' + preview.id, {method: 'DELETE'}), {ok: true});
  assert.match(preview.prompt, /Review locally/);
  assert.doesNotMatch(preview.prompt, /prior-reply-B|notes-A|comment-A|caption-A|Numbered\.mp4/);
  for (const field of ['caption-B', 'comment-B', 'notes-B', 'guidance-B', ...interview.map(word => word.text)]) {
    assert.equal(preview.prompt.includes(field), !protectedSource, field);
  }
  if (protectedSource) assert.deepEqual(preview.frames, []);
  else assert.match(preview.frames[0]?.url, /^data:image\/jpeg;base64,.+/);
}

async function checkPrivateMedia({a, b, media, recording, prepared, cache}) {
  const {src, projectId, id} = prepared;
  const row = await media();
  assert.equal(row.id, id);
  assert.equal(row.protected, true);
  assert.equal(row.thumb, null);
  await assert.rejects(stat(folder(projectId, prepared.thumb)), {code: 'ENOENT'});
  for (const owner of [projectId, a.id, b.id]) {
    for (const file of [src, prepared.proxy]) await api(mediaURL(owner, file), {status: 403});
    await api(mediaURL(owner, prepared.thumb), {status: 404});
  }
  for (const url of [cache.film.url, cache.peaks.url]) await api(url, {status: 404});
  for (const {id} of [a, b]) {
    const {film, peaks} = await timeline(id, src);
    assert.deepEqual([film, peaks], [{status: 'skipped'}, {status: 'skipped'}]);
    const current = await api(editor(id));
    assert.equal(current.media[0].protected, true);
    assert.equal(current.media[0].thumb, null);
    assert.ok(current.sourceRules.some(rule => rule.src === src));
  }
  assert.ok((await api('/api/projects')).every(row => !row.cover));
  assert.match((await api(recording + '/words', {status: 409})).error, /protected/i);
  assert.deepEqual(await post(recording + '/local-words', {action:'cached'}), {words:interview});
}

async function checkBlocked(id, base, frame, reason = /protected footage/i) {
  for (const [route, body] of [['render', {}], ['frame', {frame}]]) {
    const refused = await api(editor(id) + '/' + route, {method: 'POST', body, base, status: 409});
    assert.match(refused.error, reason);
  }
}

async function checkRelink({a, b, media, recording, prepared}, bytes, coveredHash) {
  const {projectId, src, id, proxy} = prepared;
  const originals = await readdir(folder(projectId, 'raw'));
  await rename(folder(projectId, src), path.join(root, 'Moved.mp4'));
  assert.equal((await media()).missing, true);
  for (const cut of [a, b]) {
    assert.deepEqual((await api(editor(cut.id))).unreadable, [src]);
    await api(mediaURL(cut.id, proxy), {status: 403});
  }
  const missing = await api(render(a.id), {method: 'POST', base: coveredHash, status: 400});
  assert.match(missing.error, /read|missing|unavailable/i);
  const wrong = Buffer.from(bytes, 'base64');
  wrong[wrong.length - 1] ^= 1;
  const mismatch = await api(recording + '/relink', {method: 'POST', bytes: wrong.toString('base64'), status: 400});
  assert.match(mismatch.error, /match the original/i);
  assert.equal((await media()).missing, true);
  const linked = await api(recording + '/relink', {method: 'POST', bytes});
  assert.deepEqual([linked.id, linked.src, linked.protected, linked.thumb], [id, src, true, null]);
  const refreshed = await waitFor('relinked proxy', media, row => row.proxy && row.revision !== prepared.revision);
  assert.equal(refreshed.proxy, proxy);
  assert.deepEqual((await readdir(folder(projectId, 'raw'))).sort(), originals.sort());
  await checkBlocked(b.id, b.hash, 24);
}

async function checkRepair(a, b, maskedHash) {
  // The same area copied onto a new crop does not prove coverage.
  const cropped = reviseClip(b.edit, {zoom: {x: 0.5, y: 0.5, scale: 1.2}, blur: [mask]});
  // Change the framing requirement while A's second export is still starting.
  const pending = await queue(a.id, maskedHash);
  assert.equal((await api(render(a.id))).stage, 'bundling');
  const {hash} = await save(b.id, cropped, b.hash);
  assert.match((await waitForJob(a.id, pending, 'error')).error, /protected footage/i);
  await checkBlocked(b.id, hash, 24, /full frame/i);
  const current = await api(editor(b.id));
  assert.deepEqual(current.edit, cropped);
  const repair = sourcePrivacyRepair(current.edit, current.sourceRules);
  assert.equal(repair?.fullFrame, true);
  assert.deepEqual(repair.edit.clips[0].blur.at(-1), {...mask, x: 0, y: 0, w: 1, h: 1});
  const saved = await save(b.id, repair.edit, hash);
  await checkPreview({...b, hash: saved.hash}, {protectedSource: true});
  const frame = await post(editor(b.id) + '/frame', {frame: 24}, saved.hash);
  assert.equal(frame.type, 'image/png');
  assert.ok(frame.size > 0);
  const output = await completed(b.id, await queue(b.id, saved.hash), {first: 0, count: 45, masked: true, zoom: 1.2});
  return {cropped, repaired: repair.edit, output};
}

async function checkReopened(cut, {current, history, outputs, stopped}) {
  const {id, kept} = cut;
  assert.deepEqual((await api(editor(id))).edit, current);
  assert.deepEqual(await api(editor(id) + '/kept'), {versions: [kept], skipped: 0});
  assert.deepEqual(await readKept(cut), cut.edit);
  const {versions, skipped} = await api(editor(id) + '/versions');
  assert.equal(skipped, 0);
  const previous = await Promise.all(versions.map(row => api(editor(id) + '/versions/' + row.stamp)));
  assert.deepEqual(previous, [...history, cut.oldest], 'Wrong automatic restore targets for ' + id);
  await checkOutputs(id, outputs);
  const job = await api(render(id));
  const {jobs} = await api(render(id) + '/history');
  assert.deepEqual(jobs[0].status, job);
  assert.ok(jobs.every(record => ['done', 'cancelled', 'error'].includes(record.status.stage)), 'Phantom active job after restart');
  assert.deepEqual(jobs.filter(record => record.status.stage === 'done').map(record => record.status.out).sort(),
    outputs.map(output => output.file).sort());
  assert.ok(jobs.some(record => record.status.stage === stopped));
}

async function checkIsolation() {
  const original = path.join(root, 'Numbered.mp4');
  makeRecording(original);
  checkFrames(original, {first: 0, count: 75});
  assert.throws(() => checkFrames(original, {first: 0, count: 75, masked: true}), /exposed/);
  const bytes = (await readFile(original)).toString('base64');
  const migrated = browserRoot && await migrateBrowserProject(original);
  await launch();
  const {project, upload, a} = migrated ? await openMigrated(migrated) : await createOriginal(bytes);
  const {src, mediaId} = upload;
  assert.equal(src, 'raw/Numbered.mp4');
  const b = await createCut(project.id, upload, 'B', 0);
  assert.notEqual(a.id, b.id);
  if (migrated) await checkProjectUpload(project.id, [a, b], original);
  const mediaPath = '/api/desktop/projects/' + project.id + '/media';
  const media = async () => (await api(mediaPath))[0];
  const prepared = await waitFor('proxy and poster', media, row => row.proxy && row.thumb);
  assert.equal(prepared.id, mediaId);
  const cache = await waitFor('filmstrip and waveform', () => timeline(b.id, src),
    row => row.film.status === 'ready' && row.peaks.status === 'ready');
  for (const url of [cache.film.url, cache.peaks.url, ...[src, prepared.proxy, prepared.thumb].map(file => mediaURL(b.id, file))]) {
    assert.ok((await api(url, {binary: true})).size > 0, url);
  }
  console.log('ok    One recording, two videos, distinct named cuts and readable previews');
  const recording = mediaPath + '/' + mediaId;
  assert.deepEqual(await api(recording + '/words'), {words: []});
  await cacheInterview(prepared);
  assert.deepEqual(await api(recording + '/words'), {words: interview});
  assert.deepEqual(await post('/api/desktop/sharing', {allowFrames:true, allowTranscript:true}), {ok:true});
  await checkPreview(b, {protectedSource: false});

  const {original: previous, shifted} = await checkFrozenRevision(a, b);
  const {masked, hash} = await checkPublication(a, b, previous);
  const context = {a, b, media, recording, prepared, cache};
  await checkBlocked(b.id, b.hash, 24);
  await checkBlocked(b.id, b.hash, 32);
  await checkPrivateMedia(context);
  await checkPreview(b, {protectedSource: true, uncovered: true});
  await checkRelink(context, bytes, hash);
  await cacheInterview(prepared);
  await checkPrivateMedia(context);
  console.log('ok    Protected caches, local request preview, missing media and verified relink');

  const aOutput = await completed(a.id, await queue(a.id, hash), {first: 6, count: 45, masked: true});
  const {cropped, repaired, output} = await checkRepair(a, b, hash);
  aOutput.review = true;
  const restored = await save(a.id, await readKept(a), hash);
  assert.equal(restored.hash, a.hash);
  await checkBlocked(a.id, restored.hash, 18);
  await checkOutputs(a.id, [aOutput]);
  await checkOutputs(b.id, [previous, output]);
  console.log('ok    Pending job, historical cut and cropped mask blocked, explicitly repaired frames verified');

  const recordings = (await api(mediaPath)).map(row => row.id);
  await page.close();
  await launch();
  assert.deepEqual((await api(mediaPath)).map(row => row.id), recordings);
  const library = await api('/api/desktop/library');
  assert.deepEqual(library.projects, [project]);
  assert.deepEqual(library.videos, [b.video, a.video]);
  await checkReopened(a, {current: a.edit, history: [masked], outputs: [aOutput], stopped: 'cancelled'});
  await checkReopened(b, {current: repaired, history: [cropped, b.edit, shifted, b.edit], outputs: [previous, output], stopped: 'error'});
  await checkPrivateMedia(context);
  await checkBlocked(a.id, a.hash, 18);
  assert.equal((await readFile(folder(project.id, src))).toString('base64'), bytes);
  // Only the project's own folder holds the recording. For a migrated video, that folder is also its own.
  for (const {id} of [a, b].filter(cut => cut.id !== project.id)) {
    for (const file of [src, prepared.proxy]) await assert.rejects(stat(folder(id, file)), {code: 'ENOENT'});
  }
  console.log('ok    Reopened both cuts with their own briefs, comments, versions, outputs and shared protections');
  if (!migrated) return;
  await migrated.checkUntouched();
  console.log('ok    The migrated video passed as A, and its browser original is unchanged');
}

try {
  await checkIsolation();
} finally {
  await page?.close();
  for (const dir of [root, browserRoot]) if (dir) await rm(dir, {recursive: true, force: true, maxRetries: 5});
}
