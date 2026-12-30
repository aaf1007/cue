import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import disk from 'node:fs';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {RenderInternals, stitchFramesToVideo} from '@remotion/renderer';
import express from 'express';
import type {MovieWriter} from '../server/render.ts';
import type {EditDoc, RenderStatus} from '../shared/types.ts';
import {desktopExportFilename, desktopExportOptions, exportEdit} from '../shared/desktopExports.ts';
import type {ExportFormat} from '../shared/exports.ts';

const cut: EditDoc = {
  version: 2, width: 1080, height: 1920, fps: 30, texts: [],
  clips: [{src: 'raw/take.mp4', id: 'one', in: 0, out: 1, volume: 0.4, fadeIn: 0.25}],
};

test('choose one movie extension and strictly validate the options, including false', () => {
  assert.equal(desktopExportFilename('  Démo 1.MP4 '), 'Démo 1.mp4');
  assert.equal(desktopExportFilename('Take 2'), 'Take 2.mp4');
  assert.equal(desktopExportFilename('  Démo 1.MOV '), 'Démo 1.mp4');
  assert.equal(desktopExportFilename('  Démo 1.MP4 ', 'mov'), 'Démo 1.mov');
  assert.equal(desktopExportFilename('Take 2.MOV', 'mov'), 'Take 2.mov');
  assert.deepEqual(desktopExportOptions(undefined), {quality: 'standard', includeAudio: true, includeMusic: true});
  assert.deepEqual(desktopExportOptions({format: 'mp4'}), desktopExportOptions());
  const input = {filename: 'Take', quality: 'high', includeAudio: false, includeMusic: false};
  assert.deepEqual(desktopExportOptions(input), {...input, filename: 'Take.mp4'});
  assert.deepEqual(desktopExportOptions({...input, format: 'mov'}), {...input, format: 'mov', filename: 'Take.mov'});
  for (const format of ['webm', 'MOV', '', '../mov', null, 1, ['mov']]) {
    assert.throws(() => desktopExportOptions({format}));
    assert.throws(() => desktopExportFilename('Take', format as ExportFormat));
  }
  for (const filename of ['.mov', 'a.partial.MOV', 'a.temp.mp4', 'a.part.mov', 'a.tmp.MOV', '../x.mov', 'é'.repeat(99) + '.mov']) {
    assert.throws(() => desktopExportOptions({filename, format: 'mov'}), /name/i, filename);
  }
  for (const filename of ['', ' ', '..', '.mp4', '.hidden', 'final.', 'a.part.mp4', 'a.TMP', '../cut', '/root', 'out/name', 'x\\y', 'a:b', 'a\n', 'a\u202eb', 'é'.repeat(100), null, 1]) {
    assert.throws(() => desktopExportOptions({filename}), /name/i, String(filename));
  }
  for (const input of [null, 1, [], {path: 'dest'}, {quality: 'maximum'}, {includeAudio: 1}, {includeMusic: 'false'}]) {
    assert.throws(() => desktopExportOptions(input));
  }
});

test('audio is a master switch, music only narrows consent, and the saved edit is untouched', () => {
  const original: EditDoc = {...cut, sounds: [{id: 'pop', src: 'pop', volume: 0.8}],
    soundtrack: {src: 'music/demo.mp3', name: 'song', duration: 3, includeInExport: true, fadeOut: 1}};
  const before = structuredClone(original);
  const mix = (input: unknown, edit = original): EditDoc => exportEdit(edit, desktopExportOptions(input));
  assert.deepEqual(mix({}), original);
  for (const track of [{muted: true}, {volume: 0}, {includeInExport: undefined}, {includeInExport: false}]) {
    assert.equal(mix({includeMusic: true}, {...original, soundtrack: {...original.soundtrack!, ...track}}).soundtrack, undefined);
  }
  const musicOff = mix({includeMusic: false});
  assert.equal(musicOff.soundtrack, undefined);
  assert.deepEqual(musicOff.sounds, original.sounds);
  assert.deepEqual(musicOff.clips, original.clips);
  const silent = mix({includeAudio: false});
  assert.equal(silent.soundtrack, undefined);
  assert.equal(silent.sounds?.length ?? 0, 0);
  assert.ok(silent.clips.every(c => c.muted));
  musicOff.clips[0].in = 9;
  assert.deepEqual(original, before);
});

const root = await fs.mkdtemp(path.join(tmpdir(), 'cue-exports-desktop-'));
after(() => fs.rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
process.env.CUE_DESKTOP_ROOT = root;
process.env.STUDIO_STATE = path.join(root, 'state');
const {editHash} = await import('../server/chat.ts');
const {initializeDesktopLibrary, setDesktopDamage} = await import('../server/desktopLibrary.ts');
const {setDesktopMediaOrigin, projectPath} = await import('../server/paths.ts');
const {startDesktopRender} = await import('../server/render.ts');
const {cancelRender, renderStatus} = await import('../server/renderJobs.ts');
const {desktopExportJobs, frozenExportMedia, recoverDesktopExports} = await import('../server/desktopExports.ts');
const {assertShareableExport, listExports} = await import('../server/exports.ts');
const {registerSourcePrivacy, withMaskCorrections} = await import('../server/sourcePrivacy.ts');
const {registerFrameExport} = await import('../server/frameExport.ts');
const raw = JSON.stringify(cut);
const revision = editHash(raw);
const masked: EditDoc = {...cut, clips: [{...cut.clips[0], blur: [{x: 0, y: 0, w: 1, h: 1}]}]};
const app = express();
app.use('/private/media', (_, res, next) => { res.locals.render = true; next(); }, frozenExportMedia);
app.use('/media', frozenExportMedia);
const server = app.listen(0, '127.0.0.1');
after(() => { server.close(); server.closeAllConnections(); });
await once(server, 'listening');
setDesktopMediaOrigin('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/private');
for (const id of ['one', 'two', 'late', 'cancel', 'change', 'legacy', 'crash', 'disk', 'tamper', 'err', 'invalid', 'scratch', 'mix', 'finish', 'copy', 'record', 'retry', 'broken', 'mutation',
  'unlinked', 'linked', 'moved', 'swapped', 'receipt', 'queued', 'tagged', 'busy', 'race', 'replaced', 'deleted', 'reading', 'older', 'damaged',
  'correcting', 'still', 'fitted', 'animation', 'quicktime', 'movcrash', 'movlinked', 'movfailed', 'movcancel',
  'hashcancel', 'queuefull', 'encodefull', 'flushfull']) {
  const dir = path.join(root, 'videos', id);
  await fs.mkdir(path.join(dir, 'raw'), {recursive: true});
  await fs.writeFile(path.join(dir, 'raw/take.mp4'), 'original');
  await fs.writeFile(path.join(dir, 'edit.json'), raw);
}
await initializeDesktopLibrary();

// Finder tags are extended attributes. Like any metadata edit, they move ctime and leave the bytes alone.
const tag = (file: string): unknown => execFileSync('xattr', ['-w', 'com.apple.metadata:_kMDItemUserTags', 'Red', file]);

const write: MovieWriter = async ({outputLocation}) => fs.writeFile(outputLocation, 'movie');
function deferred<T>(): {promise: Promise<T>; resolve: (value: T) => void} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise, resolve};
}

async function begin(id: string, writer = write, options: unknown = {filename: 'Story'}, edit = cut) {
  const ended = deferred<RenderStatus>();
  const job = await startDesktopRender(id, edit, status => {
    if (['done', 'error', 'cancelled'].includes(status.stage)) ended.resolve(status);
  }, {options, revision: editHash(JSON.stringify(edit))}, writer);
  assert.ok(job.started);
  return {id: job.status.id, finished: ended.promise};
}

// Run the same final mux and fast-start pass as renderMedia without starting a browser.
const stitch: MovieWriter = async ({outputLocation, muted, crf}) => {
  const downloadMap = RenderInternals.makeDownloadMap(48000);
  const imageSequenceName = path.join(downloadMap.assetDir, 'frame-%d.png');
  try {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=0.5',
      '-start_number', '0', imageSequenceName]);
    const assets = Array.from({length: 5}, (_, frame) => ({frame, audioAndVideoAssets: [], inlineAudioAssets: [], artifactAssets: []}));
    await stitchFramesToVideo({
      fps: 10, width: 64, height: 64, outputLocation, codec: 'h264', crf, muted, enforceAudioTrack: !muted,
      assetsInfo: {assets, imageSequenceName, downloadMap, firstFrameIndex: 0, chunkLengthInSeconds: 0.5,
        trimLeftOffset: 0, trimRightOffset: 0, forSeamlessAacConcatenation: false},
    });
  } finally {
    await fs.rm(downloadMap.assetDir, {recursive: true, force: true});
  }
};

test('QuickTime exports are fast-start H.264 with optional AAC and version separately from MP4', async () => {
  const id = 'quicktime';
  await fs.mkdir(projectPath(id, 'out'));
  await fs.writeFile(projectPath(id, 'out/Story.mp4'), 'keep');
  for (const includeAudio of [true, false]) {
    const job = await begin(id, stitch, {filename: 'Story.mp4', format: 'mov', includeAudio});
    const out = includeAudio ? 'out/Story.mov' : 'out/Story (2).mov';
    const status = await job.finished;
    assert.deepEqual(status, {id: job.id, format: 'mov', progress: 1, stage: 'done', out});
    assert.deepEqual(desktopExportJobs(id)[0].status, status);
    const file = projectPath(id, out);
    const bytes = await fs.readFile(file);
    assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'));
    const {streams, format} = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json',
      '-show_entries', 'format_tags=major_brand:stream=codec_name,nb_frames', file], {encoding: 'utf8'}));
    assert.equal(format.tags.major_brand, 'qt  ');
    assert.deepEqual(streams.map((stream: {codec_name: string}) => stream.codec_name), includeAudio ? ['h264', 'aac'] : ['h264']);
    assert.equal(streams[0].nb_frames, '5');
    await assertShareableExport(id, out);
  }
  assert.equal(await fs.readFile(projectPath(id, 'out/Story.mp4'), 'utf8'), 'keep');
  assert.deepEqual((await listExports(id)).map(row => row.file).sort(), ['out/Story (2).mov', 'out/Story.mov', 'out/Story.mp4']);
  await registerSourcePrivacy(id, masked);
  await assert.rejects(assertShareableExport(id, 'out/Story.mov'), /review/i);
});

test('MOV cancellation, progress and retry retain the format, even without a custom filename', async () => {
  const id = 'movcancel';
  const release = deferred<void>();
  const ready = deferred<void>();
  const job = await begin(id, async input => {
    await write(input);
    input.attempt.report(0.5, 1);
    ready.resolve();
    await release.promise;
  }, {format: 'mov'});
  await Promise.race([ready.promise, job.finished.then(s => assert.fail(JSON.stringify(s)))]);
  assert.deepEqual(renderStatus(id), {id: job.id, format: 'mov', stage: 'rendering', progress: 0.5});
  const request = (options: unknown) => startDesktopRender(id, cut, () => {}, {revision, options}, write);
  assert.equal((await request({format: 'mov'})).started, false);
  await assert.rejects(request({}), {name: 'DesktopExportConflict'});
  assert.equal(cancelRender(id, job.id).status?.format, 'mov');
  release.resolve();
  assert.deepEqual(await job.finished, {id: job.id, format: 'mov', stage: 'cancelled', progress: 0});
  assert.deepEqual(await listExports(id), []);
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [job.id + '.json']);
  const retry = await (await begin(id, write, desktopExportJobs(id)[0].options)).finished;
  assert.equal(retry.stage, 'done');
  assert.match(retry.out, /^out\/movcancel-.*\.mov$/);
});

test('a failed MOV encode leaves no partial movie or stale scratch files', async t => {
  t.mock.method(console, 'error', () => {});
  const id = 'movfailed';
  const job = await begin(id, async input => {
    await write(input);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', input.outputLocation, '-f', 'null', '-'], {stdio: 'ignore'});
  }, {format: 'mov'});
  const result = await job.finished;
  assert.equal(result.stage, 'error');
  assert.equal(result.format, 'mov');
  assert.doesNotMatch(result.error, /\.studio|ffmpeg|video\.mov/);
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [job.id + '.json']);
  assert.deepEqual(await listExports(id), []);
});

test('queue binds the authorized revision, uses a private copy through a restore, and keeps names unique', async () => {
  const edit = structuredClone(cut);
  const release = deferred<void>();
  const ready = deferred<void>();
  let url = '';
  const writer: MovieWriter = async input => {
    url = input.urls['raw/take.mp4'];
    input.attempt.report(0.4, 1);
    ready.resolve();
    await release.promise;
    assert.equal(input.edit.clips[0].out, 1);
    assert.equal(input.crf, 16);
    assert.equal(input.muted, true);
    await write(input);
  };
  const job = await begin('one', writer, {quality: 'high', includeAudio: false, filename: 'Story.mp4'}, edit);
  edit.clips.length = 0;
  await fs.writeFile(projectPath('one', 'edit.json'), JSON.stringify(edit));
  await Promise.race([ready.promise, job.finished.then(s => assert.fail(JSON.stringify(s)))]);
  assert.equal(renderStatus('one')?.progress, 0.4);
  assert.equal(desktopExportJobs('one')[0].status.progress, 0.4);
  assert.equal((await fetch(url.replace('/private/', '/'))).ok, false);
  assert.equal(await (await fetch(url)).text(), 'original');
  const range = await fetch(url, {headers: {Range: 'bytes=1-3'}});
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'rig');
  const peer = await begin('two');
  assert.equal((await peer.finished).stage, 'done');
  assert.equal(cancelRender('one', peer.id).accepted, false);
  release.resolve();
  assert.deepEqual(await job.finished, {id: job.id, progress: 1, stage: 'done', out: 'out/Story.mp4'});
  assert.equal((await fetch(url)).ok, false);
  await fs.writeFile(projectPath('one', 'edit.json'), raw);
  await fs.writeFile(projectPath('one', 'out/Story.mp4'), 'keep');
  const next = await begin('one');
  assert.deepEqual(await next.finished, {id: next.id, progress: 1, stage: 'done', out: 'out/Story (2).mp4'});
  assert.equal(await fs.readFile(projectPath('one', 'out/Story.mp4'), 'utf8'), 'keep');
  assert.deepEqual(desktopExportJobs('one').map(item => item.status.id), [next.id, job.id]);
  assert.deepEqual(desktopExportJobs('two').map(item => item.status.id), [peer.id]);
  assert.doesNotMatch(JSON.stringify(desktopExportJobs('one')), /raw|private|take\.mp4/);
});

test('a tagged, replaced or deleted original cannot discard a render already using its private copy', async () => {
  const changes: [string, (file: string) => unknown][] = [
    ['change', tag],
    ['replaced', file => fs.writeFile(file, 'switched')],
    ['deleted', file => fs.unlink(file)],
  ];
  for (const [id, change] of changes) {
    const job = await begin(id, async input => {
      await change(projectPath(id, 'raw/take.mp4'));
      assert.equal(await (await fetch(input.urls['raw/take.mp4'])).text(), 'original');
      await write(input);
    });
    assert.deepEqual(await job.finished, {id: job.id, progress: 1, stage: 'done', out: 'out/Story.mp4'}, id);
  }
});

test('media replaced before its private copy exists fails closed, even with identical length and restored mtime', async () => {
  const id = 'queued';
  const file = projectPath(id, 'raw/take.mp4');
  let invoked = false;
  const ended = deferred<RenderStatus>();
  await startDesktopRender(id, cut, status => {
    if (status.stage === 'error') return ended.resolve(status);
    const old = disk.statSync(file);
    disk.writeFileSync(file, 'switched');
    disk.utimesSync(file, old.atime, old.mtime);
  }, {revision}, async () => { invoked = true; });
  const result = await ended.promise;
  assert.equal(result.stage, 'error');
  assert.match(result.error, /media.*changed/i);
  assert.equal(invoked, false);
  assert.deepEqual(await listExports(id), []);
});

test('a recovery lock taken while encoding prevents the finished file from being published', async () => {
  const job = await begin('damaged', async input => {
    await write(input);
    setDesktopDamage('damaged', new Map(), {message:'Check this project’s masks.'});
  });
  assert.equal((await job.finished).stage, 'error');
  assert.deepEqual(await listExports('damaged'), []);
});

// The exact same cut and rule set surround the correction. A final comparison of
// the current rules alone would miss the creator's decision during the render.
async function correctMask(id: string): Promise<void> {
  await registerSourcePrivacy(id, masked);
  await withMaskCorrections({id, edit: cut, videos: [id], checkCurrent() {}, decide(choices) {
    assert.equal(choices.length, 1);
    return {result: undefined, confirmed: choices[0]};
  }});
}

test('a mask correction during an encode requires a new export', async () => {
  const job = await begin('correcting', async input => {
    await write(input);
    await correctMask('correcting');
  });
  const result = await job.finished;
  assert.equal(result.stage, 'error');
  assert.match(result.error, /mask/i);
  assert.deepEqual(await listExports('correcting'), []);
  assert.equal((await (await begin('correcting')).finished).stage, 'done');
});

test('a mask correction before the PNG response keeps that frame local', async () => {
  app.use(express.json());
  registerFrameExport(app, async project => {
    await correctMask(project);
    return Buffer.from('do not send');
  });
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/project/still/frame';
  const answer = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Base-Hash': revision}, body: '{"frame":0}'});
  assert.equal(answer.status, 409);
  assert.match((await answer.json()).error, /mask/i);
});

test('late protections prevent publication, including any subsequent stale retry', async () => {
  const job = await begin('late', async input => {
    await write(input);
    await registerSourcePrivacy('late', masked);
  });
  const result = await job.finished;
  assert.equal(result.stage, 'error');
  assert.match(result.error, /protected/i);
  assert.deepEqual(await listExports('late'), []);
  await assert.rejects(begin('late'), /protected/i);
  assert.equal(desktopExportJobs('late').length, 1);
});

test('older unknown outputs and changed files require review under protection, verified covered renders do not', async () => {
  const id = 'legacy';
  assert.equal((await (await begin(id)).finished).stage, 'done');
  await fs.writeFile(projectPath(id, 'out/old.mp4'), 'legacy');
  await assertShareableExport(id, 'out/old.mp4');
  await registerSourcePrivacy(id, masked);
  for (const file of ['out/old.mp4', 'out/Story.mp4', 'out/../raw/take.mp4']) await assert.rejects(assertShareableExport(id, file));
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(masked));
  const result = await (await begin(id, write, {filename: 'safe'}, masked)).finished;
  assert.equal(result.stage, 'done');
  await assertShareableExport(id, result.out);
  assert.deepEqual(Object.fromEntries((await listExports(id)).map(row => [row.file, row.review])), {
    'out/old.mp4': true, 'out/Story.mp4': true, 'out/safe.mp4': false,
  });
  await fs.writeFile(projectPath(id, result.out), 'other');
  await assert.rejects(assertShareableExport(id, result.out), /review/i);
});

test('cancel releases snapshots, preserves history and allows manual retry', async () => {
  const job = await begin('cancel', async input => {
    await write(input);
    assert.ok(cancelRender('cancel', renderStatus('cancel')!.id).accepted);
  });
  assert.equal((await job.finished).stage, 'cancelled');
  assert.deepEqual(await listExports('cancel'), []);
  const retry = await begin('cancel');
  assert.equal((await retry.finished).stage, 'done');
  assert.notEqual(job.id, retry.id);
  assert.deepEqual(desktopExportJobs('cancel').map(j => j.status.stage), ['done', 'cancelled']);
});

// Export in another process and kill it. `sabotage` runs first and decides when `kill` happens.
function crash(id: string, sabotage: string, edit = cut, format: ExportFormat = 'mp4'): void {
  const text = JSON.stringify(edit);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import {startDesktopRender} from './server/render.ts';
    import {initializeDesktopLibrary} from './server/desktopLibrary.ts';
    import {setDesktopMediaOrigin} from './server/paths.ts';
    const kill = () => process.kill(process.pid, 'SIGKILL');
    let writer = async ({outputLocation}) => fs.writeFileSync(outputLocation, 'movie');
    await initializeDesktopLibrary();
    setDesktopMediaOrigin('http://127.0.0.1:8080/private');
    ${sabotage}
    await startDesktopRender('${id}', ${text}, status => {
      if (status.stage === 'error') console.error(status.error);
    }, {revision: '${editHash(text)}', options: {filename: 'Pending', format: '${format}', includeMusic: false}}, writer);
  `], {encoding: 'utf8', timeout: 20000, cwd: new URL('../', import.meta.url)});
  assert.equal(child.signal, 'SIGKILL', child.stderr);
}

const killBeforeLink = 'fs.linkSync = kill;';
const killAfterLink = 'const link = fs.linkSync; fs.linkSync = (...args) => { link(...args); kill(); };';
const killAfterUnlink = `const unlink = fs.unlinkSync; fs.unlinkSync = file => {
  unlink(file);
  if (file.endsWith('/video.mp4')) kill();
};`;

test('a kill during the MOV fast-start pass cleans only this job’s scratch files and preserves retry options', async () => {
  const id = 'movcrash';
  crash(id, `writer = async ({outputLocation}) => {
    fs.writeFileSync(outputLocation + '.be556733-fac0-439d-9c7a-a21a37ecc6b1.remotion-in-progress', 'partial');
    fs.writeFileSync(outputLocation + '.mine.remotion-in-progress', 'unrelated');
    kill();
  };`, cut, 'mov');
  recoverDesktopExports(id);
  const [job] = desktopExportJobs(id);
  assert.equal(job.status.stage, 'error');
  assert.equal(job.status.format, 'mov');
  assert.equal(job.options.format, 'mov');
  assert.equal(job.options.filename, 'Pending.mov');
  assert.equal(job.options.includeMusic, false);
  assert.deepEqual(renderStatus(id), job.status);
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports/' + job.status.id)), ['video.mov.mine.remotion-in-progress']);
  assert.deepEqual(await listExports(id), []);
});

test('a published MOV recovers after a kill and still verifies the bytes behind its privacy receipt', async () => {
  const id = 'movlinked';
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(masked));
  crash(id, killAfterLink, masked, 'mov');
  recoverDesktopExports(id);
  const [job] = desktopExportJobs(id);
  assert.deepEqual(job.status, {id: job.status.id, stage: 'done', format: 'mov', progress: 1, out: 'out/Pending.mov'});
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [job.status.id + '.json']);
  await registerSourcePrivacy(id, masked);
  await assertShareableExport(id, job.status.out);
  await fs.writeFile(projectPath(id, job.status.out), 'swapped');
  await assert.rejects(assertShareableExport(id, job.status.out), /review/i);
});

test('a kill while writing the MP4 leaves a recoverable job, no active renderer or visible partial file', async () => {
  crash('crash', "writer = async ({outputLocation}) => { fs.writeFileSync(outputLocation, 'partial'); kill(); };");
  const id = 'crash';
  const first = desktopExportJobs(id)[0];
  assert.equal(first.status.stage, 'error');
  assert.match(first.status.error, /interrupted.*retry/i);
  assert.equal(first.revision, revision);
  assert.equal(first.options.filename, 'Pending.mp4');
  assert.equal(first.options.includeMusic, false);
  assert.deepEqual(renderStatus(id), first.status);
  const scratch = projectPath(id, '.studio/exports/' + first.status.id);
  await fs.writeFile(path.join(scratch, 'unrelated'), 'mine');
  await fs.symlink(projectPath(id, 'edit.json'), path.join(scratch, 'input-7.mp4'));
  recoverDesktopExports(id);
  assert.deepEqual((await fs.readdir(scratch)).sort(), ['input-7.mp4', 'unrelated']);
  assert.equal(await fs.readFile(projectPath(id, 'edit.json'), 'utf8'), raw);
  assert.deepEqual(await listExports(id), []);
  const retried = await begin(id, write, first.options);
  assert.equal((await retried.finished).stage, 'done');
  assert.deepEqual(desktopExportJobs(id).map(row => row.status.stage), ['done', 'error']);
});

for (const [id, moment, sabotage] of [
  ['linked', 'after publishing the MP4', killAfterLink],
  ['moved', 'after removing its temporary name', killAfterUnlink],
]) {
  test('a kill ' + moment + ' recovers one finished, shareable export', async () => {
    await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(masked));
    crash(id, sabotage, masked);
    tag(path.join(projectPath(id, 'out'), 'Pending.mp4')); // The MP4 is already visible in Finder.
    recoverDesktopExports(id);
    const [job, ...others] = desktopExportJobs(id);
    assert.deepEqual(others, []);
    assert.deepEqual(job.status, {id: job.status.id, stage: 'done', progress: 1, out: 'out/Pending.mp4'});
    assert.deepEqual(renderStatus(id), job.status);
    assert.deepEqual(await fs.readdir(projectPath(id, 'out')), ['Pending.mp4']);
    assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [job.status.id + '.json']);
    await registerSourcePrivacy(id, masked);
    await assertShareableExport(id, 'out/Pending.mp4');
    recoverDesktopExports(id);
    assert.deepEqual(desktopExportJobs(id), [job]);
  });
}

test('a kill just before publishing stays interrupted, even when another file takes the chosen name', async () => {
  const id = 'unlinked';
  crash(id, killBeforeLink);
  assert.deepEqual(await fs.readdir(projectPath(id, 'out')), []);
  await fs.writeFile(projectPath(id, 'out/Pending.mp4'), 'movie');
  recoverDesktopExports(id);
  const [job] = desktopExportJobs(id);
  assert.equal(job.status.stage, 'error');
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [job.status.id + '.json']);
  assert.equal(await fs.readFile(projectPath(id, 'out/Pending.mp4'), 'utf8'), 'movie');
});

test('recovery neither adopts nor deletes an MP4 swapped in after the kill', async () => {
  const id = 'swapped';
  crash(id, killAfterLink);
  const file = path.join(projectPath(id, 'out'), 'Pending.mp4');
  await fs.unlink(file);
  await fs.writeFile(file, 'other');
  recoverDesktopExports(id);
  assert.equal(desktopExportJobs(id)[0].status.stage, 'error');
  assert.equal(await fs.readFile(file, 'utf8'), 'other');
});

test('an export killed by an earlier version is still cleaned up, and its MP4 is not hidden', async () => {
  const id = 'older';
  crash(id, killAfterLink);
  const [{status}] = desktopExportJobs(id);
  const scratch = projectPath(id, '.studio/exports/' + status.id);
  const journal = projectPath(id, '.studio/exports/' + status.id + '.json');
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  const {receipt: {publication, coverage, ...receipt}} = JSON.parse(await fs.readFile(journal, 'utf8'));
  const {dev, ino, birthtimeNs} = await fs.lstat(scratch, {bigint: true});
  receipt.scratchIdentity = sha256([dev, ino, birthtimeNs].join(':'));
  await fs.writeFile(journal, JSON.stringify({receipt, checksum: sha256(JSON.stringify(receipt))}));
  assert.deepEqual(await listExports(id), []);
  recoverDesktopExports(id);
  assert.deepEqual(await fs.readdir(projectPath(id, '.studio/exports')), [status.id + '.json']);
  assert.deepEqual((await listExports(id)).map(item => item.file), ['out/Pending.mp4']);
  assert.equal(desktopExportJobs(id)[0].status.stage, 'error');
});

test('a tagged MP4 stays shareable under protection, one rewritten in place does not', async () => {
  const id = 'tagged';
  await registerSourcePrivacy(id, masked);
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(masked));
  assert.equal((await (await begin(id, write, {filename: 'Story'}, masked)).finished).stage, 'done');
  const file = projectPath(id, 'out/Story.mp4');
  tag(file);
  await assertShareableExport(id, 'out/Story.mp4');
  const {mtimeNs} = await fs.stat(file, {bigint: true});
  const clock = path.join(root, 'clock');
  execFileSync('touch', ['-r', file, clock]); // Node restores times only to the millisecond.
  await fs.writeFile(file, 'other');
  execFileSync('touch', ['-r', clock, file]);
  assert.equal((await fs.stat(file, {bigint: true})).mtimeNs, mtimeNs);
  await assert.rejects(assertShareableExport(id, 'out/Story.mp4'), /review/i);
});

test('a mask added while a tagged MP4 is being read still blocks it, and an unchanged MP4 is read once', async t => {
  const id = 'reading';
  const partly: EditDoc = {...cut, clips: [{...cut.clips[0], blur: [{x: 0, y: 0, w: 0.5, h: 1}]}]};
  await registerSourcePrivacy(id, partly);
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(partly));
  assert.equal((await (await begin(id, write, {filename: 'Story'}, partly)).finished).stage, 'done');
  const file = projectPath(id, 'out/Story.mp4');
  const reads = t.mock.method(disk, 'createReadStream', async function* () {
    await registerSourcePrivacy(id, masked);
    yield await fs.readFile(file);
  } as unknown as typeof disk.createReadStream);
  tag(file);
  await assert.rejects(assertShareableExport(id, 'out/Story.mp4'), /review/i);
  await assert.rejects(assertShareableExport(id, 'out/Story.mp4'), /review/i);
  assert.equal(reads.mock.callCount(), 1);
});

test('while an export runs, only the same request shares its job and any other is refused', async () => {
  const id = 'busy';
  const release = deferred<void>();
  const job = await begin(id, async input => { await release.promise; await write(input); });
  const request = (options: unknown, changes = {}) => startDesktopRender(id, cut, () => {}, {revision, options, ...changes}, write);
  const repeat = await request({filename: ' Story.MP4 ', includeAudio: true, format: 'mp4'});
  assert.equal(repeat.started, false);
  assert.equal(repeat.status.id, job.id);
  const conflict = {name: 'DesktopExportConflict', status: 409, message: /still running/};
  for (const options of [undefined, {filename: 'Other'}, {filename: 'Story', format: 'mov'}, {filename: 'Story', quality: 'high'}, {filename: 'Story', includeMusic: false}]) {
    await assert.rejects(request(options), conflict);
  }
  await assert.rejects(request({filename: 'Story'}, {revision: 'newer'}), conflict);
  assert.ok(cancelRender(id, job.id).accepted);
  await assert.rejects(request({filename: 'Story'}), {...conflict, message: /still stopping/});
  release.resolve();
  assert.equal((await job.finished).stage, 'cancelled');
  assert.equal(desktopExportJobs(id).length, 1);
});

test('two different requests at once start one export and refuse the other', async () => {
  const ended = deferred<void>();
  const request = (filename: string) => startDesktopRender('race', cut, status => {
    if (status.stage === 'done') ended.resolve();
  }, {revision, options: {filename}}, write);
  const [first, second] = await Promise.allSettled([request('A'), request('B')]);
  assert.deepEqual([first.status, second.status].sort(), ['fulfilled', 'rejected']);
  const refused = first.status === 'rejected' ? first : second;
  assert.equal(refused.status === 'rejected' && refused.reason.status, 409);
  await ended.promise;
  assert.equal(desktopExportJobs('race').length, 1);
});

test('a full disk at queue time never accepts the job or invokes the renderer', async t => {
  const save = t.mock.method(disk, 'writeFileSync', () => {
    throw Object.assign(new Error('ENOSPC ' + root), {code: 'ENOSPC'});
  });
  let invoked = false;
  await assert.rejects(begin('disk', async () => { invoked = true; }), /disk space/i);
  save.mock.restore();
  assert.equal(invoked, false);
  assert.equal(renderStatus('disk'), null);
  assert.equal((await (await begin('disk')).finished).stage, 'done');
});

test('no stale or invented revision can start a desktop export', async () => {
  await assert.rejects(startDesktopRender('invalid', cut, () => {}, {revision: 'bad'}, write), /cut changed/);
  await assert.rejects(startDesktopRender('invalid', masked, () => {}, {revision}, write), /cut changed/);
  assert.equal(renderStatus('invalid'), null);
});

test('a renderer failure cannot persist a private path in a status', async t => {
  t.mock.method(console, 'error', () => {});
  const job = await begin('err', async ({outputLocation}) => { throw new Error('failed=' + outputLocation); });
  assert.equal((await job.finished).stage, 'error');
  assert.ok(!JSON.stringify(desktopExportJobs('err')).includes(root));
});

test('an unverified temporary output is never linked into the picker', async () => {
  const job = await begin('tamper', async ({outputLocation}) => fs.symlink(projectPath('tamper', 'edit.json'), outputLocation));
  assert.equal((await job.finished).stage, 'error');
  assert.deepEqual(await fs.readdir(projectPath('tamper', 'out')).catch(() => []), []);
});

test('recovery does not delete a user file in a replacement directory for a completed job', async () => {
  const job = await begin('scratch');
  assert.equal((await job.finished).stage, 'done');
  const scratch = projectPath('scratch', '.studio/exports/' + job.id);
  await fs.mkdir(scratch);
  await fs.writeFile(path.join(scratch, 'video.mp4'), 'mine');
  recoverDesktopExports('scratch');
  assert.equal(await fs.readFile(path.join(scratch, 'video.mp4'), 'utf8'), 'mine');
});

test('standard quality keeps the encoder default and music opt-out skips missing music while retaining sound effects', async () => {
  const id = 'mix';
  const effect = 'sounds/00000000-0000-4000-8000-000000000002.flac';
  const music = 'music/00000000-0000-4000-8000-000000000001.wav';
  const edit: EditDoc = {...cut, sounds: [{id: 's', src: effect, name: 'cue', duration: 0.25, volume: 0.5}],
    soundtrack: {src: music, name: 'track', duration: 0.25, includeInExport: true}};
  await fs.mkdir(projectPath(id, 'sounds'));
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(edit));
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.25', projectPath(id, effect)]);
  const job = await begin(id, async input => {
    assert.equal(input.crf, 18);
    assert.equal(input.muted, false);
    assert.ok(!input.urls[music]);
    assert.match(input.urls[effect], /\/frozen\/.*\.flac$/);
    assert.equal(input.edit.sounds?.[0].volume, 0.5);
    await write(input);
  }, {includeMusic: false}, edit);
  assert.equal((await job.finished).stage, 'done');
  await assert.rejects(begin(id, write, {includeMusic: true}, edit));
  const silent = await begin(id, async input => {
    assert.deepEqual(Object.keys(input.urls), ['raw/take.mp4']);
    await write(input);
  }, {includeAudio: false}, edit);
  assert.equal((await silent.finished).stage, 'done');
  assert.deepEqual(JSON.parse(await fs.readFile(projectPath(id, 'edit.json'), 'utf8')), edit);
});

test('a substituted private media file invalidates the render and disables further reads', async () => {
  const result = await begin('copy', async input => {
    const file = path.join(path.dirname(input.outputLocation), 'input-0.mp4');
    await fs.writeFile(file, 'switched');
    assert.equal((await fetch(input.urls['raw/take.mp4'])).ok, false);
    await write(input);
  });
  const status = await result.finished;
  assert.equal(status.stage, 'error');
  assert.match(status.error, /media.*changed/i);
  assert.deepEqual(await listExports('copy'), []);
});

test('a failed publication receipt cannot report success, lose the prior export or leave an untracked new MP4', async t => {
  const id = 'finish';
  await fs.mkdir(projectPath(id, 'out'));
  await fs.writeFile(projectPath(id, 'out/Story.mp4'), 'keep');
  const result = await begin(id, async input => {
    await write(input);
    t.mock.method(disk, 'writeFileSync', () => {
      throw Object.assign(new Error('ENOSPC'), {code: 'ENOSPC'});
    }, {times: 1});
  });
  const status = await result.finished;
  assert.equal(status.stage, 'error');
  assert.match(status.error, /disk space/);
  assert.deepEqual(await fs.readdir(projectPath(id, 'out')), ['Story.mp4']);
  assert.equal(await fs.readFile(projectPath(id, 'out/Story.mp4'), 'utf8'), 'keep');
});

test('a failure to record a published MP4 takes that MP4 back', async t => {
  const id = 'receipt';
  const real = disk.writeFileSync;
  t.mock.method(disk, 'writeFileSync', (...args: Parameters<typeof real>) => {
    if (String(args[1]).includes('"stage":"done"')) throw Object.assign(new Error('ENOSPC'), {code: 'ENOSPC'});
    real(...args);
  });
  const status = await (await begin(id)).finished;
  assert.equal(status.stage, 'error');
  assert.match(status.error, /disk space/);
  assert.deepEqual(await fs.readdir(projectPath(id, 'out')), []);
  recoverDesktopExports(id);
  assert.equal(desktopExportJobs(id)[0].status.stage, 'error');
});

test('damaged receipts revoke sharing under protection without hiding the MP4 or following links', async () => {
  const id = 'record';
  await registerSourcePrivacy(id, masked);
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(masked));
  const job = await begin(id, write, {filename: 'private'}, masked);
  const status = await job.finished;
  assert.equal(status.stage, 'done');
  await assertShareableExport(id, status.out);
  const journal = projectPath(id, '.studio/exports/' + job.id + '.json');
  await fs.writeFile(journal, '{');
  await assert.rejects(assertShareableExport(id, status.out), /review/i);
  assert.equal((await listExports(id))[0].review, true);
  await fs.unlink(journal);
  await fs.symlink(projectPath(id, 'edit.json'), journal);
  await assert.rejects(assertShareableExport(id, status.out), /review/i);
});

test('an inaccessible export journal cannot block other videos on startup or accept new exports', async t => {
  t.mock.method(console, 'warn', () => {});
  const id = 'broken';
  await fs.mkdir(projectPath(id, '.studio'), {recursive: true});
  const unrelated = await fs.mkdtemp(path.join(root, 'unrelated-'));
  await fs.symlink(unrelated, projectPath(id, '.studio/exports'));
  assert.doesNotThrow(() => recoverDesktopExports(id));
  await assert.rejects(begin(id));
  assert.deepEqual(await fs.readdir(unrelated), []);
});

test('privacy is rechecked before the startup retry touches any frames', async () => {
  const id = 'retry';
  let attempts = 0;
  const job = await begin(id, async input => {
    if (++attempts > 1) return write(input);
    await registerSourcePrivacy(id, masked);
    throw new Error('Visited "http://localhost:3000/index.html" but got no response.');
  });
  assert.equal((await job.finished).stage, 'error');
  assert.equal(attempts, 1);
  assert.deepEqual(await listExports(id), []);
});

test('the renderer cannot rewrite the original coverage used at publication', async () => {
  const id = 'mutation';
  const job = await begin(id, async input => {
    input.edit.clips[0].blur = masked.clips[0].blur;
    await registerSourcePrivacy(id, masked);
    await write(input);
  });
  assert.equal((await job.finished).stage, 'error');
  assert.deepEqual(await listExports(id), []);
});

test('a verified animation-only export stays shareable when another recording is masked', async () => {
  const id = 'animation';
  const animation: EditDoc = {...cut,clips:[],scenes:[{version:1,id:'logo',name:'Logo',from:0,frames:60,
    layers:[{type:'logo',id:'mark',size:100}]}]};
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(animation));
  await registerSourcePrivacy(id, masked);
  const result = await (await begin(id, write, {filename:'Animation'}, animation)).finished;
  assert.equal(result.stage, 'done');
  await assertShareableExport(id, result.out);
  await fs.writeFile(projectPath(id, result.out), 'replacement');
  await assert.rejects(assertShareableExport(id, result.out), /review/i);
});

test('a fitted export keeps its partial mask coverage until another crop needs protection', async () => {
  const id = 'fitted';
  const clip = {...cut.clips[0], blur: [{x: .3, y: .2, w: .4, h: .3}]};
  const fitted: EditDoc = {...cut, clips: [{...clip, fit: 'fit'}]};
  await fs.writeFile(projectPath(id, 'edit.json'), JSON.stringify(fitted));
  await registerSourcePrivacy(id, fitted);
  const result = await (await begin(id, write, {filename: 'fit'}, fitted)).finished;
  assert.equal(result.stage, 'done');
  await assertShareableExport(id, result.out);
  await registerSourcePrivacy(id, {...cut, clips: [clip]});
  await assert.rejects(assertShareableExport(id, result.out), /review/i);
});

test('cancelling during final verification stops reading the movie before retry', async t => {
  const id = 'hashcancel';
  let bytes = 0;
  let cancelled = false;
  const read = disk.createReadStream;
  const streams = t.mock.method(disk, 'createReadStream', (...args: Parameters<typeof read>) => {
    const stream = read(...args);
    if (String(args[0]).endsWith('/video.mp4')) {
      stream.on('data', chunk => { bytes += chunk.length; });
      cancelled = cancelRender(id,renderStatus(id)!.id).accepted;
    }
    return stream;
  });
  const job = await begin(id, async ({outputLocation})=>fs.writeFile(outputLocation,Buffer.alloc(1024*1024)));
  assert.equal((await job.finished).stage,'cancelled');
  streams.mock.restore();
  assert.ok(cancelled);
  assert.equal(bytes,0);
  assert.deepEqual(await listExports(id),[]);
  assert.equal((await (await begin(id)).finished).stage,'done');
});

const full = (code='ENOSPC') => Object.assign(new Error('Write failed in '+root),{code});

test('a full disk before the first journal write reports a space problem and accepts a later retry',async t=>{
  const id='queuefull';
  const create=t.mock.method(disk,'mkdirSync',()=>{throw full();},{times:1});
  await assert.rejects(begin(id),/disk space/i);
  create.mock.restore();
  assert.deepEqual(desktopExportJobs(id),[]);
  assert.equal((await (await begin(id)).finished).stage,'done');
});

test('an encoder quota failure preserves the last movie, clears partial data and persists safe retry guidance',async t=>{
  t.mock.method(console,'error',()=>{});
  const id='encodefull';
  await (await begin(id)).finished;
  const failed=await begin(id,async ({outputLocation,attempt})=>{
    await fs.writeFile(outputLocation,'partial');
    attempt.report(.55,99);
    throw new Error('Encoder stopped at '+outputLocation,{cause:full('EDQUOT')});
  });
  const status=await failed.finished;
  assert.equal(status.stage,'error');
  assert.match(status.error,/free up.*space/i);
  assert.ok(!status.error.includes(root));
  assert.equal(disk.existsSync(projectPath(id,'.studio/exports/'+failed.id)),false);
  assert.deepEqual(await fs.readdir(projectPath(id,'out')),['Story.mp4']);
  assert.equal(await fs.readFile(projectPath(id,'out/Story.mp4'),'utf8'),'movie');
  recoverDesktopExports(id);
  assert.deepEqual(desktopExportJobs(id)[0].status,status);
  assert.equal((await (await begin(id)).finished).stage,'done');
  assert.deepEqual(desktopExportJobs(id).map(row=>row.status.stage),['done','error','done']);
});

test('a disk failure after the final journal rename cannot leave history pointing at a rolled-back movie',async t=>{
  const id='flushfull';
  const {renameSync,fsyncSync,writeFileSync}=disk;
  let renamed=false;
  t.mock.method(disk,'renameSync',(...args:Parameters<typeof renameSync>)=>{
    renameSync(...args);
    if (String(args[1]).endsWith('.json') && disk.readFileSync(args[1],'utf8').includes('"stage":"done"')) renamed=true;
  });
  t.mock.method(disk,'fsyncSync',(fd:number)=>{if (renamed) throw full(); fsyncSync(fd);});
  t.mock.method(disk,'writeFileSync',(...args:Parameters<typeof writeFileSync>)=>{
    if (renamed) throw full();
    writeFileSync(...args);
  });
  const result=await (await begin(id)).finished;
  assert.ok(renamed);
  t.mock.restoreAll();
  recoverDesktopExports(id);
  assert.deepEqual(desktopExportJobs(id)[0].status,result);
  assert.equal(result.stage,'done');
  assert.equal(await fs.readFile(projectPath(id,result.out),'utf8'),'movie');
  assert.deepEqual(await fs.readFile(projectPath(id,'edit.json'),'utf8'),raw);
});
