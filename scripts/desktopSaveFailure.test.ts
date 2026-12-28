// What a creator sees when a save fails. The real workspace, editor and styles run in a disposable Chrome
// profile against an in-memory project: no server, library, media or outside requests.
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {after, before, beforeEach, test} from 'node:test';
import {build} from 'esbuild';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const skip = !existsSync(CHROME) && 'Set STUDIO_CHROME to run the editor fixture';
const ORIGIN = 'https://synthetic.invalid/';

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import './src/desktop/desktop.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {VideoWorkspace} from './src/desktop/VideoWorkspace.tsx';
  import {DEFAULT_PREFERENCES} from './src/desktop/preferences.ts';
  import {EditView} from './src/components/EditView.tsx';
  import {TopbarSlots} from './src/components/slots.ts';
  import {useWorkspaceState, WorkspaceContext, workspaceClasses} from './src/workspace.ts';
  import {emptyEdit} from './shared/types.ts';

  const server = window.server = {hash: 'h1', edit: null, puts: [], answer: 'ok', held: []};
  let writes = 1;
  // The save rules of server/index.ts: a stale base is refused, and no base overwrites.
  function write(put) {
    if (put.base !== null && put.base !== server.hash) return Response.json({error: 'edit.json changed on disk'}, {status: 409});
    server.edit = put.edit;
    server.hash = 'h' + ++writes;
    return Response.json({hash: server.hash});
  }
  const answers = {
    ok: write,
    full: () => Response.json({error: "ENOSPC: no space left on device, open '/private/library/edit.json'"}, {status: 400}),
    offline: () => { throw new TypeError('Failed to fetch'); },
    gone: () => new Response(null, {status: 502}), // desktop/proxy.ts, once the server has stopped
    unconfirmed: put => { write(put); return new Response('{"ha', {status: 200}); }, // written, but the answer was cut off
    hold: put => new Promise(resolve => server.held.push(answer => resolve(answers[answer](put)))),
  };
  window.fetch = async (input, init = {}) => {
    const url = new URL(input, location.href).pathname;
    // An earlier test's editor saves once more as it closes. That isn't this project's.
    if (!url.startsWith('/api/project/' + server.project + '/')) {
      if (init.method === 'PUT') return answers.full();
    } else if (init.method === 'PUT') {
      const put = {base: new Headers(init.headers).get('X-Base-Hash'), edit: JSON.parse(init.body)};
      server.puts.push(put);
      return answers[server.answer](put);
    }
    if (url.endsWith('/hash')) return Response.json({hash: server.hash});
    if (/^\\/api\\/project\\/[^/]+$/.test(url)) return Response.json({edit: server.edit, hash: server.hash, warnings: [], media: [], sourceRules: []});
    return Response.json({});
  };
  let events;
  window.EventSource = class { constructor() { events = this; } close() {} };
  window.changeOnDisk = project => {
    server.edit = {...server.edit, notes: 'changed outside'};
    server.hash = 'h' + ++writes;
    events.onmessage({data: JSON.stringify({type: 'file', path: project + '/edit.json', hash: server.hash})});
  };

  const editor = window.editor = {current: null};
  const none = () => {};
  function Browser({project}) {
    const ws = useWorkspaceState();
    const [status, setStatus] = React.useState(null);
    const places = React.useMemo(() => ({status, tools: null, actions: null}), [status]);
    const register = React.useCallback(handle => { editor.current = handle; }, []);
    return <WorkspaceContext.Provider value={ws}><div className={'app on-edit ' + workspaceClasses(ws)}>
      <div className="topbar-status" ref={setStatus}/>
      <TopbarSlots.Provider value={places}><main className="main">
        <EditView project={project} setContext={none} ask={none} assistantBusy={false} register={register}
          onUnsaved={none} onRestored={none} onKeys={none}/>
      </main></TopbarSlots.Provider>
    </div></WorkspaceContext.Provider>;
  }
  function Desktop({project, view}) {
    const video = {id: project, projectId: 'interviews', title: 'First cut', mediaIds: [], createdAt: 0};
    const active = view === 'agent' || view === 'timeline';
    return <div className="cue-desktop" data-view={view}>
      <div className="cue-surface" hidden={!active}>
        <EditingProvider initialSkills={[]}>
        <VideoWorkspace video={video} project={{id: 'interviews', title: 'Interviews', createdAt: 0}} editor={editor}
          prefs={DEFAULT_PREFERENCES} active={active} agent={view === 'agent'} configure={none}
          onMode={next => show({project, view: next})} onRefresh={async () => {}} onIssue={none}
          onLibrary={none} onRename={none} onStyles={none}/>
        </EditingProvider>
      </div>
    </div>;
  }
  let root;
  window.show = ({project, view}) => root.render(view === 'browser' ? <Browser project={project}/> : <Desktop {...{project, view}}/>);
  window.start = props => {
    root?.unmount();
    document.body.replaceChildren();
    const app = document.body.appendChild(document.createElement('div'));
    app.id = 'root';
    Object.assign(server, {hash: 'h1', edit: {...emptyEdit(), notes: 'first'}, puts: [], answer: 'ok', held: [], project: props.project});
    root = createRoot(app);
    show(props);
  };
  // One undoable change through the editor's own handle. It rejects when its save fails, which the UI reports.
  window.change = notes => void editor.current.restore({...editor.current.current().edit, notes}).catch(none);
  window.shown = selector => [...document.querySelectorAll(selector)].filter(element => element.checkVisibility());
  window.words = selector => shown(selector).map(element => element.innerText.trim()).join(' | ');
  window.buttons = name => shown('button').filter(button => button.innerText.trim() === name);
`;

type Page = {
  evaluate: (expression: string) => Promise<any>;
  waitFor: (expression: string, options?: {timeout?: number; what?: string}) => Promise<any>;
  click: (x: number, y: number, options?: {clickCount?: number}) => Promise<void>;
  send: (method: string, params?: object) => Promise<any>;
  on: (event: string, listener: (params: any) => void) => void;
  goto: (url: string) => Promise<void>;
  close: () => Promise<void>;
  errors: string[];
};
type View = 'agent' | 'timeline' | 'library' | 'browser';
let page: Page;
let project = '';
let opened = 0;

before(async () => {
  if (skip) return;
  const {outputFiles} = await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, outdir: 'fixture', format: 'iife', jsx: 'automatic', loader: {'.woff2': 'dataurl'},
    define: {'process.env.NODE_ENV': '"production"', 'import.meta.url': JSON.stringify(ORIGIN)}, logLevel: 'error',
    plugins: [{name: 'no-chat', setup(builder) {
      builder.onLoad({filter: /\/desktop\/AgentChat\.tsx$/}, () => ({
        loader: 'tsx', contents: 'export function AgentChat() { return <aside className="chat cue-chat"/>; }',
      }));
    }}, {name: 'local-fonts', setup(builder) {
      // The bundle has no address of its own to load the fonts beside it from.
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, async ({path}) => ({
        loader: 'ts',
        contents: (await readFile(path, 'utf8')).replace(/new URL\('([^']+)', import\.meta\.url\)/g, (_, name: string) =>
          `new URL('data:font/woff2;base64,${readFileSync('node_modules/' + name, 'base64')}')`),
      }));
    }}],
  });
  page = await launch({width: 1440, height: 900});
  await page.send('Fetch.enable', {patterns: [{urlPattern: 'http*'}]});
  page.on('Fetch.requestPaused', ({requestId}) => void page.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{name: 'Content-Type', value: 'text/html'}],
    body: Buffer.from('<!doctype html>').toString('base64'),
  }));
  await page.goto(ORIGIN);
  for (const {path, text} of outputFiles) {
    await page.evaluate(path.endsWith('.css')
      ? `document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(text)}; void 0` : text);
  }
});
after(() => page?.close());
beforeEach(() => { project = `video-${++opened}`; });

const see = (expression: string, what = expression): Promise<unknown> => page.waitFor(expression, {what});
const status = (): Promise<string> => page.evaluate('words(".save-state")');
const change = (notes: string): Promise<void> => page.evaluate(`change(${JSON.stringify(notes)})`);
const answer = (kind: string): Promise<void> => page.evaluate(`server.answer = ${JSON.stringify(kind)}; void 0`);
const release = (kind: string): Promise<void> => page.evaluate(`server.held.shift()(${JSON.stringify(kind)})`);
const show = (view: View): Promise<void> => page.evaluate(`show(${JSON.stringify({project, view})})`);
const puts = (): Promise<{base: string | null; notes: string}[]> => page.evaluate('server.puts.map(({base, edit}) => ({base, notes: edit.notes}))');
const onScreen = (): Promise<string> => page.evaluate('editor.current.current().edit.notes');

async function start(view: View): Promise<void> {
  await page.evaluate(`start(${JSON.stringify({project, view})})`);
  await see(`editor.current?.project === ${JSON.stringify(project)} && !!editor.current.current()`, 'the cut');
}

async function failSave(view: View, kind = 'full'): Promise<void> {
  await start(view);
  await answer(kind);
  await change('mine');
  await see('server.puts.length === 1');
}

// A real press, so a control that is covered or off screen fails.
async function press(name: string, times = 1): Promise<void> {
  await see(`buttons(${JSON.stringify(name)}).length === 1`, `one visible ${name} button`);
  const at = await page.evaluate(`(() => {
    const button = buttons(${JSON.stringify(name)})[0];
    const box = button.getBoundingClientRect();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    return {x, y, clear: button.contains(document.elementFromPoint(x, y))};
  })()`);
  assert.ok(at.clear, name + ' is covered');
  for (let count = 1; count <= times; count++) await page.click(at.x, at.y, {clickCount: count});
}

for (const view of ['agent', 'timeline'] as const) {
  test(`${view} view says a save failed, keeps the work and saves it on Retry`, {skip}, async () => {
    await failSave(view);
    await see('words(".save-state") === "Save failed"');
    await see('words("[role=alert]").includes("disk is full")');
    assert.doesNotMatch(await page.evaluate('words("[role=alert]")'), /ENOSPC|private/);
    assert.equal(await onScreen(), 'mine');
    await answer('ok');
    await press('Retry');
    await see('words(".save-state") === "Saved"');
    assert.equal(await page.evaluate('buttons("Retry").length + shown("[role=alert]").length'), 0);
    assert.deepEqual(await puts(), [{base: 'h1', notes: 'mine'}, {base: 'h1', notes: 'mine'}]);
  });
}

test('a failure stays while the creator switches between Agent and timeline', {skip}, async () => {
  await failSave('agent');
  for (const view of ['timeline', 'agent'] as const) {
    await show(view);
    await see('words(".save-state") === "Save failed" && buttons("Retry").length === 1', 'the failure in ' + view);
  }
});

for (const kind of ['offline', 'gone']) {
  test(`says that nothing answered in plain words (${kind})`, {skip}, async () => {
    await failSave('agent', kind);
    await see('buttons("Retry").length === 1');
    const alert = await page.evaluate('words("[role=alert]")');
    assert.match(alert, /didn’t answer/);
    assert.doesNotMatch(alert, /fetch|api|502/i);
  });
}

test('an unconfirmed save is a failure, and saving again asks instead of overwriting', {skip}, async () => {
  await failSave('agent', 'unconfirmed');
  await see('words(".save-state") === "Save failed"');
  await answer('ok');
  await press('Retry');
  await see('buttons("Keep mine").length === 1');
  assert.deepEqual((await puts()).map(({base}) => base), ['h1', 'h1']);
});

test('pressing Retry twice sends one save', {skip}, async () => {
  await failSave('agent');
  await answer('hold');
  await press('Retry', 2);
  await see('words(".save-state") === "Saving…"');
  assert.equal(await page.evaluate('buttons("Retry")[0]?.disabled'), true);
  await release('ok');
  await see('words(".save-state") === "Saved"');
  assert.equal((await puts()).length, 2);
});

test('a retry that fails again can be retried', {skip}, async () => {
  await failSave('timeline');
  await press('Retry');
  await see('server.puts.length === 2 && words(".save-state") === "Save failed" && !buttons("Retry")[0].disabled');
  assert.equal(await onScreen(), 'mine');
});

test('a retry that saves an older cut never calls a newer one saved', {skip}, async () => {
  await failSave('agent');
  await answer('hold');
  await press('Retry');
  await see('server.held.length === 1');
  // Undo is the newer edit. Its own save waits 300 ms, so the retry's answer comes back first.
  await page.evaluate(`{
    window.seen = [];
    new MutationObserver(() => seen.push({status: words('.save-state'), disk: server.edit.notes}))
      .observe(document.querySelector('.topbar-status'), {subtree: true, characterData: true, childList: true});
    document.querySelector('[aria-label=Undo]').click();
    server.held.shift()('ok');
  }`);
  await see('server.held.length === 1', 'the save of the newer cut');
  await release('ok');
  await see('words(".save-state") === "Saved"');
  const seen: {status: string; disk: string}[] = await page.evaluate('seen');
  assert.ok(seen.some(({disk}) => disk === 'mine'), 'the status changed while only the older cut was saved');
  assert.deepEqual(seen.filter(({status, disk}) => status === 'Saved' && disk !== 'first'), []);
  const sent = await puts();
  assert.deepEqual(sent.map(({notes}) => notes), ['mine', 'mine', 'first']);
  assert.notEqual(sent[2].base, 'h1', 'the newer cut goes out on the version just saved');
});

test('a new edit after a failure still reads as failed until a save works', {skip}, async () => {
  await failSave('timeline');
  await see('words(".save-state") === "Save failed"');
  await page.evaluate('document.querySelector("[aria-label=Undo]").click()'); // saved 300 ms later
  await see('editor.current.current().edit.notes === "first"');
  assert.equal(await status(), 'Save failed');
  assert.equal(await page.evaluate('buttons("Retry").length'), 1);
});

test('a retry over an outside change asks, and never overwrites it', {skip}, async () => {
  await failSave('agent');
  await see('buttons("Retry").length === 1');
  await page.evaluate('server.edit = {...server.edit, notes: "outside"}; server.hash = "outside"; void 0');
  await answer('ok');
  await press('Retry');
  await see('buttons("Keep mine").length === 1');
  assert.equal(await page.evaluate('buttons("Retry").length'), 0);
  assert.equal(await page.evaluate('server.edit.notes'), 'outside');
  assert.equal(await onScreen(), 'mine');
  assert.ok((await puts()).every(({base}) => base === 'h1'));
});

test('an outside change after a failure replaces Retry with the choice', {skip}, async () => {
  await failSave('timeline');
  await see('buttons("Retry").length === 1');
  await page.evaluate(`changeOnDisk(${JSON.stringify(project)})`);
  await see('buttons("Keep mine").length === 1');
  assert.equal(await page.evaluate('buttons("Retry").length'), 0);
  assert.equal(await page.evaluate('editor.current.canLeave()'), false);
  await answer('ok');
  await press('Load disk version');
  await see('words(".save-state") === "Saved"');
  assert.equal(await onScreen(), 'changed outside');
  assert.equal((await puts()).length, 1);
});

test('Retry after a failed Keep mine is not forced', {skip}, async () => {
  await failSave('agent');
  await see('buttons("Retry").length === 1');
  await page.evaluate(`changeOnDisk(${JSON.stringify(project)})`);
  await press('Keep mine');
  await see('server.puts.length === 2 && buttons("Retry").length === 1');
  await answer('ok');
  await press('Retry');
  await see('buttons("Keep mine").length === 1');
  assert.deepEqual((await puts()).map(({base}) => base), ['h1', null, 'h1']);
  assert.equal(await page.evaluate('server.edit.notes'), 'changed outside');
});

for (const view of ['agent', 'timeline'] as const) {
  test(`a narrow window still shows the failure in ${view} view`, {skip}, async () => {
    await page.send('Emulation.setDeviceMetricsOverride', {width: 900, height: 700, deviceScaleFactor: 1, mobile: false});
    try {
      await failSave(view);
      await see('words(".save-state > span") === "Save failed"');
      await answer('ok');
      await press('Retry');
      await see('server.puts.length === 2');
    } finally {
      await page.send('Emulation.setDeviceMetricsOverride', {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
    }
  });
}

test('a save that fails after leaving for Library says which video, and opens it', {skip}, async () => {
  await start('agent');
  await answer('hold');
  await change('mine');
  await see('server.held.length === 1');
  await show('library');
  await release('full');
  await see('words("[role=alert]").includes("First cut")');
  assert.equal(await page.evaluate('buttons("Retry").length'), 0);
  await press('Open video');
  await see('words(".save-state") === "Save failed" && buttons("Retry").length === 1 && buttons("Open video").length === 0');
});

test('a conflict found after leaving for Library is visible there, and holds the video', {skip}, async () => {
  await start('agent');
  await answer('hold');
  await change('mine');
  await see('server.held.length === 1');
  await show('library');
  await page.evaluate('server.hash = "outside"; void 0');
  await release('ok');
  await see('words("[role=alert]").includes("First cut")');
  assert.equal(await page.evaluate('editor.current.canLeave()'), false);
  await press('Open video');
  await see('buttons("Keep mine").length === 1');
});

test('browser Studio still says Unsaved and why, without Retry', {skip}, async () => {
  await failSave('browser');
  await see('words(".banner.error").startsWith("Not saved: ENOSPC: no space left on device")');
  assert.equal(await status(), 'Unsaved');
  assert.equal(await page.evaluate('buttons("Retry").length'), 0);
});

test('the editor reported no errors of its own', {skip}, () => assert.deepEqual(page.errors, []));
