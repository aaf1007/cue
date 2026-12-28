// node scripts/check-desktop-playback.mjs [--smoke] [--4k] [--packaged] [--compare-browser]
// Default: staged, 42 min portrait 1080p. --4k uses 90 s. --smoke uses 12 s and a six-second cut.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {copyBrowserCut, startBrowserCut} from './browserPlayback.mjs';
import {makeCueRoot, stageCue, startCue} from './desktop-test.mjs';
import {installedMiB, RSS_LIMITS, sampleMemory} from './desktopMetrics.ts';
import {decodeMarker, hiddenIntervals, playbackPlan, scoreAudio, scoreClock, scorePlayback, scoreSeeks} from './desktopPlayback.ts';

const {values:{smoke, packaged, '4k':fourK, 'compare-browser':compareBrowser}} = parseArgs({options:{
  smoke:{type:'boolean'}, packaged:{type:'boolean'}, '4k':{type:'boolean'}, 'compare-browser':{type:'boolean'},
}});
const plan = playbackPlan({smoke, fourK});
const root = await makeCueRoot();
const launch = () => startCue({root, staged:!packaged});
const file = path.join(root, 'Counter.mp4');
const seekWindow = 500;
const tool = name => path.resolve('node_modules/@seankit', name + '-darwin-arm64/bin', name);
const ffmpeg = args => execFileSync(tool('ffmpeg'), ['-nostdin','-v','error',...args],
  {env:{HOME:root,TMPDIR:root}, timeout:1800000, killSignal:'SIGKILL'});

function recording() {
  const width = fourK ? 2160 : 1080;
  const size = width + 'x' + width * 16 / 9;
  const cell = width / 20;
  const box = i => 'drawbox=x=' + i*cell + ':y=ih/2-60:w=' + cell + ':h=120:c=white:t=fill';
  const filters = [box(0), box(19)];
  for (let bit=0; bit<17; bit++) filters.push(box(bit+2) + ":enable='mod(floor(n/" + 2**bit + "),2)'");
  filters.push('drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:text=%{n}:fontsize=110:fontcolor=white:x=(w-text_w)/2:y=h/3');
  ffmpeg(['-f','lavfi','-i', 'color=black:s=' + size + ':r=30:d=' + plan.seconds,
    '-f','lavfi','-i',"aevalsrc='if(between(mod(t,1),0.5,0.60),0.2*sin(2*PI*880*t),0)':s=48000:d=" + plan.seconds,
    '-vf',filters.join(','),
    '-c:v','libx264','-preset','veryfast','-threads','4','-crf','25','-maxrate','650k','-bufsize','1300k',
    '-g','60','-c:a','aac','-b:a','64k',file]);
  return inspect(file, width);
}

function inspect(input, width) {
  const {streams} = JSON.parse(execFileSync(tool('ffprobe'), ['-v','error','-of','json','-show_streams',input]));
  const video = streams.find(stream => stream.codec_type === 'video');
  assert.deepEqual([video.width, video.height, video.avg_frame_rate, Number(video.nb_frames)],
    [width, width * 16 / 9, '30/1', plan.seconds * 30]);
  const audio = streams.find(stream => stream.codec_type === 'audio');
  assert.ok(Math.abs(Number(audio.duration) - plan.seconds) < 1/30);
  return {width, height:video.height, frames:Number(video.nb_frames), fps:30, audio:audio.codec_name};
}

async function prepare() {
  const page = await launch();
  try {
    assert.equal(await page.evaluate('fetch("/api/desktop/storage").then(r=>r.json()).then(s=>s.location)'), root);
    assert.deepEqual(await page.evaluate('fetch("/api/projects").then(r=>r.json())'), []);
    await page.choose('.nv-add', file);
    await page.waitFor('document.querySelector(".nv-page").innerText.includes("Counter.mp4")');
    await page.press('.nv-create');
    await page.waitFor('!!window.__studio?.edit', {timeout:120000, what:'import'});
    const {videos:[{id,projectId}]} = await page.evaluate('fetch("/api/desktop/library").then(r=>r.json())');
    await rm(file);
    console.log('Imported. Waiting for Cue to finish its proxy.');
    const media = await page.waitFor(`fetch('/api/desktop/projects/${projectId}/media').then(r=>r.json())
      .then(rows=>rows.find(m=>m.proxy && m.thumb))`, {interval:1000, timeout:1800000, what:'prepared proxy'});
    assert.equal(media.src, 'raw/Counter.mp4');
    assert.equal(media.proxy, 'proxies/Counter.mp4');
    const clips = plan.clips.map(clip => ({...clip,src:media.src}));
    const response = await page.evaluate(`fetch('/api/project/${id}/edit',{method:'PUT',
      headers:{'Content-Type':'application/json','X-Base-Hash':__studio.savedHash},
      body:JSON.stringify({...__studio.edit,clips:${JSON.stringify(clips)}})}).then(async r=>r.ok?'saved':r.text())`);
    assert.equal(response,'saved');
    assert.deepEqual(page.errors, []);
    const proxy = path.join(root, 'videos', projectId, media.proxy);
    const browser = compareBrowser && await copyBrowserCut({root, projectId, videoId:id});
    return {browser, proxy:{...inspect(proxy,720), bytes:(await stat(proxy)).size}};
  } finally {
    await page.close();
  }
}

// Use the actual visible proxy rectangle, with coordinates normalized for Retina and CDP downscaling.
function visibleProxy() {
  const video = [...document.querySelectorAll('.player-wrap video')].find(v =>
    v.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) && v.readyState >= 2 && !v.seeking);
  if (!video || !window.__studio?.player) return;
  const url = new URL(video.currentSrc);
  if (!url.pathname.endsWith('/proxies/Counter.mp4')) return;
  if (document.documentElement.dataset.desktop && url.searchParams.get('view') !== 'cut') return;
  const {x,y,width,height} = video.getBoundingClientRect();
  return {x:x/innerWidth, width:width/innerWidth, center:(y+height/2)/innerHeight};
}

function readPictures(input, rect, format) {
  const crop = 'crop=w=iw*' + rect.width + ':h=4:x=iw*' + rect.x + ':y=ih*' + rect.center + '-2:exact=1';
  const capture = path.join(root,'comparison.' + format);
  writeFileSync(capture,input);
  return ffmpeg(['-f',format,'-threads','2','-i',capture,'-vf',crop + ',scale=20:1:flags=neighbor',
    '-pix_fmt','gray','-f','rawvideo','pipe:1']);
}

async function firstPicture(page, start) {
  const rect = await page.waitFor(`(${visibleProxy})()`, {interval:10,timeout:30000,what:'visible cut proxy'});
  for (let i=0; i<30; i++) {
    const png = await page.screenshot();
    const elapsed = performance.now() - start;
    if (decodeMarker(readPictures(png,rect,'image2pipe')) === plan.frames[0]) return {rect,elapsed};
  }
  throw new Error('No correct initial proxy picture in compositor captures');
}

// Keep the JPEGs in the driver only until each phase finishes. Decode off the measured path.
async function capture(page, rect, exercise) {
  const shots = [];
  const off = page.on('Page.screencastFrame', ({metadata,sessionId,data}) => {
    shots.push({at:metadata.timestamp * 1000, data:Buffer.from(data,'base64')});
    void page.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});
  });
  let result;
  try {
    await page.send('Page.startScreencast',{format:'jpeg',quality:75,maxWidth:960,everyNthFrame:1});
    result = await exercise();
    await sleep(150);
  } finally {
    off();
    await page.send('Page.stopScreencast');
  }
  assert.ok(shots.length, 'No compositor samples');
  const rows = readPictures(Buffer.concat(shots.map(shot=>shot.data)),rect,'mjpeg');
  assert.equal(rows.length, shots.length * 20);
  const samples = shots.map(({at},i) => {
    const row = rows.subarray(i*20,i*20+20);
    return {at, source:decodeMarker(row), black:row.every(value=>value<40)};
  });
  return {samples, result};
}

// A fully covered or minimized window may stop painting while media continues to play.
// Use the same clock as the player. Focus alone doesn't tell us whether the window is visible.
function watchVisibility() {
  const events = window.benchmarkVisibility = [];
  const record = () => events.push({at:performance.timeOrigin + performance.now(), hidden:document.hidden});
  document.addEventListener('visibilitychange', record);
  record();
}

async function interruptions(page, phase, interval) {
  const hidden = hiddenIntervals(await page.evaluate('window.benchmarkVisibility'), interval);
  if (hidden.length) console.warn('Window hidden during ' + phase + '. Repeat with the window visible.', hidden);
  return hidden;
}

async function scrubbing(page, rect) {
  const {samples,result} = await capture(page,rect,async () => {
    const seeks = [];
    for (const target of plan.targets) {
      const at = await page.evaluate(`(() => {
        const start = performance.timeOrigin + performance.now();
        __studio.player.seekTo(${target});
        return start;
      })()`);
      seeks.push({at,target,expected:plan.frames[target]});
      await sleep(seekWindow);
    }
    return seeks;
  });
  const hidden = await interruptions(page, 'seeks', {start:result[0].at, end:result.at(-1).at + seekWindow});
  return {...scoreSeeks(result,samples,seekWindow), hidden};
}

// A passive branch on existing Web Audio gains. No replacement sources, sink or change to volume.
// The player's shared gain survives shot changes, while individual clip gains may disconnect.
function observePlayback() {
  const probes = this.map(node => {
    const meter = node.context.createAnalyser();
    meter.fftSize = 256;
    node.connect(meter);
    return {node, meter, data:new Float32Array(meter.fftSize)};
  });
  let loud = false;
  let tick;
  const player = __studio.player;
  const clock = () => performance.timeOrigin + performance.now();
  const pulses = [];
  const ticks = [];
  const videos = new WeakMap();
  const videoQuality = {refreshes:0, noVisibleVideo:0, noDecodedFrame:0, total:0, dropped:0, unexpectedSource:0};
  const start = clock();
  const watch = () => {
    videoQuality.refreshes++;
    const visible = Array.from(document.querySelectorAll('.player-wrap video')).filter(video =>
      video.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}));
    if (!visible.length) videoQuality.noVisibleVideo++;
    else if (visible.every(video => video.readyState < 2)) videoQuality.noDecodedFrame++;
    for (const video of visible) {
      if (video.currentSrc && !video.currentSrc.includes('/proxies/Counter.mp4?')) videoQuality.unexpectedSource++;
      const current = video.getVideoPlaybackQuality();
      const previous = videos.get(video);
      if (previous) {
        videoQuality.total += Math.max(0,current.totalVideoFrames - previous.totalVideoFrames);
        videoQuality.dropped += Math.max(0,current.droppedVideoFrames - previous.droppedVideoFrames);
      }
      videos.set(video,current);
    }
    let peak = 0;
    for (const {meter,data} of probes) {
      meter.getFloatTimeDomainData(data);
      for (const value of data) peak = Math.max(peak,Math.abs(value));
    }
    const frame = player.getCurrentFrame();
    const at = clock() - start;
    if (ticks.at(-1)?.frame !== frame) ticks.push({at,frame});
    if (peak > .06 && !loud) pulses.push({at,frame});
    loud = peak > .06;
    tick = requestAnimationFrame(watch);
  };
  const ended = () => {
    const end = clock();
    cancelAnimationFrame(tick);
    player.removeEventListener('ended', ended);
    for (const {node,meter} of probes) {
      try { node.disconnect(meter); } catch (error) {
        // Remotion disconnects outgoing clip gains at cuts.
        if (error.name !== 'InvalidAccessError') throw error;
      }
    }
    window.playbackResult = {start,end,pulses,gains:probes.length,videoQuality,ticks};
  };
  window.playbackResult = null;
  player.addEventListener('ended', ended);
  watch();
  player.play();
}

async function play(page) {
  // Limit discovery to the isolated test page. Release both debugger handles before sampling RSS again.
  const group = 'playback';
  try {
    const {result} = await page.send('Runtime.evaluate',{expression:'GainNode.prototype',objectGroup:group});
    const {objects} = await page.send('Runtime.queryObjects',{prototypeObjectId:result.objectId,objectGroup:group});
    const {exceptionDetails} = await page.send('Runtime.callFunctionOn',{
      objectId:objects.objectId, functionDeclaration:String(observePlayback), userGesture:true,
    });
    assert.ok(!exceptionDetails,exceptionDetails?.exception?.description);
  } finally {
    await page.send('Runtime.releaseObjectGroup',{objectGroup:group});
  }
  try {
    return await page.waitFor('window.playbackResult',{interval:200, timeout:smoke ? 20000 : 120000, what:'end of cut'});
  } catch (error) {
    console.error('Playback stopped at',await page.evaluate('__studio.player.getCurrentFrame()'),page.errors);
    throw error;
  }
}

async function playback(page,rect,{screencast}) {
  await page.evaluate('__studio.player.seekTo(0);true');
  await firstPicture(page, performance.now());
  let memory;
  const exercise = async () => {
    const stop = sampleMemory(page.pid);
    try {
      return await play(page);
    } finally {
      memory = stop();
    }
  };
  const {samples,result} = screencast ? await capture(page,rect,exercise) : {samples:[], result:await exercise()};
  const {start,end,pulses,gains,videoQuality,ticks} = result;
  const playerClock = scoreClock(plan.frames.length,ticks,end-start);
  const during = samples.filter(s => s.at >= start && s.at <= end).map(s => ({...s,at:s.at-start}));
  const pictures = screencast ? scorePlayback(plan.frames,during,end-start) : undefined;
  const audio = scoreAudio(plan.frames,pulses,during);
  assert.equal(videoQuality.unexpectedSource,0,'Player switched away from the prepared proxy');
  const hidden = await interruptions(page, screencast ? 'captured playback' : 'uncaptured playback', {start,end});
  return {pictures,playerClock,videoQuality,audio:{...audio,gains,pulses},memory,hidden};
}

async function switches(page) {
  const cycles = [];
  let memory;
  // Changing Agent / timeline alone preserves the mounted editor. A different video tears it down.
  await page.key('n',4);
  await page.press('[aria-label="Video title"]');
  await page.key('a',4,['selectAll']);
  await page.type('Empty');
  await page.press('.nv-create');
  const empty = 'window.__studio?.edit?.clips.length === 0 && !document.querySelector(".player-wrap video")';
  const other = '.cue-recent button.cue-nav-link:not([aria-current])';
  await page.waitFor(empty);
  const stop = sampleMemory(page.pid);
  try {
    for (let i=0; i<(smoke ? 2 : 10); i++) {
      await page.press(other);
      await page.waitFor(`(${visibleProxy})()`);
      await page.press('.cue-video-bar [aria-label="Show tracks"]');
      await page.waitFor('document.querySelector(".timeline")?.offsetWidth > 0');
      await page.press('[aria-label="Back to Agent"]');
      await page.waitFor('document.querySelector(".cue-agent")?.offsetWidth > 0');
      await page.press(other);
      await page.waitFor(empty);
      await sleep(750);
      cycles.push(sampleMemory(page.pid)().peakRssMiB);
    }
  } finally {
    memory = stop();
  }
  return {memory, afterCloseMiB:cycles};
}

async function benchmark(browser) {
  const start = performance.now();
  const page = browser ? await startBrowserCut(browser.library,browser.viewport) : await launch();
  try {
    const {rect,elapsed} = await firstPicture(page,start);
    const first = {windowMs:page.launchMs, proxyPictureMs:elapsed};
    const renderer = await page.evaluate(`({
      agent:navigator.userAgent, script:document.querySelector('script[type=module]')?.getAttribute('src'),
      width:innerWidth, height:innerHeight, pixelRatio:devicePixelRatio,
    })`);
    console.log('Relaunch',first);
    await sleep(750);
    const stop = sampleMemory(page.pid);
    await sleep(1250);
    const idle = stop();
    await page.evaluate(`(${watchVisibility})()`);
    const seeks = await scrubbing(page,rect);
    console.log('Correct within 100 ms:',seeks.correctWithin100ms,'of',seeks.attempts);
    const warm = await playback(page,rect,{screencast:true});
    console.log('Warm playback',warm.pictures,'Audio pulses:',warm.audio.pulses.length);
    const uncaptured = await playback(page,rect,{screencast:false});
    console.log('Player clock without screen capture',uncaptured.playerClock,'Audio pulses:',uncaptured.audio.pulses.length);
    const switching = browser ? undefined : await switches(page);
    assert.deepEqual(page.errors, []);
    return {first,renderer,idle,seeks,warm,uncaptured,switching};
  } finally {
    await page.close();
  }
}

async function report({source,proxy,browser}) {
  const environment = {
    app:packaged ? 'packaged' : 'staged', smoke:!!smoke, started:new Date().toISOString(),
    cpu:os.cpus()[0].model, ramGiB:os.totalmem()/1024**3, darwin:os.release(), startLoad:os.loadavg(),
  };
  const limitations = [
    'Synthetic portrait H.264 CFR with low visual complexity. No phone VFR/HDR or export comparison.',
    ...(browser ? ['Browser Studio runs second. Same client build, proxy, cut, viewport and seek order. Headless Chrome with fresh profile and separate server. OS cache may favor the second run.'] : []),
    'New process reopening a prepared profile. OS caches untouched. First picture includes launch, polling and screenshot receipt.',
    'Seek from player.seekTo to first exact compositor marker. Nearest ranks across all attempts. Null denotes a censored result.',
    'Each hidden interval is in ms from that phase’s start. Scores include these intervals. Repeat interrupted phases before judging visible playback.',
    'Warm playback follows seeks. CDP JPEG sampling adds overhead and may miss paints. Missing IDs and long holds can include capture gaps.',
    'The second playback pass runs without a screencast. The clock counts distinct playhead positions, not pictures shown on screen.',
    'Black rows sample only the marker band. Video quality counters are visible-element deltas between animation frames.',
    'Audio pulses sampled on Web Audio gain branches each animation frame. Output muted. No hardware latency measurement.',
    'Offsets are player frame and last captured picture (up to 100 ms old) minus intended pulse frame. Null means no matching sample.',
    'RSS after each return to the empty video is a snapshot after 750 ms. Growth alone does not establish a leak.', RSS_LIMITS,
  ];
  console.log('Measuring',environment);
  const result = await benchmark();
  environment.endLoad = os.loadavg();
  environment.ended = new Date().toISOString();
  let studio;
  if (browser) {
    console.log('Measuring the same cut in browser Studio');
    const started = new Date().toISOString();
    const startLoad = os.loadavg();
    const comparison = await benchmark({library:browser,viewport:result.renderer});
    studio = {started,startLoad,...comparison,endLoad:os.loadavg(),ended:new Date().toISOString()};
  }
  console.log(JSON.stringify({environment,source,proxy,clips:plan.clips,...result,studio,limitations},null,2));
}

try {
  if (!packaged) await stageCue(root);
  console.log('Generating',plan.seconds,'s of synthetic footage');
  const source = {...recording(), bytes:(await stat(file)).size};
  const {browser,proxy} = await prepare();
  console.log('Prepared isolated fixture in',installedMiB(root),'MiB');
  await report({source,proxy,browser});
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
