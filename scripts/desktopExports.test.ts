import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import disk from 'node:fs';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import express from 'express';
import type {MovieWriter} from '../server/render.ts';
import type {EditDoc, RenderStatus} from '../shared/types.ts';
import {desktopExportFilename, desktopExportOptions, exportEdit} from '../shared/desktopExports.ts';

const cut: EditDoc = {
  version: 2, width: 1080, height: 1920, fps: 30, texts: [],
  clips: [{src: 'raw/take.mp4', id: 'one', in: 0, out: 1, volume: 0.4, fadeIn: 0.25}],
};

test('accept a single MP4 name and strictly validate the options, including false', () => {
  assert.equal(desktopExportFilename('  Démo 1.MP4 '), 'Démo 1.mp4');
  assert.equal(desktopExportFilename('Take 2'), 'Take 2.mp4');
  assert.deepEqual(desktopExportOptions(undefined), {quality: 'standard', includeAudio: true, includeMusic: true});
  const input = {filename: 'Take', quality: 'high', includeAudio: false, includeMusic: false};
  assert.deepEqual(desktopExportOptions(input), {...input, filename: 'Take.mp4'});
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
const {initializeDesktopLibrary} = await import('../server/desktopLibrary.ts');
const {setDesktopMediaOrigin, projectPath} = await import('../server/paths.ts');
const {startDesktopRender} = await import('../server/render.ts');
const {cancelRender, renderStatus} = await import('../server/renderJobs.ts');
const {desktopExportJobs, frozenExportMedia, recoverDesktopExports} = await import('../server/desktopExports.ts');
const {assertShareableExport, listExports} = await import('../server/exports.ts');
const {registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');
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
for (const id of ['one', 'two', 'late', 'cancel', 'change', 'legacy', 'crash', 'disk', 'tamper', 'err', 'invalid', 'scratch', 'mix', 'finish', 'copy', 'record', 'retry', 'broken', 'mutation']) {
  const dir = path.join(root, 'videos', id);
  await fs.mkdir(path.join(dir, 'raw'), {recursive: true});
  await fs.writeFile(path.join(dir, 'raw/take.mp4'), 'original');
  await fs.writeFile(path.join(dir, 'edit.json'), raw);
}
await initializeDesktopLibrary();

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
  assert.equal((await startDesktopRender('one', cut, () => {}, {revision}, write)).started, false);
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

test('media replacement fails closed even with identical length and restored mtime', async () => {
  const job = await begin('change', async input => {
    const file = projectPath('change', 'raw/take.mp4');
    const old = await fs.stat(file);
    await fs.writeFile(file, 'switched');
    await fs.utimes(file, old.atime, old.mtime);
    assert.equal(await (await fetch(input.urls['raw/take.mp4'])).text(), 'original');
    await write(input);
  });
  const result = await job.finished;
  assert.equal(result.stage, 'error');
  assert.match(result.error, /media.*changed/i);
  assert.deepEqual(await listExports('change'), []);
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

test('a kill while writing the MP4 leaves a recoverable job, no active renderer or visible partial file', async () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {writeFileSync} from 'node:fs';
    import {startDesktopRender} from './server/render.ts';
    import {initializeDesktopLibrary} from './server/desktopLibrary.ts';
    import {setDesktopMediaOrigin} from './server/paths.ts';
    await initializeDesktopLibrary();
    setDesktopMediaOrigin('http://127.0.0.1:8080/private');
    await startDesktopRender('crash', ${raw}, () => {}, {
      revision: '${revision}', options: {filename: 'Pending', includeMusic: false}
    }, async ({outputLocation}) => {
      writeFileSync(outputLocation, 'partial');
      process.kill(process.pid, 'SIGKILL');
    });
  `], {encoding: 'utf8', timeout: 20000, cwd: new URL('../', import.meta.url)});
  assert.equal(child.signal, 'SIGKILL', child.stderr);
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
