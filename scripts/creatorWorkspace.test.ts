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
  import {flushSync} from 'react-dom';
  import './src/theme.css';
  import './src/styles.css';
  import {DesktopApp} from './src/desktop/DesktopApp.tsx';
  import {completeWelcome} from './src/desktop/welcomeState.ts';
  import {readReports, writeReport} from './src/desktop/creatorStore.ts';
  import {saveSnapshot} from './src/desktop/creatorReports.ts';
  import {CreatorImport} from './src/desktop/CreatorImport.tsx';
  window.reports = {readReports, writeReport, saveSnapshot};
  window.EventSource = class { close() {} };
  window.fetch = async (url, init) => {
    if (url === '/api/desktop/library') return Response.json(window.library ?? {videos:[], projects:[]});
    if (url === '/api/projects') return Response.json([]);
    if (url === '/api/desktop/sharing') return Response.json({ok:true});
    return window.respond(url, init?.body && JSON.parse(init.body), init?.signal);
  };
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  window.importReport = async () => {
    const close = () => root.render(null);
    root.render(<div className="cue-desktop"><CreatorImport initial="instagram" reports={await readReports()}
      onSaved={close} onClose={close}/></div>);
  };
  let mount = 0;
  window.start = () => {
    completeWelcome();
    flushSync(() => root.render(<DesktopApp key={++mount}/>));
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

async function importCsv(csv: string): Promise<void> {
  await page.waitFor('!!document.querySelector("dialog input[type=file]")');
  await page.evaluate(`(() => {
    const files = new DataTransfer();
    files.items.add(new File([${JSON.stringify(csv)}],'Videos.csv',{type:'text/csv'}));
    const input = document.querySelector('dialog input[type=file]');
    input.files = files.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
}

test('a report is read locally and requires review before saving', {skip}, async () => {
  await page.evaluate('window.respond = () => {throw Error("unexpected upload")}; importReport()');
  await importCsv('Post ID,Views\n11,not a number');
  await wait('Check Views in row 2');
  await importCsv('Post ID,Description,Views\n11,First surf,642');
  await wait('First surf');
  assert.equal(await page.evaluate('reports.readReports().then(list => list.length)'), 0);
  await click('Save report');
  await page.waitFor('!document.querySelector("dialog")');
  await page.evaluate('importReport()');
  await importCsv('Post ID,Views\n11,9999');
  await wait('Replace report');
  await page.key('Escape');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await page.evaluate('reports.readReports().then(([r]) => r.videos[0].views)'), 642);
  await page.evaluate('reports.readReports().then(([r]) => reports.writeReport(r))');
  assert.deepEqual(page.errors, []);
});

test('a token is used once, cleared immediately and a canceled request cannot save data', {skip}, async () => {
  await page.evaluate(`
    window.respond = (url, body, signal) => {
      if (url !== '/api/desktop/insights' || body.platform !== 'tiktok' || body.accessToken !== 'demo-key') throw Error(url);
      window.pending = signal;
      return new Promise(resolve => { window.finish = () => resolve(Response.json({
        platform:'tiktok', videos:[{id:'21', title:'Night swim', views:15}], skipped:0,
      })); });
    };
    importReport();
  `);
  await click('TikTok');
  await click('Use an access token');
  await page.press('input[type=password]');
  await page.type('demo-key');
  await click('Read videos');
  await page.waitFor('!!window.pending');
  assert.equal(await page.evaluate('document.querySelector("input[type=password]").value'), '');
  await page.key('Escape');
  await page.waitFor('pending.aborted');
  await page.evaluate('finish()');
  assert.deepEqual(await page.evaluate('reports.readReports()'), []);
  assert.equal(await page.evaluate('JSON.stringify(localStorage).includes("demo-key")'), false);
  assert.deepEqual(page.errors, []);
});

async function openInsights(): Promise<void> {
  await page.evaluate(`
    window.respond = url => {
      if (url === '/api/desktop/skills') return Response.json([]);
      if (url === '/api/project/cut-1') {window.opened = url; return new Promise(() => {});}
      throw Error(url);
    };
    start();
  `);
  await page.waitFor('!!document.querySelector(".cue-desktop[data-view=new]")');
  await click('Insights');
}

test('Insights keeps sample videos separate, ranks sparse reports and forgets only on confirmation', {skip}, async () => {
  await openInsights();
  await click('Explore sample');
  await wait('Sample data');
  assert.deepEqual(await page.evaluate('reports.readReports()'), []);
  await click('Exit sample');
  await click('Import report');
  await importCsv('Post ID,Description,Views,Saves\n88,Film grain,12000,\n89,Sunrise,20,51\n90,Night bus,11,0');
  await click('Save report');
  await wait('12,031');
  const selected = () => page.evaluate('document.querySelector(".cue-post h2")?.textContent');
  assert.equal(await selected(), 'Film grain');
  await page.evaluate(`const metric = document.querySelector('select[aria-label="Rank by"]');
    metric.value = 'saves'; metric.dispatchEvent(new Event('change', {bubbles:true}))`);
  await wait('1 missing');
  assert.equal(await selected(), 'Sunrise');
  await page.press('input[aria-label="Find video"]');
  await page.type('bus');
  await page.waitFor('document.querySelector(".cue-post h2")?.textContent === "Night bus"');
  await click('Library');
  await page.waitFor('!!document.querySelector(".cl-library")');
  await click('Insights');
  await wait('12,031');
  await click('Forget report…');
  await page.key('Escape');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await selected(), 'Film grain');
  await click('Forget report…');
  await click('Forget report');
  await wait('Explore sample');
  assert.deepEqual(await page.evaluate('reports.readReports()'), []);
  assert.deepEqual(page.errors, []);
});

test('a large report stays searchable and treats HTML as plain text', {skip}, async () => {
  await openInsights();
  await click('Import report');
  const rows = Array.from({length:1500}, (_,i) => [i+1,'<img src=x> Take ' + (i+1),1500-i].join(','));
  await importCsv(['Post ID,Description,Views', ...rows].join('\n'));
  await click('Save report');
  await wait('Show more');
  assert.equal(await page.evaluate('document.querySelectorAll(".insights-rank li").length'), 30);
  await click('Show more');
  await page.waitFor('document.querySelectorAll(".insights-rank li").length === 60');
  await page.press('input[aria-label="Find video"]');
  await page.type('1500');
  await wait('Take 1500');
  assert.equal(await page.evaluate('document.querySelectorAll(".cue-insights img").length'), 0);
  await click('Forget report…');
  await click('Forget report');
  await wait('Explore sample');
  assert.deepEqual(page.errors, []);
});

async function chooseEdit(id: string): Promise<void> {
  await page.waitFor('!!document.querySelector(".insights-edit select:enabled")');
  await page.evaluate(`(() => {
    const select = document.querySelector('.insights-edit select');
    select.value = ${JSON.stringify(id)};
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await page.waitFor('document.querySelector(".insights-edit select:enabled")?.value === ' + JSON.stringify(id));
}

test('link only available edits, compare across platforms and reopen a cut by ID', {skip}, async () => {
  await page.evaluate(`
    window.library = {projects:[{id:'project',title:'Shorts',createdAt:1}],videos:[
      {id:'cut-1',projectId:'project',title:'Roll 01',mediaIds:[],createdAt:1},
      {id:'cut-2',projectId:'project',title:'Bad cut',mediaIds:[],createdAt:1,damage:{message:'Missing'}},
    ]};
  `);
  await openInsights();
  await click('Import report');
  await importCsv('Post ID,Description,Views,Likes\n1,Best take,200,12\n2,Again,130,5');
  await click('Save report');
  await page.press('.insights-rank li:nth-child(2) button');
  await page.press('.cue-coach summary');
  await page.waitFor('document.querySelector(".cue-coach select")?.value==="likes"');
  // A stale or unknown option cannot replace the metric or break the report.
  await page.evaluate(`{
    const stale = document.querySelector('.cue-coach select');
    stale.value = 'cut-1';
    stale.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  assert.equal(await page.evaluate('document.querySelector(".cue-coach select")?.value'),'likes');
  await chooseEdit('cut-1');
  assert.equal(await page.evaluate('document.querySelector(".cue-coach select").value'),'likes');
  await page.evaluate(`{
    const metric = document.querySelector('.cue-coach select');
    metric.value = 'views';
    metric.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await page.waitFor('document.querySelector(".cue-coach select").value==="views"');
  assert.equal(await page.evaluate('document.querySelector(".insights-edit select").value'),'cut-1');
  assert.equal(await page.evaluate('document.querySelector(".cue-post h2").textContent'), 'Again');
  assert.equal(await page.evaluate('!!document.querySelector(".insights-edit option[value=cut-2]")'), false);
  await click('Import report');
  await pressText(page, 'dialog button', 'TikTok');
  await importCsv('Video ID,Video title,Views\n2,Version B,100');
  await click('Save report');
  await page.waitFor('document.querySelector(".cue-post h2")?.textContent === "Version B"');
  assert.equal(await page.evaluate('document.querySelector(".insights-edit select").value'), '');
  await chooseEdit('cut-1');
  await wait('Same edit on Instagram Reels');
  assert.match(await page.evaluate('document.querySelector(".cue-post").innerText'), /130/);
  await chooseEdit('');
  await page.waitFor('!document.querySelector(".cue-post").innerText.includes("Same edit")');
  await click('Instagram Reels');
  await page.press('.insights-rank li:nth-child(2) button');
  await click('Open edit');
  await page.waitFor('window.opened === "/api/project/cut-1"');
  assert.deepEqual(page.errors, []);
  await page.evaluate('delete window.library; reports.readReports().then(items => Promise.all(items.map(r => reports.writeReport(r))))');
});

test('explore guidance and try an editable chapter locally before reviewing an install', {skip}, async () => {
  const {sampleChapter, catalogSkill} = await import('../server/skillCatalog.ts');
  const {publicSkill} = await import('../server/skillLibrary.ts');
  const id = 'chapter-labels';
  const entry = publicSkill(await catalogSkill({id}));
  const frame = await sampleChapter({id,index:0},new AbortController().signal);
  await page.evaluate(`
    window.sent = [];
    const entry = ${JSON.stringify(entry)};
    const installed = [];
    window.respond = (url, body) => {
      if (body) sent.push(body);
      if (url === '/api/desktop/skills/catalog/sample') return Response.json(${JSON.stringify(frame)});
      if (url === '/api/desktop/skills/catalog') return Response.json({skill:entry,token:'review'});
      if (url !== '/api/desktop/skills') throw Error(url);
      if (body?.action === 'install') installed.push({...entry,enabled:true,canRollback:false});
      return Response.json(installed);
    };
    start();
  `);
  await page.waitFor('!!document.querySelector(".cue-desktop[data-view=new]")');
  await click('Skills');
  await click('Browse starter skills');
  await page.press('[data-focus="starter/day-in-the-life"]');
  await click('The payoff');
  await wait('reveal the finished cup');
  await page.key('Escape');
  await page.press('[aria-label="Search starter skills"]');
  await page.type('launch film');
  assert.equal(await page.evaluate('document.querySelectorAll("[data-focus^=\\"starter/\\"]").length'), 1);
  await page.press('[data-focus="starter/chapter-labels"]');
  await wait('Run local sample');
  assert.deepEqual(await page.evaluate('sent'), []);
  await click('Run local sample');
  await wait('Edit sample label');
  assert.deepEqual(await page.evaluate(`(() => {
    const input = document.querySelector('.starter-rename input');
    const viewport = document.querySelector('.cue-skills-body').getBoundingClientRect();
    const frame = document.querySelector('.starter-frame').getBoundingClientRect();
    return {ready:document.activeElement === input, frameVisible:frame.top >= viewport.top,
      labelVisible:input.getBoundingClientRect().bottom <= viewport.bottom};
  })()`),{ready:true,frameVisible:true,labelVisible:true});
  await page.key('End');
  await page.type('\ttoday');
  await page.waitFor('document.querySelector("[data-motion-scene=sample]")?.textContent.includes("Capture today")');
  await click('Review installation');
  await wait('Include engine');
  await click('Include engine');
  assert.deepEqual(await page.evaluate('sent'), [{id,index:0},{id}]);
  await page.press('dialog footer input[type=checkbox]');
  await click('Include engine');
  await wait('is installed and on');
  assert.deepEqual(await page.evaluate('sent.at(-1)'), {action:'install',token:'review',engineDigest:entry.engine!.digest});
  await page.press('[data-focus="chapter-labels"]');
  await click('Check bundled version');
  await wait('Already installed');
  assert.deepEqual(await page.evaluate('sent.at(-1)'), {id});
  await page.key('Escape');
  await page.key('Escape');
  await page.key('Escape');
  assert.deepEqual(page.errors, []);
});

test('a late chapter preview leaves focus where the user moved it', {skip}, async () => {
  const {sampleChapter} = await import('../server/skillCatalog.ts');
  const frame = await sampleChapter({id:'chapter-labels',index:0},new AbortController().signal);
  await page.evaluate(`
    window.respond = url => {
      if (url === '/api/desktop/skills') return Response.json([]);
      if (url !== '/api/desktop/skills/catalog/sample') throw Error(url);
      return new Promise(resolve => { window.drawChapter = () => resolve(Response.json(${JSON.stringify(frame)})); });
    };
    start();
  `);
  await click('Skills');
  await click('Browse starter skills');
  await page.press('[data-focus="starter/chapter-labels"]');
  await click('Run local sample');
  await page.waitFor('!!window.drawChapter');
  await page.evaluate('document.querySelector("[data-focus=review-starter]").focus()');
  await page.evaluate('drawChapter()');
  await wait('Edit sample label');
  assert.equal(await page.evaluate('document.activeElement.dataset.focus'),'review-starter');
  assert.deepEqual(page.errors,[]);
});

test('pasted cells stay local and a Shorts ID matches the same post on a file refresh', {skip}, async () => {
  await openInsights();
  await click('Import report');
  await click('YouTube');
  await click('Paste table');
  await page.press('dialog textarea');
  await page.type('Video link\tTitle\tViews\nhttps://youtube.com/shorts/aBcdeFGHI12?si=test-code\tHill climb\t12');
  await click('Review table');
  await wait('Hill climb');
  assert.equal(await page.evaluate('document.body.innerText.includes("test-code")'),false);
  await click('Save report');
  await wait('Pasted table');
  assert.deepEqual(await page.evaluate('reports.readReports().then(items => items.map(r => r.videos[0].id))'), ['aBcdeFGHI12']);
  await click('Import report');
  await importCsv('Content,Video title,Views\naBcdeFGHI12,Hill climb,300');
  await click('Replace report');
  await page.waitFor('document.querySelector(".cue-post dd")?.textContent === "300"');
  await click('Forget report…');
  await click('Forget report');
  await wait('Explore sample');
  assert.deepEqual(page.errors, []);
});

test('comparison needs consent and can be removed without forgetting the current report', {skip}, async () => {
  await openInsights();
  await click('Import report');
  await importCsv('Post ID,Description,Views,Saves\n1,One,100,10\n2,Two,50,0');
  await click('Save report');
  await wait('150');
  await click('Import report');
  await importCsv('Post ID,Description,Views,Saves\n1,One,125,5\n2,Two,60,11');
  await wait('Compare with my last report');
  assert.equal(await page.evaluate('document.querySelector(".cue-report-import input[type=checkbox]").checked'),false);
  await page.press('.cue-report-import input[type=checkbox]');
  await click('Replace report');
  await wait('Changes since');
  await wait('+25');
  assert.match(await page.evaluate('document.querySelector(".cue-post").innerText'),/was 10/);
  await openInsights();
  await wait('+25');
  await click('Forget report…');
  await click('Remove comparison only');
  await page.waitFor('!document.querySelector("dialog")');
  assert.equal(await page.evaluate('document.body.innerText.includes("Changes since")'),false);
  assert.equal(await page.evaluate('reports.readReports().then(([r])=>r.videos[0].views)'),125);
  await click('Forget report…');
  await click('Forget report');
  await wait('Explore sample');
});

test('review an API report before saving, then recognize the same Reel in a spreadsheet', {skip}, async () => {
  await openInsights();
  await page.evaluate(`
    window.tokenCalls = [];
    window.respond = (url,body) => {
      if (url !== '/api/desktop/insights' || body.accessToken !== 'ephemeral-example') throw Error(url);
      tokenCalls.push(body.platform);
      return Response.json({platform:'instagram',videos:[
        {id:'91', title:'Reel SEA_01', reelCode:'SEA_01', views:204, raw:'ephemeral-example'},
      ], skipped:0});
    };
  `);
  await click('Import report');
  await click('Use an access token');
  await page.press('dialog input[type=password]');
  await page.type('ephemeral-example');
  await click('Read videos');
  await wait('Reel SEA_01');
  assert.deepEqual(await page.evaluate('reports.readReports()'),[]);
  await click('Save report');
  await wait('Median per video');
  const stored = await page.evaluate('reports.readReports().then(items => JSON.stringify([items,localStorage]))');
  assert.doesNotMatch(stored,/ephemeral-example/);
  assert.match(stored,/SEA_01/);
  await click('Import report');
  await importCsv('Permalink,Views\nhttps://instagram.com/reel/SEA_01/,255');
  await wait('Compare with my last report');
  await page.press('.cue-report-import input[type=checkbox]');
  await click('Replace report');
  await wait('+51');
  assert.deepEqual(await page.evaluate('tokenCalls'),['instagram']);
  await click('Forget report…');
  await click('Forget report');
  await wait('Explore sample');
  assert.deepEqual(page.errors,[]);
});
