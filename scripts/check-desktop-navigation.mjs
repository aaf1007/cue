// node scripts/check-desktop-navigation.mjs — an in-memory Cue window, with no server or library on disk.
import assert from 'node:assert/strict';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'vite';
import {launch} from './cdp.mjs';

const entry = path.resolve('navigation-test.tsx');
const source = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {Navigation} from './src/desktop/Navigation.tsx';
  import './src/styles.css';
  import './src/keyboard.css';
  const root = createRoot(document.getElementById('root'));
  const projects = ['Off Script', 'Pinboard', 'Day by day', 'Loop'].map((title, i) => ({id: 'p'+i, title, createdAt: i}));
  const videos = ['The first ten users', 'Why she quit', 'Finding a cofounder', 'Why she quit'].map((title, i) =>
    ({id:'v'+i, title, createdAt: 4-i, projectId:i === 3 ? 'p1' : 'p0', mediaIds: []}));
  const summaries = videos.map(({id}, i) => ({name:id, updated:10-i, seconds:[38,26,44,17][i],
    cover:'thumbs/cover.jpg', coverRevision:'rev:'+i})).reverse();
  window.actions = [];
  const props = {
    library:{projects,videos}, summaries, activeId:'v0', view:'agent', collapsed:false, showRecents:true,
    onToggle:() => render({collapsed: !props.collapsed}), onStyles:() => render({view:'styles'}),
    onInsights:() => render({view:'insights'}),
    onLibrary:id => actions.push(['library',id]), onOpen:id => actions.push(['video',id]),
    onRename:(kind,id) => actions.push(['rename',kind,id]), onSettings:() => actions.push(['settings']),
    onNew:id => actions.push(['new',id]), onCreateProject:() => actions.push(['create'])
  };
  window.render = changes => {
    Object.assign(props, changes);
    root.render(<div className="cue-desktop" data-view={props.view} data-collapsed={props.collapsed}>
      <EditingProvider initialSkills={[]}><Navigation {...props}/></EditingProvider>
      <div className="cue-workspace" style={{display:'contents'}}>
        <header className="cue-bar"><span>Off Script</span><span style={{flex:1}}>The first ten users</span>
          <button className="cue-pill">Show tracks</button><button className="cue-pill cue-primary">Export</button>
        </header>
        <main className="cue-page" style={{display:'grid',gridTemplateColumns:'57fr 43fr',gap:10}}>
          <section className="cue-panel"/><section className="cue-panel fixture-chat"/>
        </main>
      </div>
    </div>);
  };
  window.revoke = () => render({summaries:[{name:'v0', seconds:38, cover:null, coverFrame:{src:'raw/take.mp4',at:1}}]});
  window.longTitles = () => render({library:{projects:projects.map(p=>({...p,title:'A'.repeat(200)})),
    videos:videos.map(v=>({...v,title:'B'.repeat(200)}))}});
  render();
`;
const {output} = await build({
  configFile: false, publicDir: false, envDir: false, logLevel: 'error',
  plugins: [{name: 'navigation-test', resolveId: id => id === entry ? entry : null, load: id => id === entry ? source : null}],
  build: {write: false, assetsInlineLimit: Infinity, rollupOptions: {input: entry, output: {format: 'iife'}}},
});

const screenshots = process.argv.includes('--screenshots') && await mkdtemp(path.join(tmpdir(), 'cue-navigation-'));
const page = await launch({width: 1440, height: 855});
const {evaluate, waitFor, key} = page;
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const label = name => '[aria-label="' + name + '"]';
const clicked = async selector => {
  await waitFor(q(selector) + '?.checkVisibility()');
  const {x, y, width, height} = await evaluate(q(selector) + '.getBoundingClientRect().toJSON()');
  await page.click(x + width / 2, y + height / 2);
};
const focus = selector => evaluate(q(selector) + '.focus()');
const action = async expected => {
  await waitFor('actions.length > 0');
  assert.deepEqual(await evaluate('actions.shift()'), expected);
};
const shot = async name => {
  if (screenshots) await writeFile(path.join(screenshots, name + '.png'), await page.screenshot());
};
const noDialog = () => waitFor('!document.querySelector("dialog[open]")');
const pageX = value => waitFor(q('.cue-page') + '.getBoundingClientRect().x === ' + value);
const left = selector => evaluate(q(selector) + '.getBoundingClientRect().left');
const searchFor = async text => {
  await waitFor('document.activeElement.matches("[role=combobox]")');
  await page.type(text);
};

try {
  const requests = [];
  await page.send('Fetch.enable', {patterns: [{urlPattern: 'https://*'}]});
  page.on('Fetch.requestPaused', ({request, requestId}) => {
    requests.push(request.url);
    const image = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="50"><rect width="40" height="50" fill="#1e364b"/><circle cx="20" cy="18" r="8" fill="#f6bc8a"/><path fill="#71aaa9" d="M0 46Q20 7 40 46V50H0Z"/></svg>';
    void page.send('Fetch.fulfillRequest', {requestId, responseCode: 200, body: Buffer.from(image).toString('base64'),
      responseHeaders: [{name: 'Content-Type', value: 'image/svg+xml'}]});
  });
  await evaluate(`document.head.appendChild(document.createElement('base')).href='https://synthetic.invalid/';
    document.head.appendChild(document.createElement('style')).textContent='.cue-desktop .fixture-chat {background: color-mix(in srgb, var(--panel) 61%, transparent); overflow: auto}';
    document.body.appendChild(document.createElement('div')).id='root';`);
  for (const file of output) {
    if (file.fileName.endsWith('.css')) await evaluate('document.head.appendChild(document.createElement("style")).textContent=' + JSON.stringify(file.source) + '; void 0');
    if (file.type === 'chunk') await evaluate(file.code);
  }
  await waitFor('document.querySelectorAll("nav img").length === 3 && [...document.images].every(img => img.naturalWidth > 0)');
  await evaluate('document.fonts.ready.then(() => {window.screenNode = document.querySelector("main")})');
  await pageX(288);
  assert.equal(await evaluate(q('.cue-page') + '.getBoundingClientRect().y'), 56);
  assert.equal(await evaluate(q('.cue-page') + '.getBoundingClientRect().bottom'), 855);
  assert.equal(await evaluate('getComputedStyle(' + q('.fixture-chat') + ').overflow'), 'auto',
    'screen styles take precedence even when the shared stylesheet loads last');
  assert.equal(await evaluate(q('nav [aria-current="page"] img') + '.getAttribute("src")'), '/media/v0/thumbs/cover.jpg?v=rev%3A0');
  await shot('workspace');
  const resize = label('Resize sidebar');
  const wordmark = () => evaluate(q('.cue-wordmark') + '.getBoundingClientRect().toJSON()');
  const logo = await wordmark();
  assert.equal(logo.left, 90);
  assert.equal(Math.round(logo.y + logo.height / 2), 28);
  await page.drag(288, 400, 368, 400);
  await pageX(368);
  assert.deepEqual(await wordmark(), logo, 'The logo stays beside the window controls');
  await focus(resize);
  await key('ArrowLeft');
  await pageX(352);
  await key('ArrowRight', 8);
  await pageX(416);
  await key('End');
  await pageX(420);
  await page.viewport(1100, 700);
  await pageX(320);
  await page.viewport(1440, 855);
  await pageX(420);
  await key('Home');
  await pageX(200);
  assert.ok((await wordmark()).right < await left(label('Hide sidebar')));
  await page.dblclick(200, 400);
  await pageX(288);
  assert.equal(await evaluate(q(resize) + '.ariaValueNow'), '288');
  assert.equal(await evaluate('screenNode === document.querySelector("main")'), true);
  await clicked(label('Why she quit · Off Script · 00:26'));
  await action(['video', 'v1']);
  await evaluate('revoke()');
  await waitFor('document.images.length === 0');
  assert.equal(requests.length, 3);
  assert.ok(requests.every(url => url.includes('/thumbs/cover.jpg?v=')));

  await clicked(label('Search videos and projects'));
  await searchFor('why she');
  await waitFor('document.querySelectorAll("[role=option]").length === 2');
  await key('ArrowDown');
  await key('Enter');
  await action(['video', 'v3']);
  await noDialog();
  await key('k', 4);
  await searchFor('pinboard');
  await waitFor('document.querySelectorAll("[role=option]").length === 2');
  await shot('search');
  await key('Enter');
  await action(['library', 'p1']);
  await key('k', 4);
  await searchFor('no match');
  await waitFor('!!document.querySelector("dialog [role=status]") && !document.querySelector("[role=option]")');
  await key('n', 4);
  await key('Escape');
  await noDialog();
  assert.deepEqual(await evaluate('actions'), []);
  await clicked(label('New project'));
  await action(['create']);
  await focus(label('Off Script'));
  await key('ArrowRight');
  await waitFor(q(label('Off Script')) + '.ariaExpanded === "true"');
  await focus('.cue-nav-children ' + label('Why she quit · Off Script · Draft'));
  await key('Enter');
  await action(['video', 'v1']);
  await clicked(label('New video in Off Script'));
  await action(['new', 'p0']);
  await clicked(label('Open Off Script in Library'));
  await action(['library', 'p0']);
  await focus(label('Rename project Off Script'));
  await key('Enter');
  await action(['rename', 'project', 'p0']);
  await focus(label('Rename video The first ten users'));
  await key('Enter');
  await action(['rename', 'video', 'v0']);
  await clicked(label('Hide sidebar'));
  await pageX(0);
  assert.equal(await evaluate(q(resize)), null);
  await key('k', 4);
  await searchFor('why she');
  await clicked('[role=option]:last-child');
  await action(['video', 'v3']);
  await noDialog();
  await evaluate('render({view:"timeline"})');
  await waitFor('!document.querySelector(".cue-brand")');
  assert.equal(await left('.cue-bar span'), 90);
  await evaluate('render({view:"agent"})');
  await waitFor('!!' + q(label('Show sidebar')));
  await key('n', 4);
  await action(['new', null]);
  await clicked(label('Show sidebar'));
  await pageX(288);

  await page.viewport(860, 650);
  await pageX(0);
  assert.equal(await evaluate(q(resize)), null);
  await clicked(label('Show sidebar'));
  await waitFor('!!document.querySelector("dialog:modal nav")');
  await shot('drawer');
  await key('Escape');
  await noDialog();
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), 'Show sidebar');
  await clicked(label('Show sidebar'));
  await waitFor('!!document.querySelector("dialog:modal nav")');
  await page.click(720, 350);
  await noDialog();
  await clicked(label('Show sidebar'));
  await clicked(label('Search videos and projects'));
  await searchFor('finding');
  await key('Enter');
  await action(['video', 'v2']);
  await noDialog();
  await clicked(label('Show sidebar'));
  await waitFor('!!document.querySelector("dialog:modal nav")');
  await evaluate(q(label('Loop')) + '.scrollIntoView({block:"end"})');
  await clicked(label('Loop'));
  await waitFor('!!' + q(label('New video in Loop')));
  assert.ok(await evaluate(q(label('New video in Loop')) + '.getBoundingClientRect().bottom <= ' +
    q('.cue-nav-list') + '.getBoundingClientRect().bottom'), 'the action in the last project is visible when expanded');
  await clicked(label('New video in Loop'));
  await action(['new', 'p3']);
  await noDialog();
  await clicked(label('Show sidebar'));
  await page.viewport(1440, 855);
  await noDialog();
  await pageX(288);
  await evaluate('document.documentElement.dataset.theme="dark"; longTitles()');
  await waitFor('document.querySelector("nav").innerText.includes("BBBBB")');
  assert.ok(await evaluate('[...document.querySelectorAll("nav, nav *")].every(el=> el.scrollWidth <= el.clientWidth + 1 || ["hidden","clip"].includes(getComputedStyle(el).overflowX))'));
  await shot('dark');
  await evaluate('render({showRecents:false, view:"library"})');
  await waitFor('!document.querySelector("nav").textContent.includes("Recent")');
  await evaluate('render({library:{projects:[], videos:[]}, view:"new"})');
  await waitFor('document.querySelector("nav").textContent.includes("No projects yet")');
  await clicked(label('New project'));
  await action(['create']);
  await clicked('.cue-nav-footer .cue-nav-link');
  await action(['settings']);
  await evaluate('render({view:"timeline"})');
  await pageX(0);
  assert.equal(await evaluate('!!document.querySelector("nav,.cue-brand")'), false);
  assert.ok(await evaluate('document.querySelector(".cue-bar span").getBoundingClientRect().left >= 90'));
  assert.ok(await evaluate('screenNode === document.querySelector("main")'));
  assert.deepEqual(page.errors, []);
  console.log('Desktop navigation passed.', screenshots || '');
} finally {
  await page.close();
}
