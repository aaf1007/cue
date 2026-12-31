// Run only ExportControls against in-memory fixtures. No library, server, render, or native download.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import {ExportControls} from './src/components/ExportControls.tsx';
  import {ShareMenu} from './src/components/ShareMenu.tsx';
  const root = createRoot(document.getElementById('root'));
  const desktop = {title:'First cut', projectTitle:'Interview', quality:'high', music:true};
  const audio = {silent:false, label:'Export video with camera audio and music.', musicAllowed:true,
    withoutMusic:{silent:false,label:'Export video with camera audio.'}};
  const options = {filename:'Previous.mp4', quality:'standard', includeAudio:true, includeMusic:true};
  window.state = {status:null, requests:[], saves:0, frames:0, files:[], jobs:[], notices:[],
    props:{project:'video-a', audio, desktop, empty:false, question:null, notify: message=>state.notices.push(message),
      captureFrame:async()=>{state.frames++;return null},
      saveCut:async()=>{
        state.saves++;
        if(state.warn && !(await new Promise(resolve=>mount({question:{text:'Check the last frame.\\n\\nContinue?',answer:yes=>{
          mount({question:null});resolve(yes);
        }}})))) return null;
        return 'current-hash';
      }
    }};
  window.mount = changes=>{
    Object.assign(state.props,changes);
    root.render(<div className="cue-desktop"><header className="cue-bar" style={{justifyContent:'end'}}>
      {state.props.desktop && <button type="button" className="cue-pill">Show tracks</button>}
      {!state.props.desktop && <ShareMenu project={state.props.project}/>}
      <ExportControls {...state.props}/>
    </header></div>);
  };
  window.EventSource = class {constructor(){window.events=this}};
  window.emit = (event)=>events.onmessage({data:JSON.stringify(event)});
  window.progress = status=>{
    state.status=status;
    emit({...status,type:'render',project:state.props.project});
  };
  window.fetch = async (url, init={})=>{
    const {method, body, headers}=init;
    state.requests.push({url,method,body:body && JSON.parse(body),headers});
    if(url==='/api/share') return Response.json({share:null});
    if(url.endsWith('/render/history')) return Response.json({jobs:state.jobs});
    if(url.endsWith('/exports')) {
      if(state.offline) return Response.json({error:'Check failed'}, {status:503});
      const files=structuredClone(state.files);
      if(state.delay) await new Promise(resolve=>state.release=resolve);
      return Response.json({exports:files});
    }
    if(url.endsWith('/show-in-finder')) return Response.json({});
    if(url.endsWith('/cancel')) return Response.json({accepted:true,status:{...state.status,stage:'cancelling'}});
    if(url.endsWith('/render') && method==='GET') return Response.json(state.status);
    if(url.endsWith('/render')){
      state.status={stage:'rendering',progress:.37,id:'job',format:body && JSON.parse(body).format};
      return Response.json({started:true,status:state.status});
    }
    throw new Error('Unexpected request '+url);
  };
  window.posts=()=>state.requests.filter(r=>r.method==='POST' && r.url.endsWith('/render'));
  window.interrupt=()=>{
    state.status={id:'lost',stage:'error',error:'Export interrupted.',progress:0};
    state.jobs=[{status:state.status,revision:'older',options,at:123456}];
    emit({type:'resync'});
  };
  mount();
`;
const {outputFiles} = await build({
  stdin:{contents:fixture,resolveDir:process.cwd(),loader:'tsx'}, bundle:true, write:false, jsx:'automatic',
  outfile:'fixture.js', loader:{'.woff2':'dataurl'}, define:{'process.env.NODE_ENV':'"development"'},
});
const page = await launch({width:1050,height:780});
const {evaluate,waitFor,key} = page;
const wait = expression => waitFor(expression,{timeout:3000});
const el = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const click = async selector => {
  await wait(el(selector)+'?.checkVisibility() && !'+el(selector)+'.disabled');
  await evaluate(el(selector)+'.click()');
};
const action = async name => {
  const button = '[...document.querySelectorAll("dialog button")].find(b=>b.innerText.trim()==='+JSON.stringify(name)+' && !b.disabled)';
  await wait('!!'+button);
  await evaluate(button+'.click()');
};
const text = value => wait('document.body.innerText.includes('+JSON.stringify(value)+')');
const render = '[data-render]';
const confirm = '[data-confirm-export]';
const file = 'input[aria-label="Filename"]';
const music = 'input[aria-label="Include music"]';
const close = async () => {await key('Escape');await wait('!document.querySelector("dialog[open]")')};
const external = [];
try {
  await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused',({requestId,request})=>{
    if (!['https://synthetic.invalid/','https://synthetic.invalid/favicon.ico'].includes(request.url)) external.push(request.url);
    void page.send('Fetch.fulfillRequest',{requestId,responseCode:200,body:Buffer.from('<!doctype html><div id="root"></div>').toString('base64'),
      responseHeaders:[{name:'Content-Type',value:'text/html'}]});
  });
  await page.goto('https://synthetic.invalid/');
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await evaluate('document.head.appendChild(document.createElement("style")).textContent='+JSON.stringify(file.text)+';void 0');
    else await evaluate(file.text);
  }
  await click(render);
  await wait('!!'+el(confirm));
  assert.equal(await evaluate('state.saves'),0);
  // Match the other desktop controls at both ends of Cue’s type scale.
  async function toolbarHeight(width) {
    await page.viewport(width,780);
    const metrics = await evaluate(`(() => {
      const button = ${el(render)};
      const bounds = button.getBoundingClientRect();
      const icon = button.querySelector('svg').getBoundingClientRect();
      const label = button.querySelector('span').getBoundingClientRect();
      const inside = box => box.width > 0 && box.height > 0 && box.left >= bounds.left && box.right <= bounds.right
        && box.top >= bounds.top && box.bottom <= bounds.bottom;
      return {height:bounds.height, peer:button.previousElementSibling.getBoundingClientRect().height,
        fits:inside(icon) && inside(label) && icon.right < label.left};
    })()`);
    assert.equal(metrics.height,metrics.peer);
    assert.ok(metrics.fits,'Export icon and label should fit without overlap at '+width+'px');
    return metrics.height;
  }
  const compactHeight = await toolbarHeight(1050);
  assert.ok(await toolbarHeight(1650) > compactHeight,'Export should grow with the toolbar');
  assert.equal(await evaluate(el(file)+'.value'),'First cut.mp4');
  const format = 'select[aria-label="File format"]';
  async function chooseFormat(value) {
    await evaluate(`(() => {
      const input=${el(format)}; input.value=${JSON.stringify(value)};
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await text('Export '+value.toUpperCase());
  }
  await chooseFormat('mov');
  assert.equal(await evaluate(el(file)+'.value'),'First cut.mov');
  await chooseFormat('mp4');
  assert.equal(await evaluate(el(file)+'.value'),'First cut.mp4');
  await text('Interview');
  await text('Library');
  await page.viewport(375,550);
  await evaluate('document.documentElement.dataset.theme="dark";mount({desktop:{...state.props.desktop,projectTitle:"L".repeat(200)}})');
  await text('L'.repeat(200));
  const fits = 'document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth';
  assert.ok(await evaluate(fits), 'Long project names must wrap in a narrow dialog');
  await evaluate('mount({desktop:{...state.props.desktop,projectTitle:"Interview"}})');
  await text('Interview');
  await page.viewport(1050,780);
  await evaluate('document.documentElement.dataset.theme="light"');
  await evaluate(el(file)+'.select()');
  await page.type('../unsafe');
  await wait(el(confirm)+'.disabled');
  await evaluate(el(file)+'.select()');
  await page.type('Story ☀');
  await click(music);
  await text('Export video with camera audio.');
  await evaluate('state.warn=true');
  await click(confirm);
  await text('Check the last frame.');
  assert.equal(await evaluate('posts().length'),0);
  await key('Escape');
  await wait('!!'+el(confirm));
  assert.equal(await evaluate('posts().length'),0);
  await click(confirm);
  await text('Check the last frame.');
  await action('Export anyway');
  await text('37%');
  assert.deepEqual(await evaluate('posts()'),[{url:'/api/project/video-a/render', method:'POST',
    headers:{'Content-Type':'application/json','X-Base-Hash':'current-hash'},
    body:{filename:'Story ☀.mp4',quality:'high',includeAudio:true,includeMusic:false}}]);
  await close();
  await text('37%');
  await evaluate("state.status=null;mount({project:'other'})");
  await wait("state.requests.some(({url})=>url==='/api/project/other/render')");
  await click(render);
  await wait('!!'+el(confirm));
  await evaluate(el(file)+'.select()');
  await page.type('Not this video');
  await evaluate("state.status={id:'job',progress:.37,stage:'rendering'};mount({project:'video-a'})");
  await text('37%');
  assert.equal(await evaluate('!!document.querySelector("dialog[open]")'),false);
  await click(render);
  await click('[aria-label="Cancel export"]');
  await text('Cancelling');
  assert.equal(await evaluate('state.requests.at(-1).url'),'/api/project/video-a/render/job/cancel');
  await evaluate("progress({id:'job',stage:'finishing',progress:.99})");
  await text('Finishing');
  assert.ok(await evaluate('!document.querySelector(\'[aria-label="Cancel export"]:enabled\')'));
  await evaluate("state.files=[{file:'out/Story ☀.mp4',at:123456,size:256}];progress({id:'job',stage:'done',progress:1,out:state.files[0].file})");
  await text('Save a Copy');
  assert.equal(await evaluate(el('a[download]')+'.download'),'Story ☀.mp4');
  await action('Show in Finder');
  assert.deepEqual(await evaluate('state.requests.at(-1).body'),{file:'out/Story ☀.mp4'});

  // A delayed safe response cannot undo a newer review decision.
  await evaluate("state.delay=true; emit({type:'resync'})");
  await wait('!!state.release');
  await wait('!document.querySelector("a[download]")');
  await evaluate("state.delay=false; state.files[0].review=true; emit({type:'protection',project:'parent'})");
  await text('Review before sharing');
  await evaluate('state.release()');
  await action('Show in Finder');
  assert.equal(await evaluate('document.querySelectorAll("a[download],video").length'),0);
  await close();
  await evaluate('state.warn=false; mount({audio:{silent:false,label:"The music is for the preview only.",musicAllowed:false}}); interrupt()');
  await text('Retry');
  await click(render);
  await text('Export interrupted.');
  await action('Retry with current cut');
  await wait(el(file)+'.value==="Previous.mp4"');
  assert.equal(await evaluate(el(music)+'.disabled && !'+el(music)+'.checked'),true);
  assert.equal(await evaluate('posts().length'),1);
  await click(confirm);
  await wait('posts().length===2');
  assert.equal(await evaluate('posts()[1].headers["X-Base-Hash"]'),'current-hash');
  assert.equal(await evaluate('posts()[1].body.includeMusic'),false);
  await evaluate("progress({id:'job',stage:'cancelled',progress:.1})");
  await text('Export cancelled');
  await close();
  await click(render);
  await click('.exports-trigger');
  await text('Review before sharing');
  assert.equal(await evaluate('document.querySelectorAll("a[download],video").length'),0);
  await evaluate("state.offline=true; emit({type:'resync'})");
  await text('Check failed');
  assert.equal(await evaluate('document.querySelectorAll("a[download],video").length'),0);
  await close();
  await click(render);
  await click('.frame-export');
  await wait('state.frames===1');

  await evaluate("mount({project:'video-b',empty:true});state.status=null;state.offline=false");
  await wait('state.requests.at(-1)?.url==="/api/project/video-b/render"');
  await click(render);
  await text('Add clips');
  assert.equal(await evaluate('!!'+el(confirm)),false);
  await click('.exports-trigger');
  await text('Review before sharing');
  assert.equal(await evaluate('!!'+el('a[download]')),false);
  await close();

  await evaluate("mount({project:'browser',desktop:undefined,empty:false});state.status=null");
  await wait('!!document.querySelector(".export-more")');
  await click('.share-btn');
  await text('Review before sharing');
  await text('Show in Finder');
  assert.doesNotMatch(await evaluate('document.body.innerText'),/Send to a phone|AirDrop/);
  await key('Escape');
  await click('.export-more');
  await click('.exports-trigger');
  await text('Review before sharing');
  assert.equal(await evaluate('document.querySelectorAll("a[download],video").length'),0);
  await close();
  await click(render);
  await wait('posts().length===3');
  assert.equal(await evaluate('posts()[2].body'),undefined);
  await evaluate('progress({id:"job",stage:"done",out:"out/Third.mp4",progress:1})');
  await text('Open MP4');
  await click('.render-close');
  await click('.export-more');
  await click('.mov-export');
  await wait('posts().length===4');
  assert.deepEqual(await evaluate('posts()[3].body'),{format:'mov'});
  await wait('!!document.querySelector("progress[aria-label=\\"MOV export\\"]")');
  await evaluate('progress({id:"movie",stage:"done",out:"out/Story.mov",format:"mov",progress:1})');
  await text('Open MOV');
  assert.equal(await evaluate('document.querySelector(".export-files a[download]").download'),'Story.mov');
  assert.equal(await evaluate('document.querySelectorAll("dialog").length'),0);
  assert.deepEqual(external,[]);
  assert.deepEqual(page.errors,[]);
  console.log('Export confirmation, warnings, job recovery, protection, history, frames and browser controls passed.');
} catch (error) {
  console.error(await evaluate('document.body.innerText'),page.errors);
  throw error;
} finally {
  await page.close();
}
