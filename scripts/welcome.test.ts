import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {after, before, beforeEach, test} from 'node:test';
import {MODELS} from '../shared/assistant.ts';
import {desktopEditorBundle} from './desktopEditorBundle.ts';

const require = createRequire(import.meta.url);
const {launch, CHROME} = require('./cdp.mjs');
const {desktopControls} = require('./desktop-test.mjs');
const skip = !existsSync(CHROME) && 'Set STUDIO_CHROME to check the welcome tour';
const origin = 'https://welcome.invalid/';
const fixture = `
  import React from 'react';
  import {flushSync} from 'react-dom';
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import {SharingExample} from './src/desktop/WelcomeGuide.tsx';
  import {WelcomeConnection} from './src/desktop/WelcomeConnection.tsx';
  import {PickEnding, PracticePlayback} from './src/desktop/WelcomePractice.tsx';
  import {Welcome} from './src/desktop/Welcome.tsx';
  import {DesktopApp} from './src/desktop/DesktopApp.tsx';

  const root = createRoot(document.body.appendChild(document.createElement('div')));
  window.requests = [];
  window.EventSource = class { close() {} };
  window.fetch = async (url, options) => {
    requests.push(String(url));
    if (url === '/api/agents') return Response.json(await window.agents());
    if (url === '/api/desktop/library') return Response.json(window.library);
    if (url === '/api/desktop/skills') return Response.json([]);
    if (url === '/api/projects') return Response.json([]);
    if (url === '/api/desktop/sharing') {
      window.sharing.push(JSON.parse(options.body));
      return Response.json({ok:true});
    }
    throw Error('Unexpected request');
  };
  function Connect() {
    const [provider, pick] = React.useState();
    return <WelcomeConnection provider={provider} onPick={pick} onPrivacy={() => start()}
      onContinue={id => {window.connected = id;}}/>;
  }
  function Practice() {
    const [ending, setEnding] = React.useState();
    return ending ? <PracticePlayback ending={ending}/> : <PickEnding onChoose={setEnding}/>;
  }
  let run = 0;
  window.desktop = (projects = []) => {
    window.sharing = [];
    window.agents = () => ({Codex:'ready', Claude:'missing'});
    window.library = {projects, videos:[]};
    flushSync(() => root.render(<DesktopApp key={++run}/>));
  };
  window.button = name => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name);
  window.start = (connect = false) => flushSync(() => root.render(<div className="cue-desktop" key={++run} data-reduce-motion="false">
    <div className="cue-welcome" style={{position:'fixed',inset:0,display:'grid',placeItems:'center'}}>
      {connect === 'practice' ? <Practice/> : connect ? <Connect/> : <SharingExample />}
    </div>
  </div>));
  window.tour = opening => {
    window.result = null;
    window.agents = () => ({Codex:'ready', Claude:'missing'});
    flushSync(() => root.render(<div className="cue-desktop" key={++run} data-reduce-motion="false">
      <Welcome opening={opening} reduced={false} onFinish={value => {window.result = value;}}/>
    </div>));
  };
`;

type Page = {
  drag: (x: number, y: number, toX: number, toY: number) => Promise<void>;
  key: (name: string) => Promise<void>;
  send: (method: string, params?: object) => Promise<unknown>;
  on: (event: string, handler: (data: {requestId: string}) => void) => void;
  goto: (url: string) => Promise<void>;
  evaluate: <T>(script: string) => Promise<T>;
  waitFor: (script: string) => Promise<unknown>;
  close: () => Promise<void>;
  errors: string[];
};
let page: Page;
before(async () => {
  if (skip) return;
  const files = await desktopEditorBundle(fixture, origin);
  page = await launch({width: 1100, height: 740});
  await page.send('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion', value:'no-preference'}]});
  await page.send('Fetch.enable', {patterns: [{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused', ({requestId}) => void page.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{name:'Content-Type', value:'text/html'}],
    body: Buffer.from('<!doctype html><html lang="en"><body></body></html>').toString('base64'),
  }));
  await page.goto(origin);
  for (const file of files) {
    await page.evaluate(file.path.endsWith('.css')
      ? `document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(file.text)}; void 0`
      : file.text);
  }
});

after(() => page?.close());
beforeEach(async () => {
  if (skip) return;
  await page.evaluate('localStorage.clear(); requests.length = 0; start()');
  await page.waitFor('!!document.querySelector(".welcome-receipt")');
});

const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const visible = (selector: string): Promise<string> =>
  page.evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`);

test('the example starts private, reacts to both switches and never changes the real sharing settings', {skip}, async () => {
  const receipt = () => visible('.welcome-receipt');
  assert.match(await receipt(), /No stills/);
  assert.match(await receipt(), /No transcript/);
  await click('[aria-label="Add stills"]');
  assert.match(await receipt(), /1 still/);
  await click('[aria-label="Add transcript"]');
  assert.match(await receipt(), /That’s the one/);
  await click('[aria-label="Add stills"]');
  assert.match(await receipt(), /No stills/);
  assert.match(await receipt(), /That’s the one/);
  await page.evaluate('start()');
  await page.waitFor('!document.querySelector("[aria-checked=true]")');
  assert.match(await receipt(), /No transcript/);
  assert.deepEqual(await page.evaluate('[requests, localStorage.length]'), [[], 0]);
  assert.deepEqual(page.errors, []);
});

test('the camera offers a second hint even with motion turned off', {skip}, async () => {
  await page.evaluate('document.querySelector(".cue-desktop").dataset.reduceMotion = "true"');
  const first = await visible('.welcome-hint');
  await click('.welcome-camera');
  assert.notEqual(await visible('.welcome-hint'), first);
  assert.equal(await page.evaluate('document.querySelector(".welcome-camera").getAnimations({subtree:true}).length'), 0);
  await click('.welcome-camera');
  assert.equal(await visible('.welcome-hint'), first);
});

test('install, sign-in and a focus check lead to an explicit provider choice without a message', {skip}, async () => {
  await page.evaluate(`window.connected = ''; window.state = 'missing';
    window.agents = () => ({Codex:state, Claude:'unknown'}); start(true)`);
  await page.waitFor('!!document.querySelector("[data-status=missing]")');
  await click('[data-provider=Codex]');
  assert.match(await visible('.welcome-steps'), /Install Codex/);
  await page.evaluate("state = 'signed-out'; window.dispatchEvent(new Event('focus'))");
  await page.waitFor('document.querySelector(".welcome-steps b")?.innerText === "Sign in from Terminal"');
  assert.match(await visible('.welcome-steps'), /codex login/);
  await page.evaluate("state = 'ready'");
  await click('.welcome-primary');
  await page.waitFor('document.querySelector(".welcome-primary")?.innerText.includes("Continue with Codex")');
  assert.equal(await page.evaluate('connected'), '');
  await click('.welcome-primary');
  assert.equal(await page.evaluate('connected'), 'Codex');
  assert.deepEqual(await page.evaluate('requests'), Array(3).fill('/api/agents'));
  assert.equal(await page.evaluate('localStorage.length'), 0);
});

test('a failed check never implies sign-in and an old result cannot replace the latest one', {skip}, async () => {
  await page.evaluate(`window.agents = () => {throw Error('offline')}; start(true)`);
  await page.waitFor('!!document.querySelector("[data-status=unknown]")');
  await click('[data-provider=Claude]');
  assert.match(await visible('.welcome-steps'), /claude auth login/);
  await page.evaluate('window.agents = () => new Promise(resolve => {window.finish = resolve})');
  await click('.welcome-primary');
  await page.waitFor('typeof window.finish === "function"');
  await page.evaluate(`window.agents = () => ({Codex:'ready', Claude:'signed-out'});
    window.dispatchEvent(new Event('focus'))`);
  await page.waitFor('!!document.querySelector(".welcome-steps")');
  await page.evaluate('finish({Claude:"ready",Codex:"ready"}); new Promise(done => requestAnimationFrame(() => done(true)))');
  assert.equal(await visible('.welcome-primary'), 'Check connection');
  assert.deepEqual(page.errors, []);
});

test('a missed drop stays put, a real drop plays all three shots, and the keyboard can pick a different ending', {skip}, async () => {
  const center = (selector: string): Promise<[number, number]> => page.evaluate(`(() => {
    const box = document.querySelector('${selector}').getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  })()`);
  await page.evaluate("start('practice')");
  await page.drag(...await center('[data-shot=Swell]'), 1, 1);
  assert.equal(await page.evaluate("document.querySelectorAll('.welcome-pick').length"), 2);
  assert.match(await visible('.welcome-hint'), /click either photo/i);
  await page.drag(...await center('[data-shot=Swell]'), ...await center('.welcome-target'));
  for (const shot of ['Arrival', 'Paddle', 'Swell']) {
    await page.waitFor(`!!document.querySelector('.welcome-playback [data-current=${shot}]')`);
  }
  await page.waitFor(`!!document.querySelector('[aria-label="Replay practice edit"]')`);
  await click('.welcome-playback');
  await page.waitFor('!!document.querySelector("[data-current=Arrival]")');
  await page.evaluate("start('practice'); document.querySelector('[data-shot=Sunset]').focus()");
  await page.key('Enter');
  await page.waitFor('!!document.querySelector(".welcome-playback")');
  assert.match(await visible('.welcome-hint'), /quiet ending/);
  assert.deepEqual(await page.evaluate('[requests, localStorage.length]'), [[], 0]);
  assert.deepEqual(page.errors, []);
});

test('the sample Skill styles the chosen cut and can be removed without installing or sending anything', {skip}, async () => {
  await page.evaluate("tour('practice')");
  await click('[data-shot=Sunset]');
  assert.match(await visible('.welcome-tools'), /Skills/);
  const title = () => page.evaluate('document.querySelector(".welcome-postcard")?.innerText ?? null');
  assert.equal(await title(), null);
  await click('[data-seek=Sunset]');
  await page.evaluate('document.querySelector(".welcome-skill").focus()');
  await page.key('Enter');
  assert.match(String(await title()), /Golden hour/);
  assert.equal(await page.evaluate('document.querySelector(".welcome-skill").ariaPressed'), 'true');
  await click('[data-seek=Paddle]');
  assert.match(String(await title()), /Paddle out/);
  await click('.welcome-skill');
  assert.equal(await title(), null);
  await click('.welcome-skill');
  await click('.welcome-back');
  await click('[data-shot=Swell]');
  assert.equal(await title(), null);
  await click('[data-seek=Swell]');
  await click('.welcome-skill');
  assert.match(String(await title()), /One more wave/);
  assert.deepEqual(await page.evaluate('[requests, localStorage.length, result]'), [[], 0, null]);
  assert.deepEqual(page.errors, []);
});

test('practice directions change just the ending and trimming changes the selected shot even with a Skill on', {skip}, async () => {
  await page.evaluate("tour('practice')");
  await click('[data-shot=Swell]');
  await click('.welcome-skill');
  await click('[data-tool=Direct]');
  assert.match(await visible('.welcome-direct'), /wave/);
  await click('.welcome-direct');
  const crop = () => page.evaluate('getComputedStyle(document.querySelector(".welcome-playback .welcome-photo")).scale');
  assert.notEqual(await crop(), 'none');
  assert.match(await visible('.welcome-postcard'), /One more wave/);
  await click('[data-seek=Paddle]');
  assert.equal(await crop(), 'none');
  await click('[data-tool=Trim]');
  await page.evaluate('document.querySelector(".welcome-tools input").focus()');
  await page.key('End');
  assert.match(await visible('[data-seek=Paddle]'), /2s/);
  assert.match(await visible('[data-seek=Swell]'), /1s/);
  await click('[data-seek=Swell]');
  assert.notEqual(await crop(), 'none');
  await click('[data-tool=Direct]');
  await click('.welcome-direct');
  assert.equal(await crop(), 'none');
  await click('.welcome-playback');
  await page.waitFor('!!document.querySelector(\'[aria-label="Replay practice edit"]\')');
  assert.match(await visible('[data-current]'), /4s/);
  await click('[data-tool=Skills]');
  assert.equal(await page.evaluate('document.querySelector(".welcome-skill").ariaPressed'), 'true');
  assert.deepEqual(await page.evaluate('[requests, localStorage.length]'), [[], 0]);
  assert.deepEqual(page.errors, []);
});

test('drawing, stamping and undo are local to the selected practice shot', {skip}, async () => {
  await page.evaluate("tour('practice')");
  await click('[data-shot=Sunset]');
  await click('[data-seek=Paddle]');
  await click('[data-tool=Draw]');
  const count = () => page.evaluate('document.querySelectorAll(".welcome-ink [data-ink-stroke]").length');
  const [x, y] = await page.evaluate<[number, number]>(`(() => {
    const box = document.querySelector('.welcome-ink').getBoundingClientRect();
    return [box.x + 30, box.y + 30];
  })()`);
  await page.drag(x, y, x + 95, y + 45);
  assert.equal(await count(), 1);
  assert.equal(await page.evaluate('document.querySelector(".welcome-playback").ariaLabel'), 'Play practice edit');
  await page.evaluate('document.querySelector(".welcome-stamp").focus()');
  await page.key('Enter');
  assert.equal(await count(), 2);
  await click('[data-seek=Sunset]');
  assert.equal(await count(), 0);
  await click('[data-seek=Paddle]');
  await click('.welcome-erase');
  assert.equal(await count(), 1);
  await click('[data-tool=Skills]');
  await click('.welcome-skill');
  assert.equal(await count(), 1);
  await click('.welcome-back');
  await click('[data-shot=Sunset]');
  await click('[data-seek=Paddle]');
  assert.equal(await count(), 0);
  assert.deepEqual(await page.evaluate('[requests, localStorage.length]'), [[], 0]);
  assert.deepEqual(page.errors, []);
});

test('Reduce Motion waits for Play, and leaving practice discards the playback timer', {skip}, async () => {
  await page.send('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion', value:'reduce'}]});
  try {
    await page.evaluate("start('practice')");
    await click('[data-shot=Swell]');
    assert.equal(await page.evaluate('document.querySelector(".welcome-playback").ariaLabel'), 'Play practice edit');
    await click('.welcome-playback');
    assert.equal(await page.evaluate('document.querySelector(".welcome-playback").ariaLabel'), 'Pause practice edit');
    await page.evaluate('start()');
    assert.match(await visible('.welcome-receipt'), /No stills/);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.send('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion', value:'no-preference'}]});
  }
});

for (const opening of ['practice', 'connect']) {
  test(opening + ' leads to privacy before saving an account choice', {skip}, async () => {
    await page.evaluate(`tour('${opening}')`);
    if (opening === 'practice') {
      await click('[data-shot=Sunset]');
      assert.deepEqual(await page.evaluate('requests'), []);
      await click('.welcome-primary');
    }
    await page.waitFor('!!document.querySelector("[data-status=ready]")');
    await click('[data-provider=Codex]');
    await click('.welcome-primary');
    await click('[aria-label="Add stills"]');
    const shot = opening === 'practice' ? 'Sunset' : 'Swell';
    assert.equal(await page.evaluate('document.querySelector(".welcome-receipt [data-shot]")?.dataset.shot'), shot);
    assert.match(await visible('.welcome-example strong'), shot === 'Sunset' ? /sunset/ : /wave/);
    assert.equal(await page.evaluate('result'), null);
    await click('.welcome-back');
    await page.waitFor('document.querySelector(".welcome-primary")?.textContent.includes("Continue with")');
    await click('.welcome-primary');
    assert.match(await visible('.welcome-receipt'), /No stills/);
    assert.equal(await page.evaluate('!!document.querySelector(".welcome-receipt [data-shot]")'), false);
    await click('.welcome-primary');
    assert.equal(await page.evaluate('result'), 'Codex');
    assert.equal(await page.evaluate('requests.every(url => url === "/api/agents")'), true);
    assert.deepEqual(page.errors, []);
  });
}

test('Escape from setup keeps preferences and editing without AI is an explicit choice', {skip}, async () => {
  await page.evaluate("tour('connect')");
  await click('[data-provider=Claude]');
  await page.key('Escape');
  assert.equal(await page.evaluate('result'), 'skip');
  await page.evaluate("tour('practice')");
  await click('[data-shot=Swell]');
  await click('.welcome-manual');
  assert.equal(await page.evaluate('result'), 'manual');
  assert.deepEqual(page.errors, []);
});

const preferences = 'JSON.parse(localStorage.getItem("cue.desktop.preferences.v1"))';
const home = '!!document.querySelector("[data-view=new] .nv-page")';

test('a new install can connect, try the receipt and replay setup without changing consent or its draft', {skip}, async () => {
  await page.evaluate('desktop()');
  await page.waitFor('!!document.querySelector(".welcome-pick")');
  assert.deepEqual(await page.evaluate('requests.sort()'), ['/api/desktop/library', '/api/desktop/sharing', '/api/projects']);
  await click('.welcome-link');
  await page.waitFor('!!document.querySelector("[data-status=ready]")');
  await click('[data-provider=Codex]');
  await click('.welcome-primary');
  await click('[aria-label="Add transcript"]');
  assert.equal(await page.evaluate(preferences), null);
  await click('.welcome-primary');
  await page.waitFor(home);
  const prefs = await page.evaluate<{model:string; view:string; allowTranscript:boolean}>(preferences);
  assert.equal(prefs.model, MODELS.find(model => model.provider === 'Codex')!.id);
  assert.equal(prefs.view, 'agent');
  assert.equal(prefs.allowTranscript, false);
  assert.deepEqual(await page.evaluate('sharing'), [{allowFrames:false, allowTranscript:false}]);
  const prompt = `document.querySelector('[aria-label="Describe your video"]')`;
  await page.evaluate(prompt + '.focus()');
  await page.send('Input.insertText', {text: 'Keep my draft'});
  assert.equal(await page.evaluate(prompt + '.value'), 'Keep my draft');
  await page.evaluate('button("Settings").click()');
  await page.waitFor('!!button("Replay welcome tour")');
  await page.evaluate('button("Replay welcome tour").click()');
  await page.waitFor('!!document.querySelector(".cue-welcome:modal .welcome-provider")');
  await page.key('Escape');
  await page.waitFor('!document.querySelector(".cue-welcome")');
  assert.deepEqual(await page.evaluate(preferences), prefs);
  await page.evaluate('button("Done").click()');
  await page.waitFor(home);
  assert.equal(await page.evaluate(prompt + '.value'), 'Keep my draft');
  await page.evaluate('desktop()');
  await page.waitFor(home);
  assert.equal(await page.evaluate('!!document.querySelector(".cue-welcome")'), false);
  assert.deepEqual(page.errors, []);
});

test('offline practice opens the full editor by default without a single account check', {skip}, async () => {
  await page.evaluate('desktop()');
  await page.waitFor('!!document.querySelector(".welcome-pick")');
  await click('[data-shot=Sunset]');
  await click('.welcome-manual');
  await page.waitFor(home);
  assert.equal(await page.evaluate(preferences + '.view'), 'timeline');
  assert.equal(await page.evaluate('requests.includes("/api/agents")'), false);
  assert.deepEqual(page.errors, []);
});

test('existing projects and a fresh install after Skip both open directly into Cue', {skip}, async () => {
  await page.evaluate('desktop([{id:"a",title:"Old project",createdAt:1}])');
  await page.waitFor(home);
  assert.equal(await page.evaluate('!!document.querySelector(".cue-welcome")'), false);
  await page.evaluate('desktop()');
  await page.waitFor('!!document.querySelector(".welcome-skip")');
  await click('.welcome-skip');
  await page.waitFor(home);
  await page.evaluate('desktop()');
  await page.waitFor(home);
  assert.equal(await page.evaluate(preferences), null);
  assert.equal(await page.evaluate('requests.includes("/api/agents")'), false);
  assert.deepEqual(page.errors, []);
});

test('the first click after skipping and resizing opens the correct file chooser', {skip}, async () => {
  const controls = desktopControls(page);
  await controls.viewport(976, 636);
  await page.evaluate('desktop()');
  await controls.press('.welcome-skip');
  await page.waitFor(home);
  await controls.viewport(1270, 800);
  const modes: string[] = [];
  const stop = controls.on('Page.fileChooserOpened', ({mode}: {mode: string}) => modes.push(mode));
  try {
    await controls.choose('.nv-add', []);
    await controls.choose('.nv-reference', []);
    assert.deepEqual(modes, ['selectMultiple', 'selectSingle']);
    assert.deepEqual(page.errors, []);
  } finally {
    stop();
  }
});
