// Exercise the shipped CSS and JS chunks, local store, desktop proxy and engine without a visible Mac window.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {editorURL, proxyRequest} from '../desktop/proxy.ts';
import {launch} from './cdp.mjs';
import {desktopControls, makeCueRoot, pressText, stageCue} from './desktop-test.mjs';
import {startFixtureBackend} from './desktopServerFixture.mjs';

async function exportExample(root) {
  const draft = path.join(root,'draft');
  await mkdir(draft);
  await writeFile(path.join(draft,'LICENSE'),'Local fixture for testing');
  await writeFile(path.join(draft,'cue-engine.json'),JSON.stringify({
    id:'picture-pair',api:1,operation:'render-shot',version:'1.0.0',permissions:['pictures'],
    source:'({pictures})=>({background:"#edf1ff",layers:pictures.map((src,i)=>({id:"pic"+i,type:"image",src,x:175+i*280,y:"150+t*60",width:180,height:160}))})',
  }));
  const args = [path.join(import.meta.dirname,'review-skill.ts'),draft,'--publisher','Test Studio','--version','1.0.0'];
  const report = execFileSync(process.execPath,args,{encoding:'utf8'});
  const review = report.match(/^Review ID ([a-f0-9]{64})$/m)?.[1];
  assert.ok(review);
  execFileSync(process.execPath,[...args,'--confirm-rights',review,'--export',path.join(root,'release')]);
}

async function check() {
  const backend = await startFixtureBackend({skillDirectory:path.resolve('release')});
  const page = desktopControls(await launch({width:1190, height:760}));
  const origin = 'https://editor.invalid/';
  const errors = [];
  const trials = [];
  const click = text => pressText(page,'button',text);
  const wait = text => page.waitFor('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  const file = path.resolve('report.csv');
  await writeFile(file, 'Video link,Title,Views,Likes\nhttps://www.tiktok.com/@sample/video/7456201827401361678,Cloud study,753,81');
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:'localStorage.setItem("cue.welcome.done","true")'});
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:
      'Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.reportCopy=text}}})'});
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
        if (url === 'api/desktop/skills/sample') {
          trials.push(JSON.parse(request.postData));
          // Hold the first request in transit so Stop works even on a fast Mac.
          if (trials.length === 1) return;
        }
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
    await page.press('.cue-skill-report summary');
    assert.equal(await page.evaluate('document.querySelector(".cue-skill-report a").href'),'https://github.com/aaf1007/cue/issues/new');
    await click('Copy skill details');
    await wait('Details copied');
    assert.match(await page.evaluate('window.reportCopy'),/^Cue starter · Chapter labels\nRelease 1\.0\.0\nPin [a-f0-9]{64}$/);
    await page.press('.cue-skill-report summary');
    await click('Run local sample');
    await wait('Edit sample label');
    await page.waitFor('document.querySelector("[data-motion-scene=sample]")?.textContent.includes("Capture")');
    await click('Review installation');
    await wait('Include engine');
    assert.deepEqual(trials,[]);
    const sample = 'document.querySelector(".cue-engine-sample")';
    const checkDuration = async () => assert.match(await page.evaluate(sample+'.innerText'),
      /Sample took [\d,]+ ms on this Mac/);
    assert.equal(await page.evaluate(sample+'?.querySelector("pre")?.textContent.includes("First take")'),true);
    await click('Run on sample');
    await wait('Stop sample');
    assert.equal(await page.evaluate('document.querySelector("dialog footer input[type=checkbox]").disabled'),true);
    await click('Stop sample');
    await wait('Sample stopped.');
    assert.doesNotMatch(await page.evaluate(sample+'.innerText'),/Sample took/);
    await click('Cancel');
    await click('Review installation');
    // Stop can also land after a successful response spent the approval
    // but before its body has been read. Hold only this one read.
    await page.evaluate(`{
      const read = Response.prototype.json;
      Response.prototype.json = function() {
        if (!this.url.endsWith('/api/desktop/skills/sample')) return read.call(this);
        Response.prototype.json = read;
        return new Promise((_,reject) => {
          window.abortRead = () => reject(new DOMException('Stopped','AbortError'));
        });
      };
      true;
    }`);
    await click('Run on sample');
    await page.waitFor('typeof window.abortRead === "function"');
    await click('Stop sample');
    await page.evaluate('window.abortRead()');
    await page.waitFor('!document.querySelector("dialog footer input[type=checkbox]").disabled');
    assert.match(await page.evaluate(sample+'.innerText'),/Sample stopped\./);
    await click('Cancel');
    await click('Review installation');
    await click('Run on sample');
    await page.waitFor(sample+'?.querySelector("[data-motion-scene=sample]")?.textContent.includes("First take")');
    assert.equal(trials.length,3);
    await checkDuration();
    assert.equal(new Set(trials.map(t=>t.token)).size,3);
    for (const trial of trials) {
      assert.deepEqual(Object.keys(trial).sort(),['approve','engineDigest','token']);
      assert.equal(trial.approve,true);
    }
    const range = sample+'.querySelector("input[type=range]")';
    await page.press('.cue-engine-sample [aria-label="Play sample"]');
    await page.waitFor(range+'.valueAsNumber > 0');
    await page.press('.cue-engine-sample [aria-label="Pause sample"]');
    await page.evaluate(range+'.focus()');
    await page.key('Home');
    await page.key('ArrowRight');
    await page.waitFor(range+'.value === "1"');
    assert.equal(await page.evaluate('document.querySelector("dialog footer input[type=checkbox]").checked'),false);
    await page.press('dialog footer input[type=checkbox]');
    await click('Include engine');
    await wait('is installed and on');
    await page.press('[data-focus="chapter-labels"]');
    await click('Keep guides only…');
    await click('Keep guides only');
    await wait('Removed the engine');
    await page.key('Escape');
    const library = path.resolve('state/skills.json');
    const entries = JSON.parse(await readFile(library,'utf8'));
    entries[0].current.version = '9'.repeat(64);
    await writeFile(library,JSON.stringify(entries));
    await page.goto(origin);
    await click('Insights');
    await click('Skills');
    await wait('Unavailable');
    assert.equal(await page.evaluate('document.querySelector(".cue-skills [role=switch]").disabled'),true);
    await page.press('[data-focus="chapter-labels"]');
    await wait('no longer in Cue’s catalog');
    await click('Check bundled version');
    await wait('replaces the unavailable copy');
    await page.press('dialog footer input[type=checkbox]');
    await click('Guides only');
    await wait('still off');
    assert.equal(await page.evaluate('document.querySelector(".cue-skills [role=switch]").checked'),false);
    await click('Choose folder…');
    await wait('Identity unverified');
    assert.ok(await page.evaluate('document.querySelector(".cue-skills").innerText.includes("Test Studio")'));
    await click('Run on sample');
    await page.waitFor(sample+'?.querySelectorAll("img").length === 2');
    await page.waitFor('Array.from('+sample+'.querySelectorAll("img")).every(img=>img.naturalWidth>0 && img.src.startsWith("data:image/svg+xml,"))');
    const layer = sample+'.querySelector("[data-motion-layer=pic0]")';
    const first = await page.evaluate(layer+'.getAttribute("transform")');
    await page.evaluate(range+'.focus()');
    await page.key('End');
    await page.waitFor(range+'.value === "59" && '+layer+'.getAttribute("transform") !== '+JSON.stringify(first));
    await page.press('dialog footer input[type=checkbox]');
    await click('Install engine');
    await wait('is installed and on');
    await page.press('[data-focus="picture-pair"]');
    await wait('Test Studio');
    await click('Remove…');
    await click('Remove skill');
    await wait('is removed');
    await click('Browse starter skills');
    await page.press('[aria-label="Search starter skills"]');
    await page.type('timing analyzer');
    await page.press('[data-focus="starter/pacing-check"]');
    await click('Hold');
    await wait('sauce thickening');
    await click('Review installation');
    await wait('Include analyzer');
    await click('Run on sample');
    await wait('Quick flash');
    await wait('Long hold');
    await checkDuration();
    assert.equal(await page.evaluate(sample+'.querySelectorAll(".cue-timing-notes li").length'),2);
    assert.equal(await page.evaluate('document.querySelector("dialog footer input[type=checkbox]").checked'),false);
    await page.press('dialog footer input[type=checkbox]');
    await click('Include analyzer');
    await wait('is installed and on');
    await page.press('[data-focus="pacing-check"]');
    await wait('Skills → Check pacing');
    await click('Remove…');
    await click('Remove skill');
    await wait('is removed');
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
    await exportExample(root);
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
    console.log('Reports, local coach, clipboard fixture, engine trial and cancellation, recovery, exported skills, sample art, pacing and removal passed.');
  } finally {
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
}
