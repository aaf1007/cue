// Run a built utility process against an isolated editor profile. The folder response replaces
// the native chooser, keeping the renderer unable to supply its own local path.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFile, realpath} from 'node:fs/promises';
import path from 'node:path';

async function requireTestRoot(root) {
  assert.equal(await realpath(root), root);
  assert.equal(await readFile(path.join(root, '.cue-test-root'), 'utf8'), 'isolated\n');
}

export async function startFixtureBackend({directory,skillDirectory} = {}) {
  const root = process.cwd();
  assert.equal(root, process.env.CUE_TEST_ROOT);
  assert.equal(root, process.env.STUDIO_REPO);
  assert.equal(root, process.env.HOME);
  await requireTestRoot(root);
  for (const folder of [directory,skillDirectory]) {
    if (!folder) continue;
    assert.equal(folder, await realpath(folder));
    await requireTestRoot(path.dirname(folder));
  }
  const app = process.env.CUE_DESKTOP_ROOT;
  process.parentPort = new EventEmitter();
  const ready = new Promise(resolve => {
    process.parentPort.postMessage = message => {
      if (message.port && message.token) resolve(message);
      if (message.type !== 'choose-browser-project' && message.type !== 'choose-skill-folder') return;
      const selected = message.type === 'choose-skill-folder' ? skillDirectory : directory;
      assert.ok(selected, 'Unexpected folder chooser');
      process.parentPort.emit('message', {data: {type:'browser-project', id:message.id, directory:selected}});
    };
  });
  await import(path.join(app, 'server/index.mjs'));
  return ready;
}

export async function startFixtureServer(options) {
  const {port, token} = await startFixtureBackend(options);
  return async (route, {method = 'GET', body, base, signal} = {}) => {
    assert.ok(route.startsWith('/api/'));
    const headers = {Authorization: 'Bearer ' + token};
    if (base) headers['X-Base-Hash'] = base;
    const upload = Buffer.isBuffer(body);
    if (body) headers['Content-Type'] = upload ? 'application/octet-stream' : 'application/json';
    const response = await fetch('http://127.0.0.1:' + port + route, {
      method, headers, signal, body: upload ? body : JSON.stringify(body), redirect: 'error',
    });
    if (!response.ok) throw new Error(route + ' failed: ' + await response.text());
    if (response.headers.get('content-type') === 'image/png') return Buffer.from(await response.arrayBuffer());
    return response.json();
  };
}
