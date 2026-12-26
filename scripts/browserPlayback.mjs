// Run the browser editor against a private copy of the same numbered cut.
// Only the production client files come from the driver. Studio serves its
// normal APIs, byte ranges and events over loopback.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdir, readFile, readdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {launch} from './cdp.mjs';

const name = 'counter';

export async function copyBrowserCut({root,projectId,videoId}) {
  assert.equal(await readFile(path.join(root,'.cue-test-root'),'utf8'),'isolated\n');
  const library = path.join(root,'browser');
  const target = path.join(library,'videos',name);
  await mkdir(target,{recursive:true});
  for (const [owner,file] of [[projectId,'raw/Counter.mp4'],[projectId,'proxies/Counter.mp4'],[videoId,'edit.json']]) {
    await cp(path.join(root,'videos',owner,file),path.join(target,file),{preserveTimestamps:true,force:false,errorOnExist:true});
  }
  return library;
}

async function serveClient(page, url) {
  const ui = path.resolve('dist/desktop/ui');
  const files = new Map([[url + '/', {file:'index.html',type:'text/html'}]]);
  const types = {'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
  for (const item of await readdir(path.join(ui,'assets'))) {
    const type = types[path.extname(item)];
    if (type) files.set(url + '/assets/' + item,{file:'assets/' + item,type});
  }
  page.on('Fetch.requestPaused',({requestId,request})=>{
    const asset = files.get(request.url);
    if (!asset) return void page.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    void readFile(path.join(ui,asset.file)).then(bytes=>page.send('Fetch.fulfillRequest',{
      requestId, responseCode:200, body:bytes.toString('base64'),
      responseHeaders:[{name:'Content-Type', value:asset.type}],
    })).catch(error=>page.errors.push(String(error)));
  });
  await page.send('Fetch.enable',{patterns:[{urlPattern:url+'/'},{urlPattern:url+'/assets/*'}]});
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:
    'localStorage.setItem("studio.tab","edit"); localStorage.setItem("studio.project","' + name + '")'});
}

export async function startBrowserCut(library, {width,height,pixelRatio}) {
  const socket = createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port} = socket.address();
  await new Promise(resolve=>socket.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  const start = performance.now();
  const server = spawn(process.execPath,['server/index.ts'],{
    env:{HOME:library, PATH:process.env.PATH, TMPDIR:library, STUDIO_REPO:library, STUDIO_PORT:String(port),
      STUDIO_STATE:path.join(library,'.state'), STUDIO_CHAT_STUB:'1'},
    stdio:['ignore','pipe','inherit'],
  });
  const exit = once(server,'exit');
  const stop = () => server.kill();
  process.once('exit',stop);
  let page;
  const close = async () => {
    try { await page?.close(); }
    finally {
      process.off('exit',stop);
      stop();
      const timer = setTimeout(()=>server.kill('SIGKILL'),5000);
      await exit.finally(()=>clearTimeout(timer));
    }
  };
  try {
    const lines = createInterface({input:server.stdout,signal:AbortSignal.timeout(30000)});
    let ready = false;
    for await (const line of lines) if (line === 'Studio running at ' + url) {ready=true; break;}
    assert.ok(ready, 'The isolated browser server did not start');
    page = await launch({width,height,args:['--force-color-profile=srgb']});
    await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:pixelRatio,mobile:false});
    await serveClient(page,url);
    await page.goto(url+'/');
    await page.waitFor('!!window.__studio?.player && !document.documentElement.dataset.desktop');
    const launchMs = performance.now() - start;
    assert.ok(await page.evaluate('!!document.querySelector(\'script[type=module][src^="/assets/"]\')'));
    return {...page,close,pid:[server.pid,page.proc.pid],launchMs};
  } catch (error) {
    console.error(page?.errors,await page?.evaluate('document.body.innerText.slice(0,240)').catch(()=>null));
    await close();
    throw error;
  }
}
