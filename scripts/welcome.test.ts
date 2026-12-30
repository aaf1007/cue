import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {after, before, beforeEach, test} from 'node:test';
import {desktopEditorBundle} from './desktopEditorBundle.ts';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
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

  const root = createRoot(document.body.appendChild(document.createElement('div')));
  window.requests = [];
  window.fetch = async url => {
    requests.push(String(url));
    if (url === '/api/agents') return Response.json(await window.agents());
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
    assert.equal(await page.evaluate('result'), null);
    await click('.welcome-back');
    await click('.welcome-primary');
    assert.match(await visible('.welcome-receipt'), /No stills/);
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
