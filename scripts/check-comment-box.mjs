// Comments typed on the picture, in the real editor: a click in Agent, C and a click elsewhere, what each key does, and the
// layers under it still picked and dragged. node scripts/check-comment-box.mjs [--screenshots]
// The editor is bundled in memory over a made-up recording: no build, server of Studio's, library, provider or real footage.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {launch, sleep} from './cdp.mjs';

const folder = mkdtempSync(path.join(tmpdir(), 'comment-box-'));
const packaged = path.resolve('node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg');
execFileSync(existsSync(packaged) ? packaged : 'ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=270x480:rate=30', '-t', '4', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(folder, 'a.mp4')]);
const video = readFileSync(path.join(folder, 'a.mp4'));

const fixture = `
  import './src/theme.css';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import './src/desktop/desktop.css';
  import './src/desktop/workspace.css';
  import {EditView} from './src/components/EditView.tsx';
  import {ActivityProvider} from './src/components/AgentActivity.tsx';
  import {useWorkspaceState, workspaceClasses, WorkspaceContext} from './src/workspace.ts';
  const none = () => {};
  const desktop = (agent) => ({projectId: 'p', active: true, agent, muted: true, rate: 1, exportOptions: {title: 'Cut', projectTitle: 'P', quality: 'high', music: true},
    setRange: none, onPreview: none, onChange: none, onMedia: none, onTimeline: none, onChat: none, onRefresh: async () => {}});
  window.asked = [];
  const Shell = ({view, busy}) => {
    const ws = window.ws = useWorkspaceState();
    const agent = view === 'agent';
    const side = agent && ws.side !== 'versions' && ws.side !== 'comments' ? 'side-chat' : workspaceClasses(ws);
    return <WorkspaceContext.Provider value={ws}><div className={view === 'browser' ? '' : 'cue-desktop'} data-view={view} style={{height: '100vh'}}>
      <div style={{height: '100%'}} className={(view === 'browser' ? 'app on-edit ' : 'cue-page app on-edit cue-workspace ' + (agent ? 'cue-agent ' : 'cue-timeline ')) + side}><main className="main">
        <EditView project="p" desktop={view === 'browser' ? undefined : desktop(agent)} setContext={none} ask={(...args) => window.asked.push(args)} assistantBusy={!!busy}
          register={none} onUnsaved={none} onRestored={none} onKeys={none} />
      </main></div></div></WorkspaceContext.Provider>;
  };
  const root = createRoot(document.querySelector('#root'));
  window.show = (view, busy) => flushSync(() => root.render(<ActivityProvider><Shell view={view} busy={busy} /></ActivityProvider>));
  show('agent');
`;
const {outputFiles} = await build({
  stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, bundle: true, write: false, outdir: 'fixture', jsx: 'automatic', format: 'esm',
  loader: {'.woff2': 'dataurl'}, define: {'process.env.NODE_ENV': '"production"'},
  plugins: [{name: 'fonts', setup(builder) {
    builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents: 'export const bundledFont = () => ({})'}));
  }}],
});
const text = (end) => outputFiles.filter(({path: file}) => file.endsWith(end)).map((file) => file.text).join('\n');

let edit = {version: 2, fps: 30, width: 1080, height: 1920,
  clips: [{id: 'one', src: 'raw/a.mp4', in: 0, out: 2}, {id: 'two', src: 'raw/a.mp4', in: 1, out: 3}],
  texts: [{id: 'words', kind: 'caption', clip: 'two', text: 'HELLO THERE', x: 0.5, y: 0.45, dur: 2}]};
let saves = 0;
const media = [{src: 'raw/a.mp4', duration: 4, width: 270, height: 480, rotation: 0, hdr: false, proxy: null, thumb: null}];
const server = createServer(async (request, response) => {
  const {pathname} = new URL(request.url, 'http://x');
  const send = (type, body, status = 200, headers = {}) => response.writeHead(status, {'Content-Type': type, ...headers}).end(body);
  const json = (body) => send('application/json', JSON.stringify(body));
  if (pathname === '/') return send('text/html', '<!doctype html><html data-theme="light"><link rel="stylesheet" href="/fixture.css"><body><div id="root"></div><script type="module" src="/fixture.js"></script>');
  if (pathname === '/fixture.js') return send('text/javascript', text('.js'));
  if (pathname === '/fixture.css') return send('text/css', text('.css'));
  if (pathname === '/api/events') return void response.writeHead(200, {'Content-Type': 'text/event-stream'}).write(':\n\n');
  if (pathname.startsWith('/media/')) {
    const range = request.headers.range?.match(/bytes=(\d+)-(\d*)/);
    const [from, to] = [Number(range?.[1] ?? 0), Number(range?.[2] || video.length - 1)];
    return send('video/mp4', video.subarray(from, to + 1), range ? 206 : 200, {'Accept-Ranges': 'bytes', ...(range ? {'Content-Range': `bytes ${from}-${to}/${video.length}`} : {})});
  }
  if (pathname === '/api/project/p/edit') {
    edit = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString());
    return json({hash: 'h' + ++saves});
  }
  if (pathname === '/api/project/p') return json({edit, media, warnings: [], hash: 'h' + saves, sourceRules: []});
  if (pathname === '/api/project/p/hash') return json({hash: 'h' + saves});
  return json({});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

let failed = false;
const page = await launch({width: 1240, height: 769});
const {evaluate: run, waitFor, key, click} = page;
const box = '.comment-box';
const has = (selector) => run(`!!document.querySelector(${JSON.stringify(selector)})`);
const comments = () => run('__studio.edit.comments ?? []');
const rect = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
const seek = async (frame) => {
  await run(`__studio.player.seekTo(${frame})`);
  await waitFor(`__studio.frame === ${frame}`);
  await sleep(80);
};
const point = async (x, y) => {
  const canvas = await rect('.canvas');
  return [canvas.left + canvas.width * x, canvas.top + canvas.height * y];
};
const press = async (x, y, options) => click(...await point(x, y), options);
const typing = () => run(`document.activeElement === document.querySelector('${box} textarea')`);
const opened = async () => {
  await waitFor(`!!document.querySelector('${box}')`, {timeout: 3000, what: 'the box'});
  assert.ok(await typing(), 'it can be typed in at once');
};
const gone = () => waitFor(`!document.querySelector('${box}')`, {timeout: 3000, what: 'the box to close'});
const inside = async (name) => {
  const [canvas, at] = [await rect('.canvas'), await rect(box)];
  assert.ok(at.left >= canvas.left && at.top >= canvas.top && at.right <= canvas.right && at.bottom <= canvas.bottom, `${name}: ${JSON.stringify({canvas, at})}`);
  const out = await run(`(() => {
    const r = document.querySelector('${box}').getBoundingClientRect();
    return [...document.querySelectorAll('${box} button')].filter((one) => one.offsetWidth).map((one) => [one.innerText || one.ariaLabel, one.getBoundingClientRect()])
      .filter(([, b]) => b.left < r.left || b.right > r.right || b.bottom > r.bottom).map(([label]) => label);
  })()`);
  assert.deepEqual(out, [], name + ': buttons outside the box');
};
const shot = async (name) => {
  if (process.argv.includes('--screenshots')) writeFileSync(path.join(folder, name + '.png'), await page.screenshot());
};
const button = async (label) => {
  const at = await run(`[...document.querySelectorAll('${box} button')].find((one) => (one.ariaLabel || one.innerText) === ${JSON.stringify(label)}).getBoundingClientRect().toJSON()`);
  await click(at.left + at.width / 2, at.top + at.height / 2);
};

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await waitFor('!!window.__studio?.player && document.querySelector(".canvas video")?.readyState >= 2', {timeout: 30000, what: 'the editor'});

  // Keyboard placement works without leaving chat. Escape can cancel either step.
  await key('c');
  await waitFor('document.activeElement.matches("[data-placing]")');
  assert.equal(await run('ws.side === "comments"'), false);
  await key('Escape');
  await waitFor('!document.querySelector("[data-placing]")');
  await key('c');
  await waitFor('document.activeElement.matches("[data-placing]")');
  await key('Enter');
  await opened();
  assert.deepEqual(await run('["--x","--y"].map(name=>Number(document.querySelector(".comment-box").style.getPropertyValue(name)))'),[.5,.5]);
  await key('Escape');
  await gone();
  assert.equal((await comments()).length,0);

  // Agent: a click while it plays holds that frame, and the words go to it. The side panel stays as it was.
  await seek(62);
  await run('__studio.player.play()');
  await waitFor('__studio.frame > 66');
  await press(0.25, 0.75);
  await opened();
  assert.equal(await run('__studio.player.isPlaying()'), false);
  const held = await run('__studio.player.getCurrentFrame()');
  assert.equal(await run('ws.side === "comments"'), false, 'no detour to the side panel');
  await shot('agent');
  await page.type('Let this');
  await key('Enter', 8);
  await page.type('breathe');
  assert.equal(await run(`document.querySelector('${box} textarea').value`), 'Let this\nbreathe');
  await seek(10); // another moment shows while it is typed
  await key('Enter');
  await gone();
  const [first] = await comments();
  assert.deepEqual([first.clip, Math.round(first.start * 30), first.text], ['two', held - 60, 'Let this\nbreathe']);
  assert.ok(Math.abs(first.x - 0.25) < 0.01 && Math.abs(first.y - 0.75) < 0.01, `at ${first.x}, ${first.y}`);
  await waitFor('!__studio.dirty && !__studio.saving');
  assert.equal(edit.comments[0].id, first.id, 'it is saved');
  await seek(held);
  assert.ok(await has(`[data-pin="${first.id}"]`), 'its pin shows in Agent');

  // Escape, and leaving it empty, save nothing. A second click takes the words along.
  await press(0.5, 0.2);
  await opened();
  await page.type('never mind');
  await key('Escape');
  await gone();
  await press(0.5, 0.2);
  await opened();
  await key('Enter');
  assert.ok(await has(box), 'nothing to save yet');
  await page.type('かな');
  await run('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", isComposing: true, bubbles: true}))');
  assert.ok(await has(box), 'Enter that ends a composition saves nothing');
  await key('a', 4, ['selectAll']);
  await key('Backspace', 0, ['deleteBackward']);
  await run('document.activeElement.blur()');
  await gone();
  await press(0.5, 0.2);
  await opened();
  await page.type('moved');
  await press(0.8, 0.9);
  await opened();
  assert.equal(await run(`document.querySelector('${box} textarea').value`), 'moved');
  assert.equal((await comments()).length, 1);

  // Asked for: the words, the time and the place go, without a frame, and nothing is saved.
  await run('show("agent", true)');
  await key('Enter', 4);
  assert.deepEqual(await run('asked'), [], 'not while the assistant is at work');
  await run('show("agent")');
  await key('Enter', 4);
  await gone();
  const [[message, options]] = await run('asked');
  assert.deepEqual(options, {frames: false, fromPin: true, pinClip:'two'});
  assert.match(message, /^moved\n\nAt [\d.]+ s into the cut, [\d.]+ s into the selected shot, at x 0\.[78]\d*, y 0\.\d+ of the picture/);
  await press(0.8, 0.9);
  await opened();
  await page.type('again');
  await key('Enter', 2);
  await gone();
  assert.equal(await run('asked.length'), 2, 'Ctrl too');
  await press(0.8, 0.9);
  await opened();
  await page.type('by its button');
  await button('Ask Cue');
  await gone();
  assert.match((await run('asked')).at(-1)[0], /^by its button/);
  await press(0.8, 0.9);
  await opened();
  const {left, top} = await rect(box);
  await click(left + 4, top + 4);
  await button('Save');
  assert.ok(await typing(), 'a press on the box, or on Save with nothing to save, leaves it open');
  await button('Cancel comment');
  await gone();
  assert.equal((await comments()).length, 1);

  // Whole inside the picture at every corner, on a small portrait too.
  for (const [width, height] of [[1240, 769], [760, 610], [390, 720]]) {
    await page.viewport(width, height);
    await sleep(120);
    for (const [x, y] of [[0.03, 0.03], [0.97, 0.03], [0.03, 0.97], [0.97, 0.97], [0.5, 0.5]]) {
      await press(x, y);
      await opened();
      await inside(`${width} × ${height} at ${x}, ${y}`);
      if (x === 0.97 && y === 0.97) await shot('corner-' + width);
      await key('Escape');
      await gone();
    }
  }
  await page.viewport(1240, 769);
  await sleep(120);

  // A layer is still dragged and typed into in Agent, and neither leaves a box behind.
  const [wx, wy] = await point(0.5, 0.47);
  const place = () => run('(({x, y}) => [x, y])(__studio.edit.texts[0])');
  const before = await place();
  await page.drag(wx, wy, wx + 30, wy + 40);
  assert.notDeepEqual(await place(), before);
  assert.equal(await has(box), false, 'a drag is not a click');
  await page.dblclick(wx + 30, wy + 40);
  await waitFor('!!__studio.typing', {what: 'typing into the layer'});
  await gone();
  await press(0.1, 0.9);
  await sleep(100);
  assert.equal(await has(box), false, 'the click that ends typing opens nothing');
  await press(0.1, 0.9, {button: 'right'});
  assert.equal(await has(box), false);

  // Its pin opens it in the panel.
  await seek(held);
  const pin = await rect(`[data-pin="${first.id}"]`);
  await click(pin.left + pin.width / 2, pin.top + pin.height / 2);
  await waitFor(`!!document.querySelector('[data-comment="${first.id}"].on')`);
  assert.equal(await has(box), false, 'a pin is opened, not commented on');
  await run('ws.showChat()');

  // Elsewhere a click picks what it did before, and C comes first. What was typed in the panel goes along.
  for (const view of ['timeline', 'browser']) {
    await run(`show('${view}')`);
    await waitFor('!!__studio.player && document.querySelector(".canvas video")?.readyState >= 2');
    await seek(75);
    await press(0.5, 0.2);
    await sleep(80);
    assert.equal(await has(box), false, view + ': a click is not a comment');
    assert.deepEqual(await run('__studio.selection'), {kind: 'clip', id: 'two'});
    const count = (await comments()).length;
    await key('c');
    await waitFor('!!document.querySelector("[data-placing]")');
    await page.type('this ');
    await press(0.75, 0.25);
    await opened();
    await page.type('egg');
    await shot(view);
    await inside(view);
    await button('Save');
    await gone();
    const added = (await comments()).at(-1);
    assert.equal((await comments()).length, count + 1);
    assert.deepEqual([added.clip, added.start, added.text], ['two', 0.5, 'this egg']);
    assert.ok(Math.abs(added.x - 0.75) < 0.01 && Math.abs(added.y - 0.25) < 0.01, `at ${added.x}, ${added.y}`);
    assert.equal(await run('document.querySelector(".comment-new textarea").value'), '', 'the panel starts afresh');
    // And on the moment only, from the panel, as before.
    await run('document.querySelector(".comment-new textarea").focus()');
    await page.type('faster');
    await key('Enter', 4);
    assert.deepEqual((({text, x}) => [text, x])((await comments()).at(-1)), ['faster', undefined]);
    await run('ws.showChat()');
  }
  await run('document.documentElement.dataset.theme = "dark"; show("agent")');
  await seek(75);
  await press(0.6, 0.3);
  await opened();
  await page.type('Hold on her smile');
  await shot('dark');
  assert.deepEqual(page.errors, []);
  console.log('Passed · clicked, typed, saved, moved, asked for and left alone, with layers and the panel as before');
} catch (error) {
  failed = true;
  writeFileSync(path.join(folder, 'failed.png'), await page.screenshot());
  console.error('The page as it failed:', path.join(folder, 'failed.png'), page.errors);
  throw error;
} finally {
  if (process.argv.includes('--screenshots')) console.log('Screenshots', folder);
  else if (!failed) rmSync(folder, {recursive: true, force: true});
  await page.close();
  server.close();
  server.closeAllConnections();
}
