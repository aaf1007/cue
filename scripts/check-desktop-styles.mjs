// Isolated, offline component checks. Run with --screenshots for temporary PNGs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const fixture = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {Navigation} from './src/desktop/Navigation.tsx';
  import {Styles} from './src/desktop/Styles.tsx';
  import {loadStyles, saveStyle} from './src/desktop/styleBook.ts';
  import {bindMotion} from './shared/originalMotion.ts';
  import {yellowLoop} from './shared/motionExamples.ts';
  const store=localStorage;
  const source={id:'source-id',kind:'caption',text:'private sentence',clip:'a',dur:1.6,follow:{type:'highlight',at:[0,.5]}};
  source.originalMotion=bindMotion(source,yellowLoop,{first:0,count:2,fps:30});
  const edit={version:2,fps:30,width:1080,height:1920,clips:[{id:'a',src:'raw/movie.mp4',in:0,out:4}],texts:[
    source,{...source,id:'new-line',start:1.6,dur:2,text:'Different words here',originalMotion:undefined,follow:{type:'highlight',at:[0,.3,.65]}}]};
  const root=createRoot(document.body.appendChild(document.createElement('div')));
  const state=window.fixture={store,history:[],back:0,styles:loadStyles(store),render,edit};
  const props={video:{id:'video',projectId:'project',title:'My cut'},edit,media:[{src:'raw/movie.mp4',protected:true,duration:4}],
    onSave(s){if(state.fail)throw new Error('Disk full');state.styles=saveStyle(s,store);render()},
    onApply(e){state.history.push(e)},onNew(id){state.created=id},onBack(){state.back++}};
  state.props=props;
  function render(){root.render(<div className="cue-desktop" data-view="styles">
    <EditingProvider initialSkills={[]}><Navigation view="styles" library={{projects:[],videos:[]}} summaries={[]} activeId="" collapsed={false} showRecents /></EditingProvider>
    <Styles {...props} styles={state.styles} key={state.reset}/>
  </div>)}
  render();
`;
const {outputFiles} = await build({
  stdin:{contents:fixture,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,
  outfile:'fixture.js',jsx:'automatic',loader:{'.woff2':'dataurl'},define:{'process.env.NODE_ENV':'"development"'},
  plugins:[{name:'local-fonts',setup(context){
    context.onLoad({filter:/remotion\/fonts\.ts$/},async ({path:source})=>{
      let contents=await readFile(source,'utf8');
      for(const [,name] of contents.matchAll(/new URL\('([^']+)', import.meta.url\)/g)){
        const bytes=await readFile(path.join('node_modules',name));
        contents=contents.replace("new URL('"+name+"', import.meta.url)","new URL('data:font/woff2;base64,"+bytes.toString('base64')+"')");
      }
      return {contents,loader:'ts'};
    });
  }}],
});
const shots=process.argv.includes('--screenshots')?await mkdtemp(path.join(tmpdir(),'cue-styles-')):null;
if(shots) console.log('Screenshots',shots);
const clip = execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=144x256:rate=30:duration=4',
  '-c:v','libvpx','-deadline','realtime','-f','webm','pipe:1']);
const page=await launch({width:1440,height:855});
const {evaluate,waitFor}=page;
const shot=async name=>{if(shots)await writeFile(path.join(shots,name+'.png'),await page.screenshot())};
const click=async label=>evaluate(`[...document.querySelectorAll('button')].find(b=>(b.ariaLabel||b.innerText).trim()===${JSON.stringify(label)}).click()`);
const named=label=>`document.querySelector('[aria-label="${label}"]')`;
const select=async (label,index)=>evaluate(`{const s=${named(label)};s.selectedIndex=${index};s.dispatchEvent(new Event('change',{bubbles:true}));}`);
const fits=async()=>assert.equal(await evaluate(`['.cue-bar','.cue-page','.style-workspace','.style-controls'].every(s=>{
  const el=document.querySelector(s);return !el||el.scrollWidth<=el.clientWidth+1})`),true);
try {
  const requests=[];
  await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  page.on('Fetch.requestPaused',({requestId,request})=>{
    const pathname = new URL(request.url).pathname;
    if(!['/','/favicon.ico'].includes(pathname)) requests.push(pathname);
    const media = pathname === '/media/video/proxies/movie.mp4';
    const start = Number(request.headers.Range?.match(/bytes=(\d+)/)?.[1]??0);
    const body = media ? clip.subarray(start) : Buffer.from('<!doctype html><body></body>');
    const headers = media ? {'Content-Type':'video/webm','Accept-Ranges':'bytes','Content-Range':'bytes '+start+'-'+(clip.length-1)+'/'+clip.length}
      : {'Content-Type':'text/html'};
    void page.send('Fetch.fulfillRequest',{requestId,responseCode:media?206:200,body:body.toString('base64'),
      responseHeaders:Object.entries(headers).map(([name,value])=>({name,value}))});
  });
  await page.goto('https://synthetic.invalid/');
  await evaluate(`document.head.appendChild(document.createElement('style')).textContent=${JSON.stringify(outputFiles.find(f=>f.path.endsWith('.css')).text)}; void 0`);
  await evaluate(outputFiles.find(f=>f.path.endsWith('.js')).text);
  await waitFor(`!!${named('Customize Bold')}`);
  await evaluate('document.fonts.ready.then(()=>true)');
  await shot('gallery');
  await evaluate(`${named('Search looks')}.focus()`);
  await page.type('no matching styles');
  await waitFor('document.body.innerText.includes("No looks found")');
  await click('Clear search');
  await click('New look');
  await click('Save look');
  await waitFor('document.body.innerText.includes("Give your look a name")');
  await click('Back to saved looks');
  await click('Discard');
  await click('Compare');
  await waitFor('document.querySelectorAll("[data-style-frame]").length===2');
  await click('Play preview');
  await waitFor('Number(document.querySelector("[data-style-frame]").dataset.styleFrame)>50');
  await click('Pause preview');
  assert.equal(await evaluate('new Set([...document.querySelectorAll("[data-style-frame]")].map(e=>e.dataset.styleFrame)).size'),1);
  assert.equal(await evaluate('document.querySelectorAll("video,img").length'),0);
  await shot('compare');
  await click('Back to saved looks');
  await click('Customize Bold');
  await waitFor(`!!${named('Typeface')}`);
  await select('Typeface',2);
  await select('Drawing from caption',1);
  await click('Editing');
  await select('Color grade',1);
  await select('Pacing',0);
  await evaluate('fixture.fail=true');
  await click('Save look');
  await waitFor('document.body.innerText.includes("Disk full")');
  assert.equal(await evaluate('fixture.history.length'),0);
  await evaluate('fixture.fail=false');
  await click('Save look');
  await waitFor('fixture.styles.length===7');
  assert.doesNotMatch(await evaluate('fixture.store.getItem("cue.desktop.styles.v1")'),/private|source-id|movie.mp4|anchor|split|fingerprint/);
  await click('Captions');
  await select('Target caption',2);
  await click('words');
  await click('here');
  await select('This caption',1);
  await evaluate(`${named('This caption')}.scrollIntoView({block:'center'})`);
  await shot('customize');
  assert.deepEqual(requests,[]);
  assert.equal(await evaluate(`[...document.querySelectorAll('.style-page select')].every(s=>{
    const css=getComputedStyle(s);return s.clientHeight-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom)>=Math.floor(parseFloat(css.lineHeight))})`),true);

  await click('Apply look');
  await waitFor('fixture.history.length===1');
  assert.deepEqual(await evaluate('const m=fixture.history[0].texts[1].originalMotion; [m.anchor.first,m.anchor.count]'),[1,2]);
  assert.deepEqual(await evaluate('[fixture.history[0].preset.design.timing.relativeTo,fixture.history[0].texts[1].originalMotion.design.timing.relativeTo]'),['words','caption']);
  await evaluate('document.documentElement.dataset.theme="dark"');
  await page.viewport(360,580);
  await waitFor('document.querySelector(".cue-brand").dataset.collapsed==="true"');
  await fits();
  await shot('narrow');
  await click('Back to saved looks');
  await fits();
  await shot('narrow-gallery');
  const poster = `${named('Customize Bold copy')}.querySelector('img')`;
  assert.equal(await evaluate(poster), null, 'An unlinked style does not sample the open video');
  await evaluate(`fixture.props.posters = new Map([[fixture.styles[0].id, document.createElement("canvas").toDataURL()]]);
    fixture.render()`);
  await waitFor(poster + '?.naturalWidth > 0');
  await evaluate('fixture.props.posters = new Map(); fixture.render()');
  await waitFor('!' + poster);
  await click('Customize Bold copy');
  await select('Animation',0);
  await click('Save look');
  await waitFor('fixture.styles[0].version===2');
  assert.equal(await evaluate('fixture.history[0].preset.version'),1);
  await click('Back to saved looks');
  await click('More options for Clean');
  await click('Duplicate');
  await click('Save look');
  await waitFor('fixture.styles.length===8');
  assert.equal(await evaluate('fixture.styles[0].title'),'Clean copy');
  await click('Back to saved looks');
  await click('Back to video');
  assert.equal(await evaluate('fixture.back'),1);
  await evaluate('fixture.reset=1;fixture.props.video=null;fixture.props.edit=null;fixture.render()');
  await waitFor(`!${named('Back to video')}`);
  await click('Customize Clean');
  await click('Use look');
  assert.equal(await evaluate('fixture.created'),'clean');
  await page.viewport(1440,855);
  await evaluate(`fixture.reset=2;fixture.props.video={id:'video',projectId:'project',title:'A test clip'};
    fixture.props.edit=fixture.edit;fixture.props.media=[{src:'raw/movie.mp4',duration:4,proxy:'proxies/movie.mp4'}];fixture.render()`);
  await waitFor(`!!${named('Customize Clean')}`);
  await click('Compare');
  await select('Look 1',2);
  await waitFor('document.querySelector("video")?.readyState>=2 && !document.querySelector("video").seeking');
  await waitFor('document.querySelector("canvas")?.getContext("2d").getImageData(0,0,1,1).data[3]===255',{timeout:4000});
  assert.equal(await evaluate('document.querySelectorAll("video").length'),1);
  const pixels=`[...document.querySelectorAll('[data-style-frame] canvas')].map(c=>Array.from(c.getContext('2d').getImageData(0,100,1080,1).data))`;
  const before=await evaluate(pixels);
  assert.equal(before.length,2);
  assert.deepEqual(before[0],before[1]);
  await click('Play preview');
  await waitFor('document.querySelector("video").currentTime>1.9');
  await click('Pause preview');
  await waitFor('!document.querySelector("video").seeking');
  const after=await evaluate(pixels);
  assert.deepEqual(after[0],after[1]);
  assert.ok(after[0].some((value,i) => value!==before[0][i]), "Playback must change the decoded frame");
  await shot('video-compare');
  assert.deepEqual([...new Set(requests)],['/media/video/proxies/movie.mp4']);
  await evaluate('fixture.props.media=[];fixture.render()');
  await waitFor('!document.querySelector("video,canvas")');
  assert.deepEqual(page.errors,[]);
  console.log('Styles offline gallery, comparison, save/retry, drawing, apply and narrow layout passed.');
}catch(error){console.log(page.errors,await evaluate('document.body.innerText.slice(0,1000)'));throw error}finally{await page.close()}
