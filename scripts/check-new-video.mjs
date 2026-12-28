// Run with node scripts/check-new-video.mjs [--screenshots]. No project, server or agent is needed.
import assert from 'node:assert/strict';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import {desktopApi} from './src/desktop/api.ts';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {Navigation} from './src/desktop/Navigation.tsx';
  import {NewVideo} from './src/desktop/NewVideo.tsx';
  import {MODELS} from './shared/assistant.ts';

  const projects = [{id:'p1', title:'Off Script', defaultStyleId:'sample'}, {id:'p2', title:'New collection'}];
  const clips = ['First', 'Second', 'Protected', 'Missing'].map(id => ({
    projectId:'p1', id, src:'raw/'+id+'.mov', protected:id==='Protected', missing:id==='Missing', duration:60,
    thumb:'thumbs/'+id+'.jpg', proxy:'proxies/'+id+'.mp4',
  }));
  const uploads = [], created = [];
  let failed = false;
  Object.assign(desktopApi, {
    async agents(){return {Claude:'ready',Codex:'missing'}},
    async media(id){return clips.filter(clip => clip.projectId===id)},
    async importMedia(id, file){
      if (!failed && file.name==='B.mp4') { failed = true; throw new Error('Disk full'); }
      uploads.push(file.name);
      return {mediaId:file.name};
    },
    async createProject(title){const project={id:'p3',title};projects.push(project);return project},
    async createVideo(input){return {...input, id:'v'+created.length}},
  });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const props = {
    library:{projects,videos:[]}, entry:{}, model:MODELS[0].id, styles:[{id:'sample',title:'Off Script',style:'serif'}],
    onModel(model){props.model=model; render()},
    onCreated(video,manual){created.push({video,manual});render()},
    async onRefresh(){render()},
  };
  function render(){
    root.render(<div className="cue-desktop" data-view="new" data-collapsed="false">
      <EditingProvider initialSkills={[]}>
      <Navigation view="new" library={props.library} summaries={[]} activeId="" collapsed={false} showRecents />
      <NewVideo {...props} key={created.length}/>
      </EditingProvider>
    </div>);
  }
  window.fixture = {props, render, clips, created, uploads};
  render();
`;

const {outputFiles} = await build({
  stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, bundle: true, write: false,
  outfile: 'fixture.js', jsx: 'automatic', loader: {'.woff2': 'dataurl'}, define: {'process.env.NODE_ENV': '"development"'},
});
const shots = process.argv.includes('--screenshots') ? await mkdtemp(path.join(tmpdir(), 'cue-new-video-')) : null;
if (shots) console.log('Screenshots', shots);
const page = await launch({width: 1440, height: 855});
const {evaluate, waitFor} = page;
const press = async selector => {
  const {x,y} = await waitFor(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)});
    if (!el?.offsetWidth || el.disabled) return;
    const r=el.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await page.click(x,y);
};
const click = async label => evaluate(`[...document.querySelectorAll('button')].find(b =>
  (b.ariaLabel || b.innerText).trim() === ${JSON.stringify(label)}).click()`);
const shot = async name => {
  if (shots) await writeFile(path.join(shots, name + '.png'), await page.screenshot());
};
try {
  await evaluate(`document.head.appendChild(document.createElement('style')).textContent =
    ${JSON.stringify(outputFiles.find(f => f.path.endsWith('.css')).text)}; void 0`);
  await evaluate(outputFiles.find(f => f.path.endsWith('.js')).text);
  await waitFor('!!document.querySelector("textarea")', {timeout: 2500});
  await evaluate('document.fonts.ready.then(() => true)');
  await shot('light');
  await evaluate('document.documentElement.dataset.theme="dark"');
  await shot('dark');
  await press('.nv-options .direction-trigger');
  await press('.direction-menu:popover-open button:nth-of-type(2)');
  await waitFor(`!!document.querySelector('[aria-label="Editing mode · Direct with me"]')`);
  await press('.nv-options .direction-trigger:nth-of-type(2)');
  await waitFor(`!!document.querySelector('.direction-menu:popover-open[aria-label="Editing skills"]')`);
  await shot('skills');
  const popoverPosition = () => evaluate(`(() => {
    const menu=document.querySelector(':popover-open'), trigger=menu.previousElementSibling;
    const r=menu.getBoundingClientRect(), a=trigger.getBoundingClientRect();
    return [r.left>=8 && r.right<innerWidth && r.top>=8 && r.bottom<innerHeight,Math.abs(r.left-a.left)<12, r.x,r.y,a.x,a.y,getComputedStyle(menu).positionAnchor];
  })()`);
  const bounds = await popoverPosition();
  assert.ok(bounds[0] && bounds[1],JSON.stringify(bounds));
  await page.key('Escape');
  await page.viewport(340, 420);
  await waitFor('document.querySelector(".cue-brand").dataset.collapsed==="true"');
  await shot('small');
  assert.equal(await evaluate(`['.cue-page','.cue-bar'].every(s => {
    const el=document.querySelector(s); return el.scrollWidth<=el.clientWidth+1;
  })`), true);
  await page.viewport(1440, 855);
  await evaluate('document.documentElement.dataset.theme="light"');
  await click('Show tracks');
  await waitFor('fixture.created.length===1');
  assert.deepEqual(await evaluate('fixture.created[0]'), {
    manual: true, video: {id:'v0', title:'New video', format:'portrait', projectId:'p1', mediaIds:[], styleId:'sample', style:'serif'},
  });
  await evaluate('document.querySelector("textarea").focus()');
  await page.type('Keep the laugh.');
  await click('Project media');
  await waitFor('document.querySelector("dialog")?.innerText.includes("Protected.mov")');
  assert.equal(await evaluate(`[...document.querySelectorAll('dialog button')].some(b=>b.disabled && b.innerText.includes('Missing.mov'))`), true);
  assert.equal(await evaluate('document.querySelectorAll("img,video,audio,canvas").length'), 0);
  await evaluate(`[...document.querySelectorAll('dialog button')].find(b=>b.innerText.includes('First.mov')).click()`);
  await click('Done');
  await waitFor('!!document.querySelector(\'[aria-label="Remove First.mov"]\')');
  await evaluate(`const transfer=new DataTransfer();
    for(const name of ['A.mov','B.mp4','A.mov']) transfer.items.add(new File(['video'],name,{lastModified:1}));
    document.querySelector('main').dispatchEvent(new DragEvent('drop',{bubbles:true, dataTransfer:transfer}))`);
  await waitFor('document.body.innerText.includes("B.mp4")');
  await evaluate(`fixture.props.entry={media:[fixture.clips[2],fixture.clips[1]]};fixture.render()`);
  await waitFor('!document.body.innerText.includes("First.mov") && document.body.innerText.includes("Protected.mov")');
  await click('Remove Second.mov');
  await waitFor('!document.body.innerText.includes("Second.mov")');
  await evaluate('fixture.props.entry={...fixture.props.entry};fixture.render()');
  await waitFor('document.body.innerText.includes("Second.mov")');
  assert.equal(await evaluate('document.querySelector("textarea").value'), 'Keep the laugh.');
  await shot('attached');
  await click('Clear saved look');
  await waitFor(`!document.querySelector('[aria-label="Clear saved look"]')`);
  await press('.nv-options button[aria-label="Model"]');
  await press('.cue-model-menu:popover-open button[value="gpt-6.3-astra"]');
  await waitFor('fixture.props.model==="gpt-6.3-astra"');
  assert.equal(await evaluate(`fixture.props.model === document.querySelector('button[aria-label="Model"]').value`), true);
  await click('Create video');
  await waitFor('document.body.innerText.includes("Disk full")');
  await click('Retry');
  await waitFor('fixture.created.length===2');
  assert.deepEqual(await evaluate('fixture.uploads'), ['A.mov','B.mp4']);
  assert.deepEqual(await evaluate('fixture.created[1]'), {
    manual: false, video: {id:'v1', title:'Keep the laugh.', brief:'Keep the laugh.', format:'portrait', projectId:'p1',
      mediaIds:['Protected','Second','A.mov','B.mp4'], styleId:null},
  });
  await click('Choose project, Off Script');
  await evaluate(`document.querySelector('input[aria-label="New project title"]').focus()`);
  await page.type('New series');
  await page.key('Enter');
  await waitFor('document.querySelector("header").innerText.includes("New series")');
  await evaluate(`document.querySelector('input[aria-label="Video title"]').focus()`);
  await page.type('Episode one');
  await evaluate('document.querySelector("textarea").focus()');
  await page.type('Open on the lake.');
  await page.key('Enter', 4);
  await waitFor('fixture.created.length===3');
  assert.deepEqual(await evaluate('fixture.created[2]'), {
    manual: false, video: {id:'v2', title:'Episode one', brief:'Open on the lake.', format:'portrait',
      projectId:'p3', mediaIds:[], styleId:null},
  });
  assert.deepEqual(page.errors, []);
} finally {
  await page.close();
}
