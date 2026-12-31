// Exercise the creator tools from the desktop sidebar, with a disposable library.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {after, before, test} from 'node:test';
import {desktopEditorBundle} from './desktopEditorBundle.ts';

const require = createRequire(import.meta.url);
const {CHROME, launch} = require('./cdp.mjs');
const {desktopControls, pressText} = require('./desktop-test.mjs');
const skip = !existsSync(CHROME) && 'Set STUDIO_CHROME to run desktop UI tests';
const origin = 'https://creator.invalid/';
const fixture = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import {DesktopApp} from './src/desktop/DesktopApp.tsx';
  import {completeWelcome} from './src/desktop/welcomeState.ts';
  import {readReports, writeReport} from './src/desktop/creatorStore.ts';
  import {saveSnapshot} from './src/desktop/creatorReports.ts';
  window.reports = {readReports, writeReport, saveSnapshot};
  window.EventSource = class { close() {} };
  window.fetch = async (url, init) => {
    if (url === '/api/desktop/library') return Response.json({videos:[], projects:[]});
    if (url === '/api/projects') return Response.json([]);
    if (url === '/api/desktop/sharing') return Response.json({ok:true});
    return window.respond(url, init?.body && JSON.parse(init.body));
  };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  let mount = 0;
  window.start = () => {
    completeWelcome();
    root.render(<DesktopApp key={++mount}/>);
  };
`;
let page: ReturnType<typeof desktopControls>;
const click = (text: string): Promise<void> => pressText(page, 'button', text);
const wait = (text: string) => page.waitFor('document.body.innerText.includes(' + JSON.stringify(text) + ')');

before(async () => {
  if (skip) return;
  const files = await desktopEditorBundle(fixture, origin);
  page = desktopControls(await launch({width:1200, height:760}));
  await page.send('Fetch.enable', {patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused', ({requestId}: {requestId:string}) => void page.send('Fetch.fulfillRequest', {
    requestId, responseCode:200, responseHeaders:[{name:'Content-Type',value:'text/html'}],
    body:Buffer.from('<!DOCTYPE html><html data-desktop="mac"><body></body></html>').toString('base64'),
  }));
  await page.goto(origin);
  for (const file of files) await page.evaluate(file.path.endsWith('.css')
    ? `document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(file.text)}; void 0` : file.text);
});
after(() => page?.close());

test('removing only the renderer requires confirmation and keeps a disabled guide off', {skip}, async () => {
  await page.evaluate(`
    window.sent = [];
    const skill = {id:'poster', name:'Poster', version:'pin', description:'Bold type', enabled:false,
      instructions:'Fill the screen.', files:[], omitted:[], tools:[], access:[], source:'Local folder · Poster',
      engine:{id:'type', version:'1.0', digest:'checked', permissions:[]}};
    window.respond = (url, body) => {
      if (url !== '/api/desktop/skills') throw Error(url);
      if (body) { sent.push(body); delete skill.engine; }
      return Response.json([skill]);
    };
    start();
  `);
  await click('Skills');
  await page.press('[data-focus="poster"]');
  await click('Keep guides only…');
  await click('Cancel');
  assert.deepEqual(await page.evaluate('sent'), []);
  await click('Keep guides only…');
  await click('Keep guides only');
  await wait('The guides are still off.');
  assert.deepEqual(await page.evaluate('sent'), [{action:'guides-only',id:'poster',version:'pin',engineDigest:'checked'}]);
  await page.press('[data-focus="poster"]');
  assert.equal(await page.evaluate('!!document.querySelector("[data-focus=guides-only]")'), false);
  await page.key('Escape');
  await page.key('Escape');
  assert.deepEqual(page.errors, []);
});

test('a stale import, link or delete cannot overwrite another report in this profile', {skip}, async () => {
  const result = await page.evaluate(`(async () => {
    const {readReports, writeReport, saveSnapshot} = reports;
    const first = saveSnapshot({platform:'tiktok', videos:[{id:'89', title:'Surf', views:1}], skipped:0},'csv');
    const second = saveSnapshot({...first, videos:[{id:'89', title:'Surf', views:99}]},'api');
    await writeReport(undefined, first);
    await writeReport(first, second);
    const attempts = await Promise.allSettled([
      writeReport(undefined, first), writeReport(first, first), writeReport(first, undefined),
    ]);
    const [saved] = await readReports();
    await writeReport(saved, undefined);
    return [attempts.map(r => r.status), saved.videos[0].views, saved.links instanceof Map, await readReports()];
  })()`);
  assert.deepEqual(result, [['rejected','rejected','rejected'], 99, true, []]);
});
