// Run with node scripts/check-library-screen.mjs. A real renderer, throwaway profile and synthetic local files only.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-library-screen-'));
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './src/theme.css';
import './src/styles.css';
import './src/desktop/shell.css';
import {Library} from './src/desktop/Library.tsx';
import {desktopApi} from './src/desktop/api.ts';

const root = createRoot(document.querySelector('#root'));
const clip = (id, projectId = 'one') => ({id, projectId, src: 'raw/' + id + '.mov', width: 320, height: 180,
  duration: 8, rotation: 0, hdr: false, thumb: 'thumbs/' + id + '.jpg', proxy: 'proxies/' + id + '.mp4',
  revision: '1', sourceRevision: 'original-' + id});
const projects = [{id: 'one', title: 'Off Script'}, {id: 'two', title: 'Other'}];
window.rows = {one: [clip('Interview'), clip('Take'), {...clip('Private'), protected: true}, {...clip('Missing'), missing: true}],
  two: [clip('Interview', 'two')]};
window.calls = [];
window.localCalls = [];
const privateWords = [{text:'Before',from:0,to:.3}, {text:'Juniper!',from:1.25,to:1.6},
  {text:'after.',from:2,to:2.4}, {text:'Juniper.',from:6,to:6.8}];
const words = [{text:'Hello!',from:1,to:1.3}, {text:'Hello.',from:4,to:4.2}];
Object.assign(desktopApi, {
  media: async (id, signal) => {
    window.mediaRevision = revision;
    window.previewsRead = previewRevision;
    if (window.fail === id) throw new Error('Inaccessible');
    return structuredClone(rows[id]);
  },
  transcript: async (project, id, {action, signal}) => {
    calls.push([project, id, action]);
    if (window.defer && project === 'one' && id === 'Interview') await new Promise(resolve => {
      window.release = resolve;
      signal.addEventListener('abort', () => window.aborted = true);
    });
    return (project === 'one' && id === 'Interview') || action === 'transcribe' ? words : [];
  },
  localWords: async (project, id, {action, signal}) => {
    localCalls.push([project,id,action]);
    if (window.deferLocal) await new Promise(resolve => {
      window.releaseLocal = resolve;
      signal.addEventListener('abort', () => window.localAborted = true);
    });
    if (window.localFailure) throw new Error('Speech model unavailable');
    return window.emptyCache && action === 'cached' ? [] : privateWords;
  },
  createProject: async title => {const project = {id:'new', title}; projects.push(project); rows.new = []; return project;},
  importMedia: async (id, file, signal) => {
    if (file.name === 'Next.mp4') await new Promise(resolve => {window.finishUpload = resolve;});
    signal.throwIfAborted();
    rows[id].push(clip(file.name, id));
    return {mediaId:file.name, src:'raw/'+file.name};
  },
  relink: async (project, id) => {rows[project].find(m => m.id === id).missing = false;}
});
let revision = 0, previewRevision = 0;
const render = () => root.render(<div className="cue-desktop" data-view="library" data-collapsed="false">
  <Library library={{projects, videos:[]}} revision={revision} previewRevision={previewRevision} onNew={(id, media)=> window.handoff=[id,media.map(c=>c.id)]}
    onManage={(project, media)=> window.manage=[project.id, media?.id ?? null]}
    onRefresh={async () => refresh()}/>
</div>);
window.refresh = () => { revision++; render(); };
window.previewReady = () => { previewRevision++; render(); };
window.$ = selector => document.querySelector(selector);
window.all = selector => Array.from(document.querySelectorAll(selector));
window.press = label => all('button').find(b => b.getAttribute('aria-label') === label || b.textContent.trim() === label).click();
window.change = (selector, value) => {const el=$(selector);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));};
window.attach = (...files) => {const dt=new DataTransfer();for(const name of files)dt.items.add(new File(['fixture'],name));
  const el=$('dialog input[type=file]');
  el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}));};
refresh();
`;

let page;
try {
  await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, outfile: path.join(dir, 'fixture.js'),
    bundle: true, jsx: 'automatic', loader: {'.woff2': 'file'}, define: {'process.env.NODE_ENV': '"production"'},
    plugins: [{name: 'synthetic-library', setup(builder) {
      // This fixture displays source thumbnails and never mounts the export composition.
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents: 'export const bundledFont = () => ({})'}));
      builder.onResolve({filter: /^\.\.\/api\.ts$/}, args => {
        if (args.importer.endsWith('/libraryUrl.ts')) return {path: 'fixture', namespace: 'footage'};
      });
      builder.onLoad({filter: /.*/, namespace: 'footage'}, () => ({contents: `
        export const mediaUrl = (id, source, version) => {
          window.calls.push(['file', typeof source === 'string' ? source : source.src, version]);
          return typeof source === 'string' ? './still.jpg' : './take.webm';
        };`}));
    }}],
  });
  execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','testsrc2=size=320x180:rate=12:duration=8',
    '-frames:v','1','still.jpg','-c:v','libvpx','-deadline','realtime','take.webm'], {cwd:dir});
  const html = path.join(dir, 'index.html');
  await fs.writeFile(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
  page = await launch({width:1440, height:855});
  const {evaluate: run, waitFor: wait, key, type} = page;
  await page.goto(pathToFileURL(html).href);
  await wait("all('article').length===5");
  assert.equal(await run("all('article img').length"), 3);
  await run("press('Review usage of Take.mov')");
  assert.deepEqual(await run("window.manage"), ['one','Take']);
  await run("press('Select Take.mov');");
  await wait("document.body.innerText.includes('1 selected')");
  const hasLocalSearch = "all('button').some(b=>b.textContent.trim()==='Search words locally')";
  assert.equal(await run(hasLocalSearch), false);
  await run("all('[aria-label=\"Select Interview.mov\"]').at(-1).click()");
  assert.equal(await run("all('article button[aria-pressed=true]').length"), 1);
  await run("press('Select Interview.mov')");
  await wait("document.body.innerText.includes('2 selected')");
  await run("press('New video')");
  await wait('!!window.handoff');
  assert.deepEqual(await run('handoff'), ['one', ['Take','Interview']]);
  await run("press('Clear selection')");
  await run("press('Select Private.mov')");
  await wait("document.body.innerText.includes('empty timeline')");
  assert.equal(await run(hasLocalSearch), true);
  await run("press('Select Take.mov')");
  assert.equal(await run(hasLocalSearch), false);
  await run("press('Select Take.mov')");
  assert.deepEqual(await run('localCalls'), []);
  await run("press('Search words locally')");
  await wait("!!$('dialog input[type=search]')");
  await run("$('dialog input').focus()");
  await type('juniper');
  await wait("all('dialog mark').length===2");
  await run("rows.one[0].revision = '2'; previewReady()");
  await wait("calls.some(call => call[1]==='thumbs/Interview.jpg' && call[2]==='2')", {timeout:2000,what:'new poster after proxy completion'});
  assert.equal(await run("$('dialog input[type=search]')?.value"), 'juniper');
  assert.equal(await run("all('dialog mark').length"), 2);
  assert.deepEqual(await run('localCalls'), [['one','Private','cached']]);
  assert.equal(await run("!!$('dialog :is(video,audio,img,source)')"), false);
  assert.match(await run("$('dialog').innerText"), /Before Juniper! after\./);
  assert.deepEqual(await run("all('dialog time').map(el=>el.textContent)"), ['00:01.25 – 00:01.60','00:06.00 – 00:06.80']);
  assert.equal(await run("$('header input').value"), '');
  assert.doesNotMatch(await run('JSON.stringify([localStorage,sessionStorage])'), /juniper/i);
  await type(' missing');
  await wait("$('dialog').innerText.includes('No matches') && !$('dialog mark')");
  await run("press('Close')");
  await wait("!$('dialog')");
  await run("$('header input').focus()");
  await type('juniper');
  await wait("document.body.innerText.includes('No matching clips') && !document.body.innerText.includes('Searching available')");
  assert.equal(await run('localCalls.length'), 1);
  await run("press('Clear search');window.emptyCache=true;press('Search words locally')");
  await wait("$('dialog')?.innerText.includes('Apple may download a language model')");
  assert.equal(await run('localCalls.at(-1)[2]'), 'cached');
  await run("window.localFailure=true;press('Transcribe on this Mac')");
  await wait("!!$('dialog [role=alert]')");
  assert.match(await run("$('dialog [role=alert]').innerText"), /Speech model unavailable/);
  await run("window.localFailure=false;press('Transcribe on this Mac')");
  await wait("!!$('dialog input[type=search]')");
  assert.equal(await run("$('dialog input').value"), '');
  assert.deepEqual(await run('localCalls.at(-1)'), ['one','Private','transcribe']);
  await run("press('Clear selection')");
  await wait("!$('dialog')");
  await run("window.emptyCache=false;press('Select Private.mov')");
  await run("window.deferLocal=true;press('Search words locally')");
  await wait("!!window.releaseLocal");
  await run("rows.one[2].revision = '2'; previewReady()");
  await wait("previewsRead === 2");
  assert.equal(await run("!!$('dialog') && !window.localAborted"), true);
  await run("refresh()");
  await wait("window.localAborted && !$('dialog') && all('article').length===5");
  await run("window.deferLocal=false;releaseLocal();press('Select Private.mov')");
  assert.equal(await run("!!$('dialog') || document.body.innerText.includes('Juniper')"), false);
  // A nominal poster refresh that also discovers an original replacement
  // must retire both the private results and their selection.
  await run("press('Search words locally')");
  await wait("!!$('dialog input[type=search]')");
  await run("rows.one[2].sourceRevision='replacement'; previewReady()");
  await wait("previewsRead === 3 && !$('dialog') && !document.body.innerText.includes('1 selected')");
  assert.equal(await run(hasLocalSearch), false);
  await run("press('Select Private.mov')");
  await run("window.fail='one';press('New video')");
  await wait("document.body.innerText.includes('Inaccessible')");
  assert.equal(await run("document.body.innerText.includes('Footage changed')"), false);
  await run("window.fail=''");
  await run("press('New video')");
  await wait("handoff[1][0]==='Private'");
  await run("press('Clear selection');press('Favorite Take.mov')");
  await run("press('Favorites')");
  await wait("all('article').length===1");
  await run("press('All clips')");
  await wait("all('article').length===5");
  await run("document.querySelector('[aria-label=\"Select Take.mov\"]').focus()");
  await key('ArrowRight');
  await wait("$('article video')?.currentTime>0");
  await run("press('Preview Take.mov')");
  await wait("$('dialog video')?.readyState>=2");
  assert.equal(await run("all('video').length"), 1);
  assert.ok(await run("calls.filter(c=>c[0]!=='file').every(c=>c[2]==='cached')"));
  await run("press('Transcribe on this Mac')");
  await wait("calls.some(c=>c[2]==='transcribe')");
  await key('Escape');
  await run("$('input[type=search]').focus()");
  await type('hello');
  await wait("all('article').length>0 && $('article mark')?.textContent==='Hello!'");
  await run("$('article mark').click()");
  await wait("$('dialog video')?.currentTime===1");
  await run("all('dialog mark').at(-1).click()");
  await wait("$('dialog video').currentTime===4");
  await run("press('Play range')");
  await wait("$('dialog video').currentTime>4.1");
  await run("press('Mark end')");
  await wait("$('dialog video').paused");
  await run("rows.one[0].protected=true; refresh()");
  await wait("!$('dialog') && !$('video') && !$('article')");
  assert.equal(await run("calls.some(c=>/Private|Missing/.test(c[1]))"), false);
  await run("window.defer=true; rows.one[0].protected=false; refresh()");
  await wait('!!window.release');
  await run("change('[aria-label=\"Filter by project\"]','two')");
  await wait('window.aborted===true');
  await run('window.defer=false; release()');
  await wait("document.body.innerText.includes('No matching clips')");
  await run("press('Clear filters')");
  await wait("all('article').length===1");
  await page.viewport(540,620);
  await run("document.documentElement.dataset.theme='dark';press('List view')");
  assert.equal(await run("document.body.scrollWidth<=innerWidth && $('.cue-page').scrollWidth<=$('.cue-page').clientWidth"), true);
  await run("window.fail='two';refresh()");
  await wait("!$('article') && document.body.innerText.includes('Retry')");
  await run("window.fail='';rows.two=[];press('Retry')");
  await wait("document.body.innerText.includes('No footage yet')");
  await run("change('[aria-label=\"Filter by project\"]','one')");
  await wait("all('article').length===4");
  await run("rows.one[0].protected=true;calls.length=0;press('Preview Interview.mov')");
  await wait("document.body.innerText.includes('Footage changed') && all('article').length===4");
  assert.equal(await run("calls.some(c=>c[1]==='raw/Interview.mov' || c[1]==='Interview')"), false);
  await run("press('Relink Missing.mov')");
  await wait("!!$('dialog input[type=file]')");
  await run("attach('Original.mov')");
  await run("press('Relink')");
  await wait("!$('dialog') && !!$('[aria-label=\"Preview Missing.mov\"]') && all('article').length===4");
  await run("press('Import')");
  await wait("!!$('dialog input[type=file]')");
  await run("change('dialog select','')");
  await wait("!!$('dialog input:not([type=file])')");
  await run("$('dialog input:not([type=file])').focus()");
  await type('New session');
  await run("attach('Local.mp4','Next.mp4')");
  await run("press('Create and import')");
  await wait("!!window.finishUpload");
  // Completing the first proxy bumps the parent's revision while the second upload is still in progress.
  await run("window.mediaRevision=0;refresh()");
  await wait("window.mediaRevision>0");
  await run("finishUpload()");
  await wait("rows.new.length===2 && !$('dialog') && all('article').length===2", {timeout:3000});
  assert.equal(await run("$('[aria-label=\"Filter by project\"]').value"), 'new');
  await run("press('Removed recordings')");
  assert.deepEqual(await run("window.manage"), ['new',null]);
  assert.deepEqual(page.errors, []);
  console.log('Library screen passed with synthetic clips.');
} finally {
  await page?.close();
  await fs.rm(dir, {recursive:true, force:true});
}
