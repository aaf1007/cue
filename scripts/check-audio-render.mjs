// Encode a short test cut with a constant input tone. Assert the gain and ramps on
// the decoded MP4, independent of the React waveform or the audio math it uses.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-audio-render.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {emptyEdit} from '../shared/types.ts';
import {launch} from './cdp.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const base = 'http://' + HOST + ':' + PORT;
const project = 'zz-audio-' + randomUUID().slice(0, 8);
const folder = path.join(VIDEOS, project);
const api = base + '/api/project/' + project;
const file = path.join(folder, 'raw', 'tone.mp4');
const timeout = AbortSignal.timeout(180000);
const doc = {
  ...emptyEdit(),
  notes: project,
  texts: [],
  clips: [
    {id:'normal',src:'raw/tone.mp4',in:0,out:1},
    {id:'half',src:'raw/tone.mp4',in:0,out:1,volume:0.5},
    {id:'up',src:'raw/tone.mp4',in:0,out:1,volume:1.5},
    {id:'silent',src:'raw/tone.mp4',in:0,out:1,muted:true},
    {id:'ramps',src:'raw/tone.mp4',in:0,out:3,fadeIn:1,fadeOut:1},
  ],
};
async function render() {
  const url = api + '/render';
  const status = () => fetch(url, {signal: timeout}).then(r => r.json());
  const stale = await fetch(url, {method: 'POST', headers: {'X-Base-Hash': 'stale'}, signal: timeout});
  assert.equal(stale.status, 409);
  const unsupported = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({format:'unsupported'}), signal:timeout});
  assert.equal(unsupported.status,400);
  assert.equal(await status(), null);
  const page = await launch({width: 390, height: 844});
  const center = async selector => {
    const point = await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect(), x = r.x + r.width/2, y = r.y + r.height/2;
      return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()`);
    assert.ok(point, selector + ' is covered');
    return point;
  };
  const click = async selector => {
    const {x, y} = await center(selector);
    await page.click(x, y);
  };
  try {
    await page.goto(base + '/api/projects');
    await page.evaluate(`localStorage.setItem('studio.tab','edit'); localStorage.setItem('studio.project',${JSON.stringify(project)})`);
    await page.goto(base);
    await page.waitFor('window.__studio?.edit?.clips.length === 5 && !!document.querySelector("[data-render]")');
    // Cancel with the real button during preparation. A stale id must not stop this export, and no partial file may remain.
    const leftovers = () => !fs.existsSync(path.join(folder, 'out')) ||
      fs.readdirSync(path.join(folder, 'out')).every(f => !/\.(mp4|mov)$/.test(f) && !f.startsWith('.render-'));
    await click('[data-render]');
    await page.waitFor('!!document.querySelector(".render.bundling, .render.rendering")');
    const first = await status();
    const stale = await fetch(url + '/' + encodeURIComponent(randomUUID()) + '/cancel', {method: 'POST', signal: timeout}).then(r => r.json());
    assert.equal(stale.accepted, false);
    assert.equal((await status()).id, first.id);
    await page.waitFor('!!document.querySelector(".render-cancel") && !document.querySelector(".render-cancel").disabled');
    await click('.render-cancel');
    await page.waitFor('!!document.querySelector(".render.cancelled")', {timeout: 180000});
    const cancelled = await status();
    assert.equal(cancelled.id, first.id);
    assert.equal(cancelled.stage, 'cancelled');
    assert.ok(leftovers(), 'a cancelled export left output behind');
    await click('.render-close');
    await page.waitFor('!document.querySelector(".render")');
    await click('[data-render]');
    await page.waitFor('!!document.querySelector(".render.bundling, .render.rendering")');
    const job = await status();
    const duplicate = await fetch(url, {method: 'POST', signal: timeout}).then(r => r.json());
    assert.equal(duplicate.started, false);
    assert.equal(duplicate.status.id, job.id);
    await page.goto(base);
    await page.waitFor('!!document.querySelector(".render progress") && !document.querySelector("[data-render]:enabled")');
    await center('.pp-trigger');
    // Another window changes the cut mid-export. The MP4 below must still contain all 210 frames.
    const change = await fetch(api + '/edit', {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, signal: timeout,
      body: JSON.stringify({...doc, clips: doc.clips.slice(0, 1)}),
    });
    assert.ok(change.ok);
    await page.waitFor('window.__studio?.edit?.clips.length === 1');
    await page.waitFor('!!document.querySelector(".render.done a, .render.error")', {timeout: 180000});
    const finished = await status();
    assert.equal(finished.id, job.id);
    assert.equal(finished.stage, 'done', finished.error);
    await page.goto(base);
    await page.waitFor('!!document.querySelector(".render.done a")');
    await center('.render.done a');
    await center('.render.done a[download]');
    const href = await page.evaluate('document.querySelector(".render.done a").href');
    assert.equal(href, base + '/media/' + project + '/' + finished.out);
    const sample = await fetch(href, {headers: {Range: 'bytes=0-15'}, signal: timeout});
    assert.equal(sample.status, 206);
    assert.equal(Buffer.from(await sample.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
    assert.deepEqual(fs.readdirSync(path.join(folder, 'out')), [path.basename(finished.out)]);
    await click('.pp-trigger');
    await page.waitFor('!!document.querySelector(".pp-panel")');
    await page.key('Escape');
    await click('.render-close');
    await page.waitFor('!document.querySelector(".render")');
    // Export → Past exports: the finished MP4 is the one linked for download, with readable video metadata.
    await page.goto(base);
    await page.waitFor('window.__studio?.edit?.clips.length === 1 && !!document.querySelector(".export-more")');
    await click('.export-more');
    await click('.exports-trigger');
    await page.waitFor('!!document.querySelector(".exports-view .exports-download")');
    await page.waitFor('(() => {const v = document.querySelector(".exports-view video"); return !!v && v.readyState >= 1 && !v.error;})()', {timeout: 60000});
    const shown = await page.evaluate(`(() => {
      const a = document.querySelector('.exports-view .exports-download');
      const v = document.querySelector('.exports-view video');
      return {href: a.href, download: a.getAttribute('download'), src: v.currentSrc, picked: document.querySelector('.exports-view [aria-pressed="true"] span')?.textContent, width: v.videoWidth, error: v.error?.code ?? null};
    })()`);
    assert.equal(shown.href, base + '/media/' + project + '/' + finished.out);
    assert.equal(shown.src, shown.href);
    assert.equal(shown.download, path.basename(finished.out));
    assert.equal(shown.picked, path.basename(finished.out));
    assert.equal(shown.error, null);
    assert.ok(shown.width > 0);
    await center('.exports-view .exports-download');
    await page.key('Escape');
    await page.waitFor('!document.querySelector(".exports-view") && !document.querySelector("dialog[open]")');
    assert.equal(await page.evaluate('window.__studio.edit.clips.length'), 1);
    assert.deepEqual(fs.readdirSync(path.join(folder, 'out')), [path.basename(finished.out)]);
    // The latest edit is shorter. Exercise the MOV action on that revision.
    await click('.export-more');
    await page.waitFor('!!document.querySelector(".mov-export")');
    await click('.mov-export');
    await page.waitFor('!!document.querySelector(".render.done a, .render.error")',{timeout: 180000});
    const mov = await status();
    assert.equal(mov.stage,'done',mov.error);
    assert.equal(mov.format,'mov');
    assert.match(mov.out,/^out\/[^/]+\.mov$/);
    assert.equal(await page.evaluate('document.querySelector(".render.done a").textContent'),'Open MOV');
    assert.equal(await page.evaluate('document.querySelector(".render.done a[download]").download'),path.basename(mov.out));
    const quicktime = await fetch(base+'/media/'+project+'/'+mov.out,{headers:{Range:'bytes=0-15'},signal:timeout});
    assert.equal(quicktime.status,206);
    assert.match(quicktime.headers.get('content-type'),/^video\/quicktime/);
    assert.equal(Buffer.from(await quicktime.arrayBuffer()).toString('ascii',8,12),'qt  ');
    const {streams} = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,nb_frames',
      '-of','json',path.join(folder,mov.out)]));
    assert.equal(Number(streams.find(s=>s.codec_name==='h264')?.nb_frames),30);
    assert.ok(streams.some(s=>s.codec_name==='aac'));
    const recent = await fetch(api+'/exports',{signal:timeout}).then(r=>r.json());
    assert.deepEqual(recent.exports.map(s=>s.file),[mov.out,finished.out]);
    assert.deepEqual(page.errors, []);
    console.log('QuickTime MOV exported the new 30-frame cut with AAC and a seekable download.');
    console.log('One export survived reloads, a duplicate request and a later cut. The picker and MP4 links work at 390 px.');
    return path.join(folder, finished.out);
  } finally {
    await page.close();
  }
}

fs.mkdirSync(folder);
try {
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(path.join(folder, 'edit.json'), JSON.stringify(doc));
  assert.equal((await fetch(api, {signal: timeout}).then(r => r.json())).edit.notes, project, 'Sandbox mismatch');
  execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=c=0x247abc:size=270x480:rate=30',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','3.5','-c:v','libx264','-c:a','aac',file]);
  const out = await render();
  const info = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,nb_frames','-of','json',out]));
  const video = info.streams.find(s=>s.codec_name==='h264');
  assert.deepEqual([video?.width,video?.height,Number(video?.nb_frames)],[1080,1920,210]);
  assert.ok(info.streams.some(s=>s.codec_name==='aac'));
  const samples = execFileSync('ffmpeg',['-nostdin','-v','error','-i',out,'-vn','-ac','1','-ar','24000','-f','f32le','-'], {maxBuffer:4*1024*1024});
  const rms = (t) => {
    const begin = Math.round((t-0.08)*24000);
    const end = Math.round((t+0.08)*24000);
    let sum = 0;
    for (let i=begin;i<end;i++) sum += samples.readFloatLE(i*4)**2;
    return Math.sqrt(sum/(end-begin));
  };
  const normal = rms(0.5);
  assert.ok(normal>0.01);
  const ratios = [0.5,1.5,2.5,3.5,4.2,4.5,5.5,6.5,6.8].map(t=>Number((rms(t)/normal).toFixed(3)));
  console.log('Measured RMS relative to the original shot', ratios);
  const expected = [1,0.5,1.5,0,0.2,0.5,1,0.5,0.2];
  expected.forEach((value,i)=>assert.ok(Math.abs(ratios[i]-value)<(value===0 ? 0.01 : 0.09), 'Expected ' + value + ', got ' + ratios[i] + ' in window ' + i));
  console.log('Export passed · H.264, 1080×1920, 210 frames, AAC, mute, 50% and 150% volume, both fades');
  if (process.argv.includes('--keep')) console.log(out);
} finally {
  if (!process.argv.includes('--keep')) fs.rmSync(folder,{recursive:true,force:true});
}
