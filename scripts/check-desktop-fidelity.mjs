// Run after build:desktop, or pass --packaged after package:desktop.
// Complements verify-desktop's numbered cuts, audio and custom motion checks.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {STYLE_NAMES} from '../shared/types.ts';
import {makeCueRoot, stageCue, startCue} from './desktop-test.mjs';
import {checkScene, compareScene, compareText} from './desktopFidelity.ts';

const staged = !process.argv.includes('--packaged');
const root = await makeCueRoot();
const source = 'raw/Matrix.mp4';
const binary = name => path.resolve('node_modules/@seankit', name + '-darwin-arm64/bin', name);
const ffmpeg = args => execFileSync(binary('ffmpeg'), ['-nostdin', '-v', 'error', ...args],
  {timeout:60000, killSignal:'SIGKILL', maxBuffer:48 * 1024 ** 2});
const launch = () => startCue({root, staged});

// Cue styles, in the order of STYLE_NAMES. The checks deliberately do not
// derive either face from the composition that is being tested.
const faces = {
  bold: ['Inter', 'Montserrat'], clean: ['Inter', 'Inter'], serif: ['Instrument Serif', 'Instrument Serif'],
  typewriter: ['Special Elite', 'Courier Prime'], pixel: ['Silkscreen', 'Pixelify Sans'], handwritten: ['Caveat', 'Caveat'],
};

function makeSource() {
  const file = path.join(root, path.basename(source));
  const inputs = ['0xc03040', '0x20a060', 'black', 'black'].flatMap(color =>
    ['-f', 'lavfi', '-i', 'color=c=' + color + ':s=270x480:r=30:d=1']);
  ffmpeg([...inputs, '-filter_complex',
    "[3:v]geq=lum='16+219*mod(floor(X/5)+floor(Y/5),2)':cb=128:cr=128[grid];" +
    "[0:v][1:v][2:v][grid]concat=n=4:v=1:a=0[out]", '-map', '[out]',
    '-c:v', 'libx264', '-crf', '10', '-g', '10', '-pix_fmt', 'yuv420p', file]);
  return file;
}

// Use the packaged cache key on the imported copy. A moving white oval
// replaces segmentation only. Both players still load the real matte MP4.
async function installMatte(projectId) {
  Object.assign(process.env, {STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state'),
    CUE_DESKTOP_ROOT: root, CUE_PREBUILT_TOOLS: '1'});
  const {matteName} = await import('../server/mattes.ts');
  const {setDesktopMediaOwners} = await import('../server/paths.ts');
  setDesktopMediaOwners(new Map([[projectId, projectId]]));
  const {stem} = await matteName(projectId, source, source);
  const directory = path.join(root, 'videos', projectId, 'mattes');
  await mkdir(directory, {recursive:true});
  ffmpeg(['-f', 'lavfi', '-i', 'color=black:s=270x480:r=30:d=4',
    '-vf', "geq=lum='16+219*lt(hypot((X-69-12*N)/46,(Y-240)/146),1)':cb=128:cr=128",
    '-c:v', 'libx264', '-crf', '8', '-g', '10', path.join(directory, stem + '.mp4')]);
  return 'mattes/' + stem + '.mp4';
}

const shot = (id, start, count, fields) => ({id, src:source, in:start/30, out:(start+count)/30, ...fields});
const edit = {version:2, width:1080, height:1920, fps:30};
const fixed = {clip:'type', enter:'none', exit:'none'};
const styles = STYLE_NAMES.map(style => ({
  name:style, frames:[3,4], count:8,
  edit:{...edit, style, clips:[shot('type',60,8)], texts:[
    {...fixed, kind:'title', id:'title', text:'Day\nTwo', x:.5, y:.09, align:'center', w:.9},
    {...fixed, kind:'label', id:'label', text:'At the lake', y:.40, scale:1.3},
    {...fixed, kind:'caption', id:'words', text:'Moon Noon', y:.56, w:.38, scale:2.3,
      highlight:'#00ffff', follow:{type:'highlight', at:[0,4/30]}},
  ]},
}));

const scenes = {
  name:'effects', frames:[5,6,7,8,11,13,14,17,21,25,29,34,38,39,44,45], count:48,
  edit:{...edit, style:'clean', texts:[], clips:[
    shot('red',0,6), shot('green',30,6,{transition:{type:'dissolve', dur:5/30}}),
    shot('wipe',0,6,{transition:{type:'wipe-left', dur:5/30}}),
    shot('mono',0,6,{effects:{look:{type:'mono'}, over:[{type:'bars'}]}}),
    shot('subject',0,12,{backdrop:{type:'color', color:'#1844d4'}}),
    shot('secret',90,12,{blur:[{x:.25, y:.25, w:.5, h:.5, from:93/30, to:99/30}]}),
  ]},
};

async function createVideo(page) {
  assert.deepEqual(await page.evaluate('fetch("/api/projects").then(r=>r.json())'), []);
  assert.equal(await page.evaluate('fetch("/api/desktop/storage").then(r=>r.json()).then(s=>s.location)'), root);
  const formats = await page.evaluate('[...document.querySelectorAll("select[aria-label=Format] option")].map(o=>o.value)');
  assert.deepEqual(formats, ['portrait','landscape','square','feed','classic','wide','landscape4k','portrait4k','custom']);
  await page.choose('.nv-add', makeSource());
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Matrix.mp4")');
  await page.press('.nv-manual');
  await page.waitFor('window.__studio?.edit && document.querySelector("[data-view=timeline]") != null');
  const {videos} = await page.evaluate('fetch("/api/desktop/library").then(r=>r.json())');
  assert.equal(videos.length, 1);
  const [{id, projectId}] = videos;
  const endpoint = '/api/project/' + id;
  const matte = await installMatte(projectId);
  const project = await page.evaluate(`fetch('${endpoint}').then(r=>r.json())`);
  assert.equal(project.media[0]?.matte, matte, 'Cue must resolve the controlled matte before any edit');
  return {endpoint, folder:path.join(root, 'videos', id)};
}

async function save(page, endpoint, doc) {
  const response = await page.evaluate(`fetch('${endpoint}/edit',{method:'PUT', headers:{
    'Content-Type':'application/json','X-Base-Hash':__studio.savedHash},
    body:JSON.stringify(${JSON.stringify(doc)})}).then(async r=>r.ok?'saved':r.text())`);
  assert.equal(response, 'saved');
  const origin = await page.evaluate('performance.timeOrigin');
  await page.send('Page.reload');
  await page.waitFor('performance.timeOrigin !== ' + origin + ' && !!window.__studio?.edit');
}

async function exportVideo(page, {endpoint, folder}) {
  const status = `fetch('${endpoint}/render').then(r=>r.json())`;
  const prior = await page.evaluate(status);
  await page.press('[data-render]');
  // A cold launch restores the previous completion dialog on the first click.
  const title = await page.waitFor('document.querySelector("dialog.cue-export")?.ariaLabel');
  if (title === 'Export complete') {
    await page.waitFor('!!document.querySelector("dialog .cue-export-file")');
    await page.press('dialog .cue-export-files > .cue-export-actions .cue-primary');
  }
  await page.press('[data-confirm-export]');
  const result = await page.waitFor(`(async()=>{
    const job = await ${status};
    return job?.id && job.id !== ${JSON.stringify(prior?.id)} && ['done','error','cancelled'].includes(job.stage) && job;
  })()`, {timeout:120000, interval:250, what:'new export to finish'});
  assert.equal(result.stage, 'done', JSON.stringify(result));
  assert.match(result.out, /^out\/[^/]+\.mp4$/);
  await page.waitFor(`!!document.querySelector('dialog[aria-label="Export complete"] .cue-export-file')`);
  await page.press('dialog[aria-label="Export complete"] [aria-label="Close export"]');
  return path.join(folder, result.out);
}

// Executed in the packaged editor. Measure words individually, excluding
// trailing spaces, and capture only the player at composition resolution.
function measure() {
  const frame = document.querySelector('.player-wrap [data-overlay]').getBoundingClientRect();
  const scale = frame.width / 1080;
  const clip = {x:frame.left, y:frame.top, width:frame.width, height:frame.height, scale:1/(scale*devicePixelRatio)};
  const text = id => document.querySelector('.player-wrap [data-text-id="' + id + '"] [data-text-part=text]');
  const caption = text('words');
  if (!caption) return {clip};
  const fonts = [text('title'), caption].map(el => {
    const {fontFamily, fontWeight, fontStyle} = getComputedStyle(el);
    const family = fontFamily.replaceAll('"','');
    const loaded = [...document.fonts].some(f => f.family.replaceAll('"','') === family && f.weight === fontWeight &&
      f.style === fontStyle && f.status === 'loaded');
    if (!loaded) throw new Error('Missing bundled face ' + family + ' ' + fontWeight + ' ' + fontStyle);
    return family;
  });
  const words = Array.from(caption.querySelectorAll(':scope > span > span'), span => {
    const range = document.createRange();
    range.selectNodeContents(span.firstChild);
    range.setEnd(span.firstChild, span.textContent.trimEnd().length);
    const r = range.getBoundingClientRect();
    return {text:span.textContent.trim(), x:(r.left-frame.left)/scale, y:(r.top-frame.top)/scale,
      width:r.width/scale, height:r.height/scale};
  });
  return {clip, words, fonts};
}

// A wide-gamut Mac can return a Display P3 PNG. Decode its embedded
// profile in Chromium before FFmpeg (which reads the raw RGB values).
async function toSrgb(data) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], {type:'image/png'}));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d', {colorSpace:'srgb'}).drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.toDataURL().split(',')[1];
}

const size = scene => scene ? [270,480] : [1080,1920];
function decode(file, scene) {
  const [width,height] = size(scene);
  const bytes = width * height * 3;
  const rgb = ffmpeg(['-i', file, '-s', width + 'x' + height, '-sws_flags','area', '-pix_fmt','rgb24', '-f','rawvideo','-']);
  assert.equal(rgb.length % bytes, 0, 'partial RGB frame');
  return Array.from({length:rgb.length/bytes}, (_,i) => rgb.subarray(i*bytes,(i+1)*bytes));
}

async function capture(page, test, folder) {
  await page.waitFor('window.__studio?.edit?.clips?.length && !__studio.saving && !__studio.dirty');
  assert.deepEqual(await page.evaluate('__studio.edit'), test.edit);
  assert.deepEqual(JSON.parse(await readFile(path.join(folder, 'edit.json'), 'utf8')), test.edit);
  const images = [];
  for (const frame of test.frames) {
    await page.evaluate(`__studio.player.pause(); __studio.player.seekTo(${frame}); true`);
    await page.waitFor(`__studio.frame === ${frame} && document.querySelector('.player-wrap [data-overlay]') &&
      document.querySelector('.player-wrap video') && [...document.querySelectorAll('.player-wrap video')].every(v=>!v.seeking && v.readyState>=2)`);
    await page.evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
    const {clip, words, fonts} = await page.evaluate(`(${measure})()`);
    if (test !== scenes) {
      assert.deepEqual(fonts, faces[test.name], test.name + ' title and caption fonts');
      assert.deepEqual(words.map(w=>w.text), ['Moon','Noon']);
    }
    const {data} = await page.send('Page.captureScreenshot', {format:'png', clip, captureBeyondViewport:true});
    const png = await page.evaluate(`(${toSrgb})('${data}')`);
    // Use a complete file. With a synchronous image2pipe input the decoder
    // sometimes waited forever for EOF after receiving the full PNG.
    const captureFile = path.join(root,'comparison.png');
    await writeFile(captureFile,Buffer.from(png,'base64'));
    const [pixels] = decode(captureFile, test === scenes);
    images.push({frame, words, pixels});
  }
  assert.deepEqual(page.errors, []);
  return images;
}

function compare(test, before, after, file) {
  const stream = JSON.parse(execFileSync(binary('ffprobe'), ['-v','error','-of','json','-select_streams','v:0',
    '-show_entries','stream=width,height,avg_frame_rate,nb_frames',file])).streams[0];
  assert.deepEqual([stream.width,stream.height,stream.avg_frame_rate,Number(stream.nb_frames)], [1080,1920,'30/1',test.count]);
  const scene = test === scenes;
  const frames = decode(file, scene);
  assert.equal(frames.length, test.count);
  if (scene) for (let f=36; f<48; f++) checkScene(f, frames[f]);
  let worst = 0;
  for (const [index, {frame, words, pixels:preview}] of before.entries()) {
    for (const [where, actual] of [['reopened',after[index].pixels], ['MP4',frames[frame]]]) {
      try {
        if (scene) worst = Math.max(worst, compareScene(frame, preview, actual));
        else compareText({words, active:frame < 4 ? 0 : 1, preview, actual});
      } catch (cause) {
        throw new Error(test.name + ' frame ' + frame + ' preview vs ' + where, {cause});
      }
    }
  }
  if (scene) console.log('ok    Dissolve, wipe, mono, bars, moving matte, timed blur. Worst mean RGB error',worst.toFixed(2));
  else console.log('ok   ', test.name, 'title, label, wrapped caption and highlighted word on frames 3 and 4');
}

let page;
try {
  if (staged) await stageCue(root);
  console.log(staged ? 'Staged build' : 'Packaged app', '· portrait only · controlled synthetic matte');
  assert.deepEqual(Object.keys(faces), STYLE_NAMES);
  page = await launch();
  const video = await createVideo(page);
  for (const test of [...styles, scenes]) {
    await save(page, video.endpoint, test.edit);
    const before = await capture(page, test, video.folder);
    await page.close();
    page = await launch();
    const after = await capture(page, test, video.folder);
    const file = await exportVideo(page, video);
    compare(test, before, after, file);
    assert.deepEqual(page.errors, []);
  }
} catch (error) {
  console.error(page?.errors, await page?.evaluate('document.body.innerText.slice(-450)').catch(()=>null));
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true, force:true, maxRetries:5});
}
