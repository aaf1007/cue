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

  const root = createRoot(document.body.appendChild(document.createElement('div')));
  window.requests = [];
  window.fetch = async url => { requests.push(String(url)); throw Error('Unexpected request'); };
  let run = 0;
  window.start = () => flushSync(() => root.render(<div className="cue-desktop" key={++run} data-reduce-motion="false">
    <div className="cue-welcome"><SharingExample /></div>
  </div>));
`;

type Page = {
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
