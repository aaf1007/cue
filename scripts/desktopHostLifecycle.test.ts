// Opt-in Mac test. Run the real main process with hidden windows, a disposable utility and dialog answers.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {build} from 'esbuild';

const server = `
  import express from 'express';
  import {desktopHost, reportDesktopExport} from './server/desktop.ts';
  const app = express();
  const ready = desktopHost(app);
  app.get('/', (req, res) => res.set('Content-Security-Policy', "default-src 'none'; connect-src 'self'")
    .type('html').send('<title>Test</title>'));
  const listener = app.listen(0, '127.0.0.1', () => ready(listener));
  process.parentPort.on('message', ({data}) => {
    if (data === 'shutdown') return listener.close(() => process.exit(0));
    reportDesktopExport(data);
  });
`;

const exercise = `
  const {app, BrowserWindow, dialog, utilityProcess} = require('electron');
  const assert = require('node:assert/strict');
  const {once} = require('node:events');
  const warnings = [];
  let answer = 0;
  dialog.showMessageBoxSync = (owner, options) => {
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    warnings.push(options.message);
    return answer;
  };
  let worker;
  const fork = utilityProcess.fork;
  utilityProcess.fork = (...args) => worker = fork(...args);
  app.on('browser-window-created', (_, win) => { win.show = () => {}; });
  async function nextWindow() {
    const [, win] = await once(app, 'browser-window-created');
    await once(win.webContents, 'did-finish-load');
    return win;
  }
  async function render(id, stage, count) {
    const update = once(worker, 'message');
    worker.postMessage({id, stage, progress: 0});
    assert.deepEqual((await update)[0], {activeExports: count});
  }
  async function exercise() {
    console.log('Starting editor');
    const first = nextWindow();
    require('./main.cjs');
    const editor = await first;
    console.log('Opening player');
    const newPlayer = nextWindow();
    await editor.webContents.executeJavaScript('void window.open("/media/demo/out/test.mp4")', true);
    const player = await newPlayer;
    console.log('Reopening editor beside player');
    const closed = once(editor, 'closed');
    editor.close();
    await closed;
    assert.equal(player.isDestroyed(), false);
    const reopened = nextWindow();
    app.emit('activate');
    const restored = await reopened;
    assert.equal(restored.webContents.getURL(), 'cue://app/');
    player.close();
    console.log('Checking active exports');
    await render('a', 'bundling', 1);
    await render('b', 'rendering', 2);
    await render('a', 'done', 1);
    restored.close();
    assert.match(warnings.pop(), /export/i);
    assert.equal(restored.isDestroyed(), false);
    app.quit();
    assert.match(warnings.pop(), /export/i);
    await render('b', 'cancelled', 0);
    console.log('Checking unsaved edits');
    await restored.webContents.executeJavaScript('window.onbeforeunload = e => { e.preventDefault() }; void 0', true);
    for (const leave of [() => restored.close(), () => app.quit()]) {
      const vetoed = once(restored.webContents, 'will-prevent-unload');
      leave();
      await vetoed;
      assert.match(warnings.pop(), /saved/i);
      assert.equal(restored.isDestroyed(), false);
      assert.equal(await restored.webContents.executeJavaScript('fetch("/").then(r => r.status)'), 200);
    }
    console.log('Quitting and waiting for utility exit');
    answer = 1;
    worker.on('exit', code => console.log('utility exit', code));
    app.quit();
  }
  exercise().catch(error => { console.error(error); app.exit(1); });
`;

test('Mac lifecycle protects active exports and unsaved edits, and reopens the editor beside a player', {
  skip: process.platform !== 'darwin' || process.env.CUE_TEST_ELECTRON !== '1',
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cue-lifecycle-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 3}));
  const app = path.join(root, 'app');
  const sandbox = path.join(root, 'sandbox');
  await mkdir(sandbox);
  await build({entryPoints: ['desktop/main.ts'], platform: 'node', format: 'cjs', bundle: true, external: ['electron'],
    outfile: path.join(app, 'main.cjs')});
  await build({stdin: {contents: server, resolveDir: process.cwd()}, platform: 'node', format: 'esm', bundle: true,
    banner: {js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);'},
    outfile: path.join(app, 'server/index.mjs')});
  await writeFile(path.join(app, 'package.json'), '{"name":"cue-test","main":"exercise.cjs"}');
  await writeFile(path.join(app, 'exercise.cjs'), exercise);
  const electron = path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  // Allow the host's 30 s startup watchdog to report a server failure before killing Electron.
  const launch = () => promisify(execFile)(electron, [app], {cwd: root, timeout: 60000, killSignal: 'SIGKILL',
    env: {PATH: '/usr/bin:/bin', CUE_TEST_ROOT: sandbox, HOME: sandbox, TMPDIR: root}});
  await assert.rejects(launch(), {code: 1, stderr: /\.cue-test-root/});
  assert.ok(!(await readdir(sandbox)).includes('videos'));
  await writeFile(path.join(sandbox, '.cue-test-root'), 'isolated\n');
  const {stdout} = await launch();
  assert.match(stdout, /utility exit 0/);
});
