// Exercise a clean checkout with generated media, a private test library and stub chat.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';

const root = path.resolve(import.meta.dirname, '..');
const library = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-check-'));
const videos = path.join(library, 'videos');
await fs.mkdir(videos);

const probe = net.createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const {port} = probe.address();
await new Promise(resolve => probe.close(resolve));
assert.notEqual(port, 4317);
const env = {
  ...process.env,
  STUDIO_PORT: String(port),
  STUDIO_REPO: library,
  STUDIO_STATE: path.join(library, '.state'),
  STUDIO_TIMELINE_CACHE: path.join(library, '.state', 'timeline-media'),
  STUDIO_CHAT_STUB: '1',
};

const server = spawn(process.execPath, ['server/index.ts'], {cwd: root, env, stdio: ['ignore', 'pipe', 'inherit']});
const stopped = once(server, 'exit');
let check;
function interrupt() {
  check?.kill();
  server.kill();
}
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
async function run(script, ...args) {
  check = spawn(process.execPath, ['scripts/' + script, ...args], {cwd: root, env, stdio: 'inherit'});
  const [code, signal] = await once(check, 'exit');
  check = undefined;
  if (code !== 0) throw new Error(script + ' failed with ' + (signal ?? code));
}
// Accept only this server's exact startup line; Vite may print unrelated lines first.
async function waitForReady(child, expected, timeoutMs = 30000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const lines = createInterface({input: child.stdout, signal: timeout});
  const exited = once(child, 'exit').then(([code, signal]) => {
    throw new Error('Test server exited before reporting its port: ' + (signal ?? code));
  });
  try {
    const ready = (async () => {
      for await (const line of lines) {
        if (line === expected) return;
      }
      throw new Error('Test server closed its output before reporting its port');
    })();
    await Promise.race([ready, exited]);
  } catch (error) {
    // Readline ends quietly on abort, so check the timer rather than the error name.
    if (timeout.aborted) throw new Error('Test server did not report its expected port within ' + timeoutMs / 1000 + ' seconds');
    throw error;
  } finally {
    lines.close();
  }
}

async function checkEditor() {
  await run('check-first-run.mjs');
  await run('check-home.mjs');
  await run('check-agent-chat.mjs');
  await run('check-export-ui.mjs');
  if (process.argv.includes('--workspaces')) {
    const args = process.argv.includes('--uncached-history') ? ['--uncached-history'] : [];
    await run('check-workspaces.mjs', ...args);
    return;
  }
  await run('check-workspaces.mjs', '--keep');
  const projects = (await fs.readdir(videos)).filter(name => name.startsWith('zz-workspaces-'));
  assert.equal(projects.length, 1);
  await run('check-soundtrack-render.mjs');
  await run('layout-check.mjs', '--base', projects[0]);
  if (process.argv.includes('--compare-frames')) {
    await run('frame-samples.mjs');
    await run('preview-check.mjs');
  }
  await run('check-audio-render.mjs');
  await run('check-blur-render.mjs');
  await run('check-transitions.mjs');
  await run('check-text-motion.mjs');
  await run('check-freehand.mjs');
  await run('check-sounds.mjs');
  await run('check-effects.mjs');
  await run('check-comments.mjs');
  await run('check-comment-box.mjs');
  // These use the Mac's own readers of people, pictures, codes and speech. The last needs macOS 26.
  if (process.platform === 'darwin') for (const script of ['check-backdrop.mjs', 'check-overlays.mjs', 'check-share.mjs']) await run(script);
  if (process.platform === 'darwin' && Number(os.release().split('.')[0]) >= 25) await run('check-voice.mjs');
}

let passed = false;
try {
  // Wait for our own server to bind. An existing server on a reused port must never receive a test write.
  await waitForReady(server, 'Studio running at http://127.0.0.1:' + port);
  console.log('Using an isolated library with generated footage and local chat fixtures.');
  await checkEditor();
  passed = true;
  console.log('Editor verification passed.');
} finally {
  server.kill();
  await stopped;
  if (passed && !process.argv.includes('--keep')) await fs.rm(library, {recursive: true, force: true, maxRetries: 3});
  else console.log('Local test library and screenshots in ' + library);
}
