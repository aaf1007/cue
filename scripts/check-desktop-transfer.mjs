// Run on macOS. Exercise the actual cue: protocol and download events without opening a real
// chooser, starting a utility, accessing a live library, or letting any download reach disk.
import {execFile} from 'node:child_process';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {build} from 'esbuild';

const page = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import {ImportProject} from './src/desktop/ImportProject.tsx';
  createRoot(document.body).render(<div className="cue-desktop">
    <ImportProject onClose={() => document.title = 'closed'} onImported={id => document.title = id} />
  </div>);
`;

async function exercise() {
  const {app, dialog, utilityProcess, session} = require('electron');
  const {createServer} = require('node:http');
  const {readFileSync} = require('node:fs');
  const {randomUUID} = require('node:crypto');
  const {EventEmitter, once} = require('node:events');
  const assert = require('node:assert/strict');
  const root = process.env.CUE_TEST_ROOT;
  assert.ok(root && root === process.cwd());
  app.setPath('downloads', root);
  const worker = new EventEmitter();
  dialog.showOpenDialog = async () => { throw new Error('Unexpected folder prompt'); };
  dialog.showErrorBox = (_, message) => { console.error(message); app.exit(1); };
  const token = randomUUID();
  const videoId = 'import-' + randomUUID();
  const result = {projectId:videoId, videoId, media:2, comments:1, versions:12, keptCuts:3, exports:0};
  let answer;
  let error;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    if (req.url === '/') return res.end('<!doctype html><link rel="stylesheet" href="/page.css"><body><script src="/page.js"></script>');
    if (req.url === '/page.js' || req.url === '/page.css') {
      res.setHeader('Content-Type', req.url.endsWith('js') ? 'text/javascript' : 'text/css');
      return res.end(readFileSync('.' + req.url));
    }
    if (req.url === '/media/demo/out/test.mp4') return res.writeHead(200, {'Content-Type':'video/mp4'}).end('synthetic');
    if (req.url !== '/api/desktop/import') return res.writeHead(404).end();
    if (answer === undefined) return res.writeHead(403).end();
    assert.equal(req.method, 'POST');
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(body, '{}');
    const id = randomUUID();
    worker.postMessage = reply => {
      assert.deepEqual(reply, {type:'browser-project', id, directory:answer});
      res.setHeader('Content-Type', 'application/json');
      if (error) return res.writeHead(422).end(JSON.stringify({error}));
      res.end(JSON.stringify(answer ? result : {cancelled:true}));
    };
    worker.emit('message', {type:'choose-browser-project', id});
  });
  utilityProcess.fork = () => {
    server.listen(0, '127.0.0.1', () => worker.emit('message', {port:server.address().port, token}));
    return worker;
  };
  const opened = once(app, 'browser-window-created');
  app.on('browser-window-created', (_, win) => { win.show = () => {}; });
  require('./main.cjs');
  const [, win] = await opened;
  const web = win.webContents;
  await once(web, 'did-finish-load');
  const evaluate = code => web.executeJavaScript(code, true);
  const waitFor = async code => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate("!!(" + code + ")")) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(code + ' failed. ' + await evaluate('document.body.innerText'));
  };
  const choose = 'document.querySelector("dialog .cue-primary")';
  await waitFor('document.querySelector("dialog:modal")');
  // Even a same-origin subframe in this deliberately less restrictive test page cannot prompt.
  assert.equal(await evaluate(`(async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    try {
      await frame.contentWindow.fetch("cue://app/api/desktop/import", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:"{}",
      });
      return false;
    } catch { return true; }
    finally { frame.remove(); }
  })()`), true);
  const copy = await evaluate('document.body.innerText');
  for (const word of ['copy', 'chat', 'preferences', 'drafts', 'space', 'edit.json']) assert.ok(copy.toLowerCase().includes(word), word);
  for ([answer, error] of [[null], [root, 'Restore the missing recording.'], [root]]) {
    const opened = Promise.withResolvers();
    dialog.showOpenDialog = (owner, options) => {
      return new Promise(finish => opened.resolve({owner, options, finish}));
    };
    await evaluate(choose + '.click()');
    await waitFor('document.querySelector("progress")');
    const {owner, options, finish} = await opened.promise;
    for (let i = 0; i < 2; i++) {
      const handled = await evaluate(`!document.querySelector("dialog").dispatchEvent(
        new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}))`);
      assert.ok(handled, 'Escape must stay inside an import until the operation has finished');
    }
    assert.equal(owner, win);
    assert.ok(options.properties.includes('openDirectory'));
    assert.ok(!options.properties.includes('multiSelections'));
    finish({canceled:!answer, filePaths:answer ? [answer] : []});
    await waitFor('!document.querySelector("progress")');
    assert.equal(await evaluate('document.title'), '');
    assert.equal(await evaluate('document.querySelector("[role=alert]")?.innerText'), error);
    assert.equal(await evaluate('!!document.querySelector("dl")'), !!answer && !error);
    assert.equal(await evaluate('document.activeElement.matches(".cue-primary")'), true);
    if (error) {
      win.setContentSize(340, 420);
      await evaluate('document.documentElement.dataset.theme = "dark"');
      await waitFor('window.innerWidth <= 340');
    }
  }
  assert.match(await evaluate('document.body.innerText'), /12/);
  assert.ok(await evaluate('document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth'));
  await evaluate(choose + '.click()');
  assert.equal(await evaluate('document.title'), videoId);

  let warning;
  dialog.showMessageBoxSync = (_, options) => { warning = options.message; return 0; };
  worker.emit('message', {activeExports:1});
  win.close();
  assert.match(warning, /export/i);
  assert.ok(!win.isDestroyed());
  worker.emit('message', {activeExports:0});
  worker.emit('message', {importing:true});
  warning = undefined;
  win.close();
  assert.match(warning, /import/i);
  assert.ok(!win.isDestroyed());
  worker.emit('message', {activeExports:2});
  win.close();
  assert.match(warning, /import/i);
  assert.match(warning, /export/i);
  assert.ok(!win.isDestroyed());
  worker.emit('message', {importing:false});
  worker.emit('message', {activeExports:0});

  for (const ext of ['png', 'mp4']) {
    const captured = new Promise(resolve => session.defaultSession.once('will-download', (event, item) => {
      const options = item.getSaveDialogOptions();
      event.preventDefault();
      resolve(options);
    }));
    await evaluate(`{ const a = document.createElement("a"); a.download = "test.${ext}";
      a.href = "${ext}" === "png" ? URL.createObjectURL(new Blob(["test"], {type:"image/png"})) : "/media/demo/out/test.mp4";
      a.click(); }`);
    const options = await captured;
    assert.equal(options.title, 'Save a Copy');
    assert.deepEqual(options.filters[0].extensions, [ext]);
  }
  console.log('Mac import dialog, cancellation, error retry, explicit open and Save a Copy passed.');
}

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cue-transfer-ui-')));
try {
  await writeFile(path.join(root, '.cue-test-root'), 'isolated\n', {flag:'wx'});
  await writeFile(path.join(root, 'package.json'), '{"name":"cue-transfer","main":"exercise.cjs"}');
  await writeFile(path.join(root, 'exercise.cjs'), `(${exercise})().then(() => require('electron').app.exit(0),
    error => { console.error(error); require('electron').app.exit(1); });`);
  await build({entryPoints:['desktop/main.ts'], platform:'node', format:'cjs', bundle:true, external:['electron'],
    outfile:path.join(root, 'main.cjs')});
  await build({stdin:{contents:page, resolveDir:process.cwd(), loader:'tsx'}, bundle:true, loader:{'.woff2':'dataurl'},
    outfile:path.join(root, 'page.js')});
  const binary = path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const {stdout} = await promisify(execFile)(binary, [root], {cwd:root, timeout:20000, killSignal:'SIGKILL',
    env:{PATH:'/usr/bin:/bin', CUE_TEST_ROOT:root, HOME:root, TMPDIR:root}});
  process.stdout.write(stdout);
} finally {
  await rm(root, {recursive:true, force:true, maxRetries:3});
}
