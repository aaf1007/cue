// Exercise the shipped CSS and JS chunks, local store, desktop proxy and engine without a visible Mac window.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {editorURL, proxyRequest} from '../desktop/proxy.ts';
import {launch} from './cdp.mjs';
import {desktopControls, makeCueRoot, pressText, stageCue} from './desktop-test.mjs';
import {startFixtureBackend} from './desktopServerFixture.mjs';

async function check() {
  const backend = await startFixtureBackend();
  const page = desktopControls(await launch({width:1190, height:760}));
  const origin = 'https://editor.invalid/';
  const errors = [];
  const click = text => pressText(page,'button',text);
  const wait = text => page.waitFor('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  const file = path.resolve('report.csv');
  await writeFile(file, 'Video link,Title,Views,Likes\nhttps://www.tiktok.com/@sample/video/7456201827401361678,Cloud study,753,81');
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:'localStorage.setItem("cue.welcome.done","true")'});
    await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
    page.on('Fetch.requestPaused', async ({requestId,request}) => {
      try {
        assert.ok(request.url.startsWith(origin),'Unexpected external request');
        const url = request.url.slice(origin.length);
        if (url === 'api/events' || url === 'favicon.ico') {
          await page.send('Fetch.fulfillRequest',{requestId,responseCode:204});
          return;
        }
        assert.notEqual(url,'api/desktop/insights');
        assert.ok(!url.startsWith('api/desktop/requests'),'Analytics must not dispatch an AI request');
        assert.doesNotMatch(request.postData ?? '',/Cloud study|7456201827401361678/);
        const headers = new Headers(request.headers);
        if (headers.has('origin')) headers.set('origin','cue://app');
        const response = await proxyRequest(new Request(editorURL + url, {
          headers,method:request.method, body:request.postData,
        }),backend);
        if (!response.ok) errors.push(request.method + ' /' + url + ' ' + response.status);
        await page.send('Fetch.fulfillRequest',{requestId,responseCode:response.status,
          responseHeaders:Array.from(response.headers,([name,value]) => ({name,value})),
          body:Buffer.from(await response.arrayBuffer()).toString('base64')});
      } catch (cause) {
        errors.push(String(cause));
        await page.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}).catch(() => {});
      }
    });
    await page.goto(origin);
    await click('Insights');
    await click('Import report');
    await click('TikTok');
    await page.choose('.report-drop',file);
    await wait('Cloud study');
    await click('Save report');
    await wait('Median per video');
    await page.goto(origin);
    await click('Insights');
    await wait('Cloud study');
    assert.equal(await page.evaluate('document.querySelector(".cue-post dd").textContent'),'753');
    await page.press('.cue-coach summary');
    await wait('three other posts');
    assert.equal(await page.evaluate('!!document.querySelector(".cue-coach figure")'),false);
    await click('Skills');
    await click('Browse starter skills');
    await page.press('[data-focus="starter/chapter-labels"]');
    await click('Run local sample');
    await wait('Edit sample label');
    await page.waitFor('document.querySelector("[data-motion-scene=sample]")?.textContent.includes("Capture")');
    await click('Review installation');
    await wait('Include engine');
    await page.press('dialog footer input[type=checkbox]');
    await click('Include engine');
    await wait('is installed and on');
    await page.press('[data-focus="chapter-labels"]');
    await click('Keep guides only…');
    await click('Keep guides only');
    await wait('Removed the engine');
    await page.key('Escape');
    await click('Forget report…');
    await click('Forget report');
    await wait('Explore sample');
    await click('Explore sample');
    await wait('How I pack my camera bag');
    await pressText(page,'.insights-rank li span','How I pack my camera bag');
    await page.press('.cue-coach summary');
    await wait('Median of 5 others');
    const coach='document.querySelector(".cue-coach")';
    const numbers=()=>page.evaluate('[...document.querySelectorAll(".cue-coach figure strong")].map(el=>el.textContent)');
    assert.notEqual(await page.evaluate('getComputedStyle('+coach+'.querySelector("select")).backgroundImage'),'none');
    assert.deepEqual(await numbers(),['12.2','5.0']);
    assert.match(await page.evaluate(coach+'.innerText'),/116 shares.*9,530 views/);
    await writeFile('coach.png',await page.screenshot());
    await page.press('.insights-rank input');
    await page.type('camera bag');
    await page.waitFor('document.querySelectorAll(".insights-rank li").length===1');
    await wait('1 of 6 videos');
    assert.deepEqual(await numbers(),['12.2','5.0']);
    await page.evaluate('const field='+coach+'.querySelector("select");field.value="completion";field.dispatchEvent(new Event("change",{bubbles:true}))');
    await wait('65%');
    assert.deepEqual(await numbers(),['65%','57%']);
    await page.evaluate('document.documentElement.dataset.theme="dark"');
    await page.viewport(870,700);
    await page.waitFor(coach+'.clientWidth>0');
    assert.ok(await page.evaluate(coach+'.scrollWidth<='+coach+'.clientWidth+1'));
    await writeFile('narrow.png',await page.screenshot());
    await click('Exit sample');
    assert.deepEqual(errors,[]);
    assert.deepEqual(page.errors,[]);
    await writeFile('verified','ok');
  } catch (error) {
    console.error(errors, page.errors, await page.evaluate('document.body.innerText.slice(-480)'));
    throw error;
  } finally {
    await page.close();
  }
}

if (process.argv[2] === '--worker') {
  try {
    await check();
    process.parentPort.emit('message',{data:'shutdown'});
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else {
  const root = await makeCueRoot();
  try {
    const app = process.argv.includes('--staged') ? await stageCue(root)
      : path.resolve('dist/Cue-darwin-arm64/Cue.app/Contents/Resources/app');
    execFileSync(process.execPath,[import.meta.filename,'--worker'],{
      cwd:root,stdio:['ignore','inherit','inherit'],timeout:120000,
      env:{CUE_DESKTOP_ROOT:app, CUE_TEST_ROOT:root, STUDIO_REPO:root, STUDIO_STATE:path.join(root,'state'),
        STUDIO_CHROME:path.join(app,'browser/chrome-headless-shell'), HOME:root, TMPDIR:root, LANG:'en_US.UTF-8',
        PATH:path.join(app,'tools') + ':/usr/bin:/bin'},
    });
    assert.equal(await readFile(path.join(root,'verified'),'utf8'),'ok');
    if (process.argv.includes('--screenshots')) {
      const folder=await mkdtemp(path.join(tmpdir(),'cue-coach-'));
      for (const image of ['coach.png','narrow.png']) await writeFile(path.join(folder,image),await readFile(path.join(root,image)));
      console.log('Screenshots',folder);
    }
    console.log('Creator reports, reload, local coach, demo, reviewed install, renderer removal and deletion passed.');
  } finally {
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
}
