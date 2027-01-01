import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir, userInfo} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {allowPermission, desktopStorage, serverEnvironment, approvedLink} from '../desktop/host.ts';
import {editorURL, isExportURL, proxyRequest, type Backend} from '../desktop/proxy.ts';
import {bindMotion} from '../shared/originalMotion.ts';
import {coralBurst} from '../shared/motionExamples.ts';
import {emptyEdit, type TextItem} from '../shared/types.ts';

const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'cue-host-')));
after(() => rm(temp, {recursive: true, force: true}));
const root = path.join(temp, 'Cue.app');
const sandbox = path.join(temp, 'sandbox');
const defaults = {movies: path.join(temp, 'Movies'), userData: path.join(temp, 'profile')};
async function markTestRoot(dir: string): Promise<void> {
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, '.cue-test-root'), 'isolated\n');
}
await markTestRoot(sandbox);
const storage = desktopStorage({...defaults, testRoot: sandbox});
const env = serverEnvironment({root, storage, env: {
  PATH: '/usr/bin:/bin', HOME: temp, CUE_TEST_ROOT: sandbox, STUDIO_PORT: '4317',
  STUDIO_STATE: '/wrong', STUDIO_REPO: '/wrong', STUDIO_TIMELINE_CACHE: '/wrong',
  NODE_OPTIONS: '--inspect', CODEX_HOME: '/wrong', CLAUDE_CONFIG_DIR: '/wrong', UNRELATED_SECRET: 'test',
}});

test('desktop uses its own library and profile, independent of the checkout and browser overrides', () => {
  const real = desktopStorage(defaults);
  assert.equal(real.repo, path.join(defaults.movies, 'Cue Desktop'));
  assert.equal(real.userData, defaults.userData);
  assert.equal(env.CUE_DESKTOP_ROOT, root);
  assert.equal(env.PATH?.split(path.delimiter)[0], path.join(root, 'tools'));
  assert.equal(env.STUDIO_REPO, sandbox);
  assert.equal(env.STUDIO_STATE, path.join(storage.userData, 'state'));
  assert.ok(storage.userData.startsWith(sandbox + path.sep));
  assert.equal(env.HOME, sandbox);
  for (const key of ['STUDIO_TIMELINE_CACHE', 'NODE_OPTIONS', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'UNRELATED_SECRET']) {
    assert.equal(env[key], undefined, key);
  }
});

test('a normal Finder launch finds Homebrew helpers without consulting the shell or changing the sandbox', () => {
  const {PATH} = serverEnvironment({root, storage: desktopStorage(defaults), env: {PATH:'/usr/bin:/bin'}});
  assert.deepEqual(PATH?.split(':'), [path.join(root, 'tools'), '/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin']);
  assert.equal(env.PATH, path.join(root, 'tools') + ':/usr/bin:/bin');
});

test('invalid test roots or links to another library fail closed', async () => {
  for (const testRoot of ['', 'relative', '/']) assert.throws(() => desktopStorage({...defaults, testRoot}));
  const testRoot = path.join(temp, 'linked');
  await markTestRoot(testRoot);
  await symlink(temp, path.join(testRoot, 'videos'), 'dir');
  assert.throws(() => desktopStorage({...defaults, testRoot}));
});

test('a sandbox must have its own plain marker with the exact opt-in text', async () => {
  const testRoot = path.join(temp, 'unmarked');
  await mkdir(testRoot);
  const marker = path.join(testRoot, '.cue-test-root');
  const check = () => desktopStorage({...defaults, testRoot});
  assert.throws(check, /\.cue-test-root/);
  await writeFile(marker, 'isolated');
  assert.throws(check, /\.cue-test-root/);
  await rm(marker);
  await symlink(path.join(sandbox, '.cue-test-root'), marker);
  assert.throws(check, /\.cue-test-root/);
  await rm(marker);
  await mkdir(marker);
  assert.throws(check, /\.cue-test-root/);
});

test('a marker cannot opt a live profile, library or symlinked alias into tests', async () => {
  assert.throws(() => desktopStorage({...defaults, testRoot: userInfo().homedir}), /live/);
  for (const testRoot of [defaults.userData, path.join(defaults.movies, 'Cue'), path.join(defaults.movies, 'Cue Desktop')]) {
    await markTestRoot(testRoot);
    assert.throws(() => desktopStorage({...defaults, testRoot}), /live/);
  }
  const alias = path.join(temp, 'alias');
  await symlink(defaults.movies, alias, 'dir');
  assert.throws(() => desktopStorage({...defaults, testRoot: path.join(alias, 'Cue')}), /live/);
  const loop = path.join(temp, 'loop');
  await symlink(loop, loop);
  assert.throws(() => desktopStorage({...defaults, testRoot: loop}), {code: 'ELOOP'});
});

test('the editor opens only fixed guides or a blank Cue issue without project data', () => {
  const codex = 'https://developers.openai.com/codex/cli/';
  const claude = 'https://code.claude.com/docs/en/quickstart';
  for (const guide of [codex, claude, 'https://github.com/aaf1007/cue/issues/new']) {
    assert.equal(approvedLink(guide), guide);
    for (const suffix of ['#token', '?q=project', 'more', '/../', '%2f', ' ']) {
      assert.equal(approvedLink(guide + suffix), undefined);
    }
  }
  for (const url of ['file:///tmp/setup', 'javascript:alert(1)', 'http://developers.openai.com/codex/cli/',
    'https://github.com/other/project/issues/new','https://github.com/aaf1007/cue/issues/new?body=private',
    'https://developers.openai.com.evil.test/codex/cli/', 'https://code.claude.com@evil.test/docs/en/quickstart']) {
    assert.equal(approvedLink(url), undefined);
  }
});

test('only a finished Cue movie can open in a player window', () => {
  assert.ok(isExportURL('cue://app/media/demo/out/Hello%20there.mp4'));
  assert.ok(isExportURL('cue://app/media/demo/out/Hello%20there.mov'));
  for (const url of ['file:///tmp/demo.mp4', 'https://app/media/demo/out/cut.mp4', 'cue://app.evil/media/demo/out/cut.mp4',
    'cue://app/media/demo/out/test.webm', 'cue://app/media/demo/raw/cut.mov', 'cue://app/media/demo/out/..%2fscript.mov',
    'cue://app/media/demo/out/%2ehidden.mov', 'cue://app/media/demo/out/cut.tmp.mov', 'cue://app/media/demo/out/%20.mov',
    'cue://app/media/demo/out/test.html', 'cue://app/media/demo/raw/cut.mp4', 'cue://app/media/demo/out/..%2fscript.mp4',
    'cue://app/media/demo/out/x%5Cscript.mp4', 'cue://app/media/demo/out/.hidden.mp4', 'cue://app/media/demo/out/%ZZ.mp4']) {
    assert.equal(isExportURL(url), false, url);
  }
});

test('the editor can copy text, show fullscreen previews and request only microphone audio', () => {
  const frame = {isMainFrame: true, url: editorURL};
  for (const permission of ['fullscreen', 'clipboard-sanitized-write', 'media', 'notifications']) {
    const request = {...frame, permission, mediaTypes: ['audio']};
    assert.equal(allowPermission(request), true);
    assert.equal(allowPermission({...request, isMainFrame: false}), false);
    assert.equal(allowPermission({...request, url: 'https://app/'}), false);
  }
  for (const mediaTypes of [[], ['video'], ['audio', 'video'], ['unknown']]) {
    assert.equal(allowPermission({...frame, permission: 'media', mediaTypes}), false);
  }
  for (const permission of ['clipboard-read', 'display-capture', 'openExternal', 'fileSystem', 'unknown']) {
    assert.equal(allowPermission({...frame, permission}), false);
  }
});

test('the movie player uses a script-free document and refuses non-export targets', async () => {
  const watch = (url: string) => proxyRequest(new Request(editorURL + 'play?src=' + encodeURIComponent(url)),
    {port: 0, token: 'unused'});
  const page = await watch('cue://app/media/demo/out/clip%22%20one.mp4');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'; media-src 'self'/);
  const html = await page.text();
  assert.match(html, /<video[^>]+src="\/media\/demo\/out\/clip%22%20one.mp4"/);
  assert.doesNotMatch(html, /<script/);
  const mov = await watch('cue://app/media/demo/out/My%20cut.mov');
  assert.equal(mov.status, 200);
  assert.match(await mov.text(), /<video[^>]+src="\/media\/demo\/out\/My%20cut\.mov"/);
  assert.equal((await watch('cue://app/api/projects')).status, 403);
  assert.equal((await watch('https://example.org/out/remote.mp4')).status, 403);
});

test('proxy streams the upload before EOF, preserves editor headers and never follows a redirect', {timeout: 5000}, async t => {
  let firstChunk!: (value: string) => void;
  const first = new Promise<string>(resolve => { firstChunk = resolve; });
  let requests = 0;
  const server = http.createServer(async (req, res) => {
    requests++;
    const chunks = [];
    for await (const chunk of req) {
      firstChunk(String(chunk));
      chunks.push(chunk);
    }
    if (req.url === '/redirect') return res.writeHead(307, {Location: '/leak'}).end();
    res.end(JSON.stringify({body: Buffer.concat(chunks).toString(), base: req.headers['x-base-hash'], cookie: req.headers.cookie}));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const target = {port: (server.address() as AddressInfo).port, token: 'private'};
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  const init = {method: 'POST', headers: {'X-Base-Hash': 'old', Cookie: 'ignored'}, body: stream.readable, duplex: 'half'};
  const response = proxyRequest(new Request(editorURL + 'upload', init), target);
  await writer.write(Buffer.from('one'));
  assert.equal(await first, 'one');
  await writer.write(Buffer.from('two'));
  await writer.close();
  assert.deepEqual(await (await response).json(), {body: 'onetwo', base: 'old'});
  const refused = await proxyRequest(new Request(editorURL + 'redirect'), target);
  assert.equal(refused.status, 502);
  assert.equal(refused.headers.get('location'), null);
  assert.equal(requests, 2);
});

test('desktop server and protocol agree on a private, temporary loopback listener', {timeout: 20000}, async t => {
  const dir = path.join(sandbox, 'videos/demo/raw');
  await mkdir(dir, {recursive: true});
  await writeFile(path.join(dir, 'shot one.mp4'), '0123456789');
  await writeFile(path.join(dir, '../edit.json'), JSON.stringify(emptyEdit()));
  await mkdir(path.join(root, 'ui', 'assets'), {recursive: true});
  await writeFile(path.join(root, 'ui', 'index.html'), '<html lang="en"><title>Studio</title><script>void 0</script></html>');
  await writeFile(path.join(root, 'ui', 'assets', 'ui.js'), 'export default "Cue"');
  // Node stands in for the Electron utility process. Inspect the render URL here only, over test IPC.
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import {renderOrigin} from './server/paths.ts';
    process.parentPort = {
      postMessage: data => process.send({...data, render: renderOrigin()}),
      on: (name, listener) => process.on(name, data => listener({data})),
    };
    await import('./server/index.ts');
  `], {env, stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
  const exited = once(child, 'exit');
  t.after(async () => { child.kill(); await exited; });
  const [ready] = await Promise.race([once(child, 'message'), exited.then(() => { throw new Error('Server exited during startup'); })]);
  const backend = ready as Backend & {render: string};
  const address = 'http://127.0.0.1:' + backend.port;
  assert.ok(backend.port > 0 && backend.port !== 4317);
  assert.ok(backend.token.length >= 32);
  assert.equal(new URL(backend.render).origin, address);
  assert.ok(new URL(backend.render).pathname.length >= 33 && !backend.render.includes(backend.token));
  const ask = (route: string, options?: RequestInit) => proxyRequest(new Request(editorURL + route, options), backend);

  await t.test('unauthenticated local callers are rejected before parsing, including media, assets and events', async () => {
    for (const route of ['/', '/api/projects', '/media/demo/raw/test.mp4', '/api/events', '/assets/ui.js']) {
      const response = await fetch(address + route, {headers: {Origin: 'cue://app'}});
      assert.equal(response.status, 403, route);
    }
    const bad = await fetch(address + '/api/projects', {method: 'POST', body: '{', headers: {'Content-Type': 'application/json'}});
    assert.equal(bad.status, 403);
    const crossSite = await fetch(address + '/api/projects', {headers: {Origin: 'https://other.example', Authorization: 'Bearer ' + backend.token}});
    assert.equal(crossSite.status, 403);
    const confused = await fetch(address + '/api/projects', {headers: {Authorization: 'Bearer ' + new URL(backend.render).pathname.slice(1)}});
    assert.equal(confused.status, 403);
  });

  await t.test('foreign initiators and authorities cannot borrow the protocol handler', async () => {
    for (const url of ['cue://remote/', 'cue://app:42/', 'cue://app//example.org/', 'http://app/']) {
      assert.equal((await proxyRequest(new Request(url), backend)).status, 403, url);
    }
    for (const initiatorOrigin of ['null', 'https://evil.example', 'cue://app.evil']) {
      const request = Object.assign(new Request(editorURL), {initiatorOrigin});
      assert.equal((await proxyRequest(request, backend)).status, 403);
    }
    assert.equal((await ask('api/projects', {headers: {Origin: 'https://evil.example'}})).status, 403);
  });

  await t.test('stable application origin serves only the packaged UI with a strict script policy', async () => {
    assert.equal(editorURL, 'cue://app/');
    const response = await ask('');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<title>Cue<\/title>/);
    if (process.platform === 'darwin') assert.match(html, /<html[^>]*data-desktop="mac"/);
    const policy = response.headers.get('content-security-policy') ?? '';
    assert.match(policy, /script-src [^;]*'sha256-/);
    assert.doesNotMatch(policy, /script-src [^;]*'unsafe-/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(![backend.token, address, backend.render].some(secret => (html + JSON.stringify([...response.headers])).includes(secret)));
    assert.equal(await (await ask('assets/ui.js')).text(), 'export default "Cue"');
    assert.equal((await ask('server/index.mjs')).status, 404);
    assert.equal((await ask('api/missing')).status, 404);
  });

  await t.test('events stream without waiting for EOF and edits stay in the test library', async () => {
    const events = await ask('api/events');
    const reader = events.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /retry:/);
    await reader.cancel();
    const answer = await ask('api/desktop/library');
    assert.equal((await answer.json()).videos[0].id, 'demo');
    const stats = await (await ask('api/timeline/stats')).json();
    assert.ok(stats.cache.dir.startsWith(storage.userData + path.sep));
  });

  await t.test('agent discovery never leaves a sandbox to pick up real account state', async () => {
    const providers = await ask('api/agents');
    assert.equal(providers.status, 200);
    assert.equal(providers.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await providers.json(), {Claude: 'missing', Codex: 'missing'});
  });

  await t.test('a broken word anchor stays editable and blocks export before a job starts', async () => {
    const item: TextItem = {id: 'phrase', kind: 'caption', clip: 'a', text: 'one by one'};
    const originalMotion = bindMotion(item, coralBurst, {first: 0, count: 3, fps: 30});
    const edit = {...emptyEdit(), clips: [{id: 'a', src: 'raw/shot one.mp4', in: 0, out: 3}],
      texts: [{...item, text: 'changed', originalMotion}]};
    const save = await ask('api/project/demo/edit', {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(edit)});
    assert.equal(save.status, 200);
    const rejected = await ask('api/project/demo/render', {method: 'POST'});
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /select replacement words/i);
    assert.equal(await (await ask('api/project/demo/render')).json(), null);
  });

  const media = 'media/demo/raw/shot%20one.mp4';
  await symlink(path.join(root, 'ui/index.html'), path.join(dir, 'link.mp4'));
  await symlink('../edit.json', path.join(dir, 'document.mp4'));

  await t.test('QuickTime exports support range requests and ignore temporary or linked movies', async () => {
    const out = path.join(dir, '../out');
    await mkdir(out, {recursive: true});
    await writeFile(path.join(out, 'My cut.mov'), '0123456789');
    await writeFile(path.join(out, 'draft.part.mov'), 'partial');
    await symlink('My cut.mov', path.join(out, 'link.mov'));
    const response = await ask('media/demo/out/My%20cut.mov', {headers: {Range: 'bytes=2-5'}});
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-type'), 'video/quicktime');
    assert.equal(await response.text(), '2345');
    assert.equal((await ask('media/demo/out/draft.part.mov')).status, 403);
    assert.equal((await ask('media/demo/out/link.mov')).status, 403);
  });

  await t.test('the editor and headless renderer can seek and read media independently', async () => {
    for (const response of [await ask(media + '?v=3', {headers: {Range: 'bytes=2-5'}}),
      await fetch(backend.render + '/' + media, {headers: {Range: 'bytes=2-5', Origin: 'http://localhost:3000'}})]) {
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
      assert.equal(await response.text(), '2345');
    }
    const head = await fetch(backend.render + '/' + media, {method: 'HEAD'});
    assert.equal(head.headers.get('content-length'), '10');
    assert.equal(await head.text(), '');
    assert.equal((await ask('media/demo/raw/missing.mp4')).status, 404);
    assert.equal((await ask('media/demo/raw/link.mp4')).status, 403);
  });

  await t.test('the render path only grants GET and HEAD of actual media and sound URLs', async () => {
    for (const route of ['', 'assets/ui.js', 'api/projects', 'api/events', 'api/chat/stub', 'api/sounds/../projects',
      'media/demo/edit.json', 'media/demo/raw/link.mp4', 'media/demo/raw/document.mp4', 'media/demo/%2e%2e%2Fother/raw/x.mp4']) {
      assert.equal((await fetch(backend.render + '/' + route)).status, 403, route);
    }
    assert.equal((await fetch(backend.render + '/' + media, {method: 'POST'})).status, 403);
    assert.equal((await fetch(backend.render + '/api/sounds/unknown.flac')).status, 400);
    assert.equal((await fetch(backend.render + '/' + media, {headers: {Origin: 'https://other.example'}})).status, 403);
  });

  const events = await ask('api/events');
  child.send('shutdown');
  assert.deepEqual(await exited, [0, null]);
  await events.text();
  await assert.rejects(fetch(address + '/api/projects'), /fetch failed/);
});
