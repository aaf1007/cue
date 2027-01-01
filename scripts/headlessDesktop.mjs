// Run the shipped UI and its local utility process in a disposable profile.
// No Electron windows, native dialogs, global providers or installed browser.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {access,constants,readFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {launch} from './cdp.mjs';
import {desktopControls,stageCue} from './desktop-test.mjs';
import {startFixtureBackend} from './desktopServerFixture.mjs';

if (process.argv[1] === import.meta.filename && process.send) {
  process.once('disconnect',()=>process.parentPort.emit('message',{data:'shutdown'}));
  process.send(await startFixtureBackend());
}

// Forward only same-origin requests to this one disposable backend. Let
// Chromium stream recording uploads, range reads and live render events.
async function route(page,{requestId,request},origin,token) {
  assert.ok(request.url.startsWith(origin),'Unexpected request outside the test editor');
  const source = new Headers(request.headers);
  assert.ok(!source.has('origin') || source.get('origin')===new URL(origin).origin);
  const headers = [{name:'authorization',value:'Bearer '+token}];
  for (const name of ['content-type','range','if-range','x-base-hash']) {
    if (source.has(name)) headers.push({name,value:source.get(name)});
  }
  await page.send('Fetch.continueRequest',{requestId,headers});
}

export async function startHeadless({root,staged,app}) {
  assert.equal(await realpath(root),root);
  assert.equal(await readFile(path.join(root,'.cue-test-root'),'utf8'),'isolated\n');
  const kit = staged ? await stageCue(root) : path.resolve(app,'Contents/Resources/app');
  const executable = path.join(kit,'browser/chrome-headless-shell');
  assert.equal(await realpath(executable),executable);
  await access(executable,constants.X_OK);
  const worker = fork(import.meta.filename,[],{cwd:root,env:{
    CUE_DESKTOP_ROOT:kit,CUE_TEST_ROOT:root,STUDIO_REPO:root,STUDIO_STATE:path.join(root,'userData','state'),
    HOME:root,TMPDIR:root,LANG:'en_US.UTF-8',PATH:path.join(kit,'tools')+':/usr/bin:/bin',
  }});
  const exited = once(worker,'exit');
  let page;
  const close = async()=>{
    try {
      if (page) await page.close();
    } finally {
      if (worker.connected) worker.disconnect();
      const timer = setTimeout(()=>worker.kill(),6000);
      try {assert.deepEqual(await exited,[0,null]);} finally {clearTimeout(timer);}
    }
  };
  try {
    const [backend] = await Promise.race([
      once(worker,'message',{signal:AbortSignal.timeout(60000)}),
      exited.then(()=>{throw Error('Desktop fixture stopped during startup');}),
    ]);
    const origin = 'http://127.0.0.1:'+backend.port+'/';
    page = desktopControls(await launch({executable}));
    const cancelled = new Set();
    await page.send('Network.enable');
    page.on('Network.loadingFailed',event=>{
      if (event.canceled) cancelled.add(event.requestId);
    });
    await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
    page.on('Fetch.requestPaused',event=>void route(page,event,origin,backend.token).catch(error=>{
      // A seek or a discarded preview can cancel a response before the
      // interception command arrives. Only ignore confirmed cancellations.
      if (cancelled.has(event.networkId) && error.message==='Fetch.continueRequest: Invalid InterceptionId.') return;
      page.errors.push(event.resourceType+' '+event.networkId+' '+String(error));
      void page.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'}).catch(()=>{});
    }));
    const state = path.join(root,'browser-storage.json');
    const saved = await readFile(state,'utf8').catch(error=>{
      if (error.code!=='ENOENT') throw error;
      return '{}';
    });
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:
      'Object.assign(localStorage,'+JSON.stringify(JSON.parse(saved))+');'});
    await page.goto(origin);
    await page.waitFor('document.documentElement.dataset.desktop === "mac" && document.querySelector("#root button") !== null');
    if (await page.evaluate('!!document.querySelector(".cue-welcome[open]")')) await page.press('.welcome-skip');
    let done=false;
    return {...page,fixtureOrigin:origin,async close(){
      if (done) return;
      done=true;
      try {
        await writeFile(state,await page.evaluate('JSON.stringify(localStorage)'));
      } finally {await close();}
    }};
  } catch (error) {
    await close();
    throw error;
  }
}
