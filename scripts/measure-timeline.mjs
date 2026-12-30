// STUDIO_CHROME=/path/to/chrome-headless-shell node scripts/measure-timeline.mjs 30 300 1200
// The production timeline and Player, with an in-memory API and two generated, silent recordings.
// CUE_READY_MEDIA=1 supplies synthetic filmstrips and peaks instead of measuring during loading.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {launch} from './cdp.mjs';

const origin = 'https://timeline.invalid/';
const ready = process.env.CUE_READY_MEDIA === '1';
const counts = process.argv.slice(2).map(Number);
if (!counts.length) counts.push(30, 300, 1200);
assert.ok(counts.every(n => Number.isInteger(n) && n >= 10 && n <= 3000));
const recordings = new Map(['red','blue'].map(color => [color + '.webm', execFileSync('ffmpeg',
  ['-nostdin','-v','error','-f','lavfi','-i','color=c=' + color + ':s=320x180:r=30:d=1',
    '-g','5','-c:v','libvpx','-f','webm','pipe:1']).toString('base64')]));

const editor = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import './src/desktop/desktop.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {VideoWorkspace} from './src/desktop/VideoWorkspace.tsx';
  import {DEFAULT_PREFERENCES} from './src/desktop/preferences.ts';

  window.start = (count, ready) => {
    const media = ['red', 'blue'].map(color => ({src:'raw/' + color + '.webm', width:320, height:180,
      rotation:0, duration:1, proxy:null, thumb:null, hdr:false}));
    const clips = Array.from({length:count}, (_,i) => ({id:'c'+i, src:media[i%2].src, in:0, out:.5}));
    const texts = clips.map(({id},i) => ({id:'t'+i, kind:'caption', clip:id, text:'Shot '+i}));
    const edit = {version:2, fps:30, width:1280, height:720, clips, texts};
    const sources = {};
    if (ready) for (const {src} of media) {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const context = canvas.getContext('2d');
      context.fillStyle = src.includes('red') ? 'red' : 'blue';
      context.fillRect(0,0,160,90);
      const base = {status:'ready', from:src, duration:1};
      sources[src] = {src, status:'ready',
        film:{...base, url:canvas.toDataURL(), step:1, cols:1, rows:1, cellW:160, cellH:90, pad:0, times:[0]},
        peaks:{...base, url:'/peaks/'+src, rate:100, count:100, floorDb:-60}};
    }
    window.initial = JSON.stringify(edit);
    window.EventSource = class { close() {} };
    window.fetch = async input => {
      const pathname = new URL(input, location.href).pathname;
      if (pathname === '/api/project/trial') return Response.json({edit, media, hash:'h', warnings:[], sourceRules:[]});
      if (pathname.endsWith('/hash')) return Response.json({hash:'h'});
      if (pathname.endsWith('/status')) return Response.json({sources, retryMs:null});
      if (pathname.startsWith('/peaks/')) return Response.json({data:btoa('ixpnz'.repeat(20))});
      return Response.json({});
    };
    document.documentElement.dataset.desktop = 'mac';
    const video = {id:'trial', projectId:'project', title:'Trial', mediaIds:[], createdAt:0};
    const project = {id:'project', title:'Timing', createdAt:0};
    const none = () => {};
    createRoot(document.getElementById('root')).render(<div className="cue-desktop" data-view="timeline">
      <div className="cue-surface"><EditingProvider initialSkills={[]}>
        <VideoWorkspace video={video} project={project} editor={{current:null}} active agent={false}
          prefs={{...DEFAULT_PREFERENCES, muted:true}} configure={none} onMode={none} onRefresh={none}
          onIssue={none} onLibrary={none} onRename={none} onStyles={none}/>
      </EditingProvider></div>
    </div>);
  };
`;

const {outputFiles} = await build({
  stdin:{contents:editor, resolveDir:process.cwd(), loader:'tsx'},
  bundle:true, write:false, outdir:'fixture', format:'iife', jsx:'automatic', loader:{'.woff2':'dataurl'},
  define:{'process.env.NODE_ENV':'"production"', 'import.meta.url':JSON.stringify(origin)}, logLevel:'error',
  plugins:[{name:'local-fixture', setup(builder) {
    builder.onLoad({filter:/\/desktop\/AgentChat\.tsx$/}, () => ({
      loader:'tsx', contents:'export function AgentChat() { return <aside className="chat cue-chat"/>; }',
    }));
    builder.onLoad({filter:/\/remotion\/fonts\.ts$/}, ({path}) => ({
      loader:'ts', contents:readFileSync(path,'utf8').replace(/new URL\('([^']+)', import\.meta\.url\)/g, (_,name) =>
        "new URL('data:font/woff2;base64," + readFileSync('node_modules/' + name,'base64') + "')"),
    }));
  }}],
});

async function measure(count) {
  const tick = () => new Promise(requestAnimationFrame);
  const {player} = window.__studio;
  const wait = async (condition, message) => {
    const deadline = performance.now() + 5000;
    do {
      await tick();
      if (condition()) return;
    } while (performance.now() < deadline);
    throw new Error(message + ' at ' + __studio.frame);
  };
  const pixel = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  const seek = async (frame, move = at => player.seekTo(at)) => {
    const shot = Math.floor(frame / 15);
    const start = performance.now();
    move(frame);
    await wait(() => __studio.frame === frame && document.querySelector('.player-wrap [data-text-id="t' + shot + '"]'),
      'Missing playhead or caption for ' + frame);
    const ms = performance.now() - start;
    const color = shot % 2 ? 'blue' : 'red';
    await wait(() => {
      const video = [...document.querySelectorAll('.player-wrap video')].findLast(v =>
        v.readyState >= 2 && v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
      if (!video?.currentSrc.includes(color)) return false;
      pixel.drawImage(video, 0, 0, 1, 1);
      const [red,,blue] = pixel.getImageData(0,0,1,1).data;
      return (shot % 2 ? blue-red : red-blue) > 150;
    }, 'Missing visible ' + color + ' recording');
    return ms;
  };
  for (const frame of [14,15,16,count*15-1,0]) await seek(frame);
  const observed = new Set();
  const gaps = [];
  let previous = performance.now();
  player.play();
  await wait(() => {
    const frame = __studio.frame;
    if (!observed.has(frame)) {
      const time = performance.now();
      gaps.push(time - previous);
      previous = time;
      observed.add(frame);
    }
    return frame >= 90;
  }, 'Playback stalled');
  player.pause();
  const maxFrame = Math.max(...observed);
  const seeks = [];
  for (let i=1; i<=24; i++) seeks.push(await seek(Math.floor(count * (i*17%29) / 29)*15 + i%15));
  const ruler = document.querySelector('.ruler');
  const pps = Number(document.querySelector('.tl-zoom input').value);
  const pad = parseFloat(ruler.style.getPropertyValue('--pad'));
  const move = (frame, type = 'pointermove') => ruler.dispatchEvent(new PointerEvent(type, {
    bubbles:true, button:0, buttons:1, clientX:ruler.getBoundingClientRect().left + pad + frame*pps/30,
  }));
  await seek(0, frame => move(frame, 'pointerdown'));
  const scrubs = [];
  for (const frame of [2,7,13,15,18,26,34,32,27,19,14,6]) scrubs.push(await seek(frame, move));
  window.dispatchEvent(new PointerEvent('pointerup'));
  const id = 'c' + (count-1);
  document.querySelector('[data-clip-id="' + id + '"]').click();
  await wait(() => __studio.selection?.id === id && __studio.frame === (count-1)*15 && document.querySelector('.clip.sel[data-clip-id="' + id + '"]'), 'Wrong selection');
  await wait(() => {
    const last = document.querySelector('.clip.sel');
    const rect = last.getBoundingClientRect();
    const viewport = last.closest('.tl-scroll').getBoundingClientRect();
    return rect.left < viewport.right && rect.right > viewport.left && last.querySelector('.clip-name').offsetHeight > 0;
  }, 'Last shot did not appear after seeking');
  if (JSON.stringify(__studio.edit) !== initial || __studio.dirty) throw new Error('Preview changed saved timing');
  const percentile = (list, p) => +list.sort((a,b) => a-b)[Math.ceil(list.length*p)-1].toFixed(1);
  return {shots:count, frames:observed.size, elapsedFrames:maxFrame+1, gapP95:percentile(gaps,.95),
    seekMedian:percentile(seeks,.5), seekP95:percentile(seeks,.95), scrubMedian:percentile(scrubs,.5)};
}

async function checkSelection() {
  const click = id => {
    document.querySelector('[data-lane-id="' + id + '"]').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    window.dispatchEvent(new PointerEvent('pointerup'));
  };
  const until = async test => {
    const end = performance.now() + 3000;
    while (!test()) {
      if (performance.now() > end) throw new Error('Selection did not follow the playhead');
      await new Promise(requestAnimationFrame);
    }
  };
  __studio.player.seekTo(41);
  await until(() => __studio.frame === 41);
  click('t2');
  await until(() => __studio.selection?.id === 't2');
  if (__studio.frame !== 41) throw new Error('Selecting the active caption moved the playhead');
  click('t0');
  await until(() => __studio.selection?.id === 't0' && __studio.frame < 15);
}

for (const count of counts) {
  const page = await launch({width:1440, height:900});
  try {
    await page.send('Fetch.enable', {patterns:[{urlPattern:'http*'}]});
    page.on('Fetch.requestPaused', ({requestId,request}) => {
      const media = recordings.get(new URL(request.url).pathname.split('/').at(-1));
      void page.send('Fetch.fulfillRequest', {requestId, responseCode:200,
        responseHeaders:[{name:'Content-Type', value:media ? 'video/webm' : 'text/html'}],
        body:media ?? Buffer.from('<!doctype html><div id="root"></div>').toString('base64')}).catch(() => {});
    });
    await page.goto(origin);
    for (const {path, text} of outputFiles) {
      await page.evaluate(path.endsWith('.css')
        ? 'document.head.appendChild(document.createElement("style")).textContent = ' + JSON.stringify(text) + '; void 0' : text);
    }
    await page.evaluate('start(' + count + ',' + ready + ')');
    await page.waitFor('!!window.__studio?.player && document.querySelector(".player-wrap video")?.readyState >= 2');
    if (ready) await page.waitFor('document.querySelectorAll(".clip .tm-tiles").length === ' + count +
      ' && document.querySelectorAll(".clip .tm-bars").length === ' + count);
    const heap = async () => {
      await page.send('HeapProfiler.collectGarbage');
      return +((await page.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(1);
    };
    const initialMiB = await heap();
    if (process.env.CUE_PROFILE) {
      await page.send('Profiler.enable');
      await page.send('Profiler.start');
    }
    const result = await page.evaluate('(' + measure + ')(' + count + ')');
    if (process.env.CUE_PROFILE) {
      const {profile:{nodes}} = await page.send('Profiler.stop');
      const hits = new Map();
      for (const {callFrame:{functionName}, hitCount} of nodes) {
        if (!functionName || functionName === '(idle)') continue;
        hits.set(functionName, (hits.get(functionName) ?? 0) + hitCount);
      }
      console.error('CPU samples', JSON.stringify([...hits].sort((a,b) => b[1]-a[1]).slice(0,20)));
    }
    const finalMiB = await heap();
    await page.evaluate('(' + checkSelection + ')()');
    assert.deepEqual(page.errors, []);
    console.log(JSON.stringify({...result,initialMiB,finalMiB,ready}));
  } catch (error) {
    console.error(page.errors.slice(0,3));
    throw error;
  } finally {
    await page.close();
  }
}
