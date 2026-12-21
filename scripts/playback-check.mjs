// Playback across cuts: plays the editor's preview through several cuts and checks that the incoming
// clip is already showing when the cut arrives (no black frame) and that the playhead keeps moving
// (no stall). Two kinds of evidence per cut:
//   - in-page samples on every animation frame: player frame, and whether a visible <video> has a
//     decoded frame (readyState >= 2);
//   - screen frames captured while playing (CDP screencast), saved as JPEGs, with the player's
//     brightness compared against the frames around the cut.
// Usage (Studio running on the sandbox):
//   STUDIO_REPO=<sandbox> node scripts/playback-check.mjs [--port 4318] [project] [cuts]
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch, sleep} from './cdp.mjs';
import {VIDEOS, same} from '../server/paths.ts';

if (same(VIDEOS, path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..', 'videos'))) throw new Error(`${VIDEOS} is the live videos/ folder; point STUDIO_REPO at the sandbox`);

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = Number(portArg >= 0 ? args.splice(portArg, 2)[1] : process.env.STUDIO_PORT || 4318);
if (port === 4317) throw new Error('port 4317 is the live Studio; run the check against the sandbox server');
const project = args[0] || 'diml-v1-clock';
const nCuts = Number(args[1] || 6);
const origin = `http://127.0.0.1:${port}`;
const out = path.join(path.dirname(VIDEOS), 'checks', `playback-${project}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
fs.mkdirSync(out, {recursive: true});

const page = await launch({width: 1440, height: 900});
const shots = [];
let results = [];
try {
  // Set the editor's saved tab and project on a page of the same origin that doesn't run the app.
  await page.goto(`${origin}/api/projects`);
  await page.evaluate(`localStorage.setItem('studio.tab','edit'); localStorage.setItem('studio.project', ${JSON.stringify(project)}); localStorage.setItem('studio.chat','0'); true`);
  await page.goto(origin);
  await page.waitFor('!!(window.__studio && window.__studio.player && document.querySelector(".player-wrap video"))', {timeout: 30000, what: 'the editor and its player'});
  await sleep(1500);
  const info = await page.evaluate(`(() => {
    const e = window.__studio.edit; let s = 0; const cuts = [];
    for (const c of e.clips) { const len = Math.max(1, Math.round(((c.out - c.in) / (c.speed > 0 ? c.speed : 1)) * e.fps)); if (s) cuts.push(s); s += len; }
    const r = document.querySelector('.player-wrap').getBoundingClientRect();
    const p = document.querySelector('.player-wrap video').closest('.player-wrap');
    const box = [...document.querySelectorAll('.player-wrap div')].map((d) => d.getBoundingClientRect()).find((b) => Math.abs(b.width / b.height - e.width / e.height) < 0.01 && b.height > 100);
    return {cuts, fps: e.fps, total: s, box: box ? {x: box.x, y: box.y, width: box.width, height: box.height} : {x: r.x, y: r.y, width: r.width, height: r.height}};
  })()`);
  const step = Math.max(1, Math.floor(info.cuts.length / nCuts));
  const cuts = info.cuts.filter((_, i) => i % step === 0).slice(0, nCuts);
  console.log(`${project}: ${info.cuts.length} cuts, checking ${cuts.length} (frames ${cuts.join(', ')}), player at ${Math.round(info.box.width)}x${Math.round(info.box.height)}`);

  // Screen frames while playing.
  let capturing = false;
  page.on('Page.screencastFrame', (p) => {
    if (capturing) shots.push({t: p.metadata.timestamp * 1000, data: p.data});
    page.send('Page.screencastFrameAck', {sessionId: p.sessionId}).catch(() => {});
  });
  await page.send('Page.startScreencast', {format: 'jpeg', quality: 70, everyNthFrame: 1});
  await page.evaluate(`(() => {
    window.__samples = [];
    const tick = () => {
      const p = window.__studio.player;
      const vids = [...document.querySelectorAll('.player-wrap video')];
      window.__samples.push({
        t: performance.timeOrigin + performance.now(), f: p.getCurrentFrame(), playing: p.isPlaying(),
        v: vids.map((v) => ({rs: v.readyState, shown: v.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})})),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  })()`);

  for (const cut of cuts) {
    await page.evaluate(`(() => { const p = window.__studio.player; p.pause(); p.seekTo(${Math.max(0, cut - 24)}); window.__samples = []; return true; })()`);
    await sleep(1500);
    capturing = true;
    const t0 = Date.now();
    await page.evaluate(`window.__samples = []; window.__studio.player.play(); true`);
    await page.waitFor(`window.__studio.player.getCurrentFrame() >= ${cut + 24}`, {timeout: 6000, what: `playback past frame ${cut + 24}`}).catch(() => {});
    capturing = false;
    await page.evaluate(`window.__studio.player.pause(); true`);
    const samples = await page.evaluate('window.__samples');
    const mine = shots.splice(0, shots.length).filter((s) => s.t >= t0 - 50);

    // Map each screen frame to the player frame shown at that moment.
    const frameAt = (t) => {
      let best = null;
      for (const s of samples) if (s.t <= t + 5) best = s;
      return best?.f ?? -1;
    };
    const near = mine.map((s) => ({...s, f: frameAt(s.t)})).filter((s) => s.f >= cut - 12 && s.f <= cut + 12);
    const lumas = near.map((s, i) => {
      const file = path.join(out, `cut${cut}-${String(i).padStart(2, '0')}-f${s.f}.jpg`);
      fs.writeFileSync(file, Buffer.from(s.data, 'base64'));
      const b = info.box;
      const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=${Math.floor(b.width)}:${Math.floor(b.height)}:${Math.floor(b.x)}:${Math.floor(b.y)},scale=48:-2,format=gray`, '-f', 'rawvideo', '-']);
      let sum = 0;
      for (const x of raw) sum += x;
      return {f: s.f, luma: sum / raw.length, file};
    });
    // A black frame is a frame from the cut on that is much darker than both the last frame of the
    // outgoing clip and the incoming clip once settled, so cutting into dark footage doesn't count.
    const med = (xs) => {
      const s = [...xs].sort((a, b) => a - b);
      return s.length ? s[Math.floor(s.length / 2)] : null;
    };
    const lastOut = lumas.filter((l) => l.f < cut).at(-1)?.luma ?? null;
    const before = med(lumas.filter((l) => l.f >= cut - 8 && l.f <= cut - 2).map((l) => l.luma));
    const after = med(lumas.filter((l) => l.f >= cut + 4 && l.f <= cut + 10).map((l) => l.luma));
    const ref = Math.min(lastOut ?? Infinity, after ?? Infinity);
    const dark = ref !== Infinity && ref > 4 ? lumas.filter((l) => l.f >= cut && l.f <= cut + 3 && l.luma < ref * 0.5) : [];

    // A sample near the cut where no visible video has a decoded frame = a black frame on screen.
    const blank = samples.filter((s) => s.playing && s.f >= cut - 3 && s.f <= cut + 6 && !s.v.some((v) => v.shown && v.rs >= 2));
    // The longest time the playhead stood still while playing, around the cut.
    // The wait from play() to the first frame advance is start-up, not the cut: skip it (a cut under 24
    // frames in starts playing at frame 0, inside the window; every other cut starts outside it).
    let maxGap = 0;
    let lastChange = null;
    let lastF = null;
    let moved = false;
    for (const s of samples) {
      if (!s.playing) continue;
      if (lastF === null || s.f !== lastF) {
        if (moved && lastF >= cut - 12 && lastF <= cut + 12) maxGap = Math.max(maxGap, s.t - lastChange);
        if (lastF !== null) moved = true;
        lastChange = s.t;
        lastF = s.f;
      }
    }
    const playedThrough = samples.some((s) => s.f >= cut + 12);
    // Enough screen frames to judge: at least 10 round the cut, one in its first 4 frames, and a
    // brightness to compare them with.
    const atCut = lumas.filter((l) => l.f >= cut && l.f <= cut + 3).length;
    const enough = near.length >= 10 && atCut > 0 && ref !== Infinity;
    const ok = enough && blank.length === 0 && dark.length === 0 && maxGap <= 150 && playedThrough;
    results.push({cut, ok});
    console.log(`${ok ? 'PASS' : 'FAIL'}  cut at frame ${cut}: ${near.length} screen frames captured around it (brightness before ${before?.toFixed(0) ?? '?'}, after ${after?.toFixed(0) ?? '?'}), ` +
      `dark frames at the cut: ${dark.length}${dark.length ? ` [${dark.map((d) => `f${d.f}=${d.luma.toFixed(0)}`).join(' ')}]` : ''}, ` +
      `samples with no decoded video: ${blank.length}${blank.length ? ` [frames ${[...new Set(blank.map((b) => b.f))].join(',')}]` : ''}, ` +
      `longest playhead stop: ${Math.round(maxGap)}ms${playedThrough ? '' : ', did not play through'}${enough ? '' : `, TOO FEW SCREEN FRAMES (${near.length} near, ${atCut} at the cut)`}`);
  }
  await page.send('Page.stopScreencast');
  if (page.errors.length) console.log(`page errors: ${page.errors.slice(0, 5).join(' | ')}`);
} finally {
  await page.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`playback-check: ${results.length - failed}/${results.length} cuts clean (frames in ${out})`);
process.exit(failed ? 1 : 0);
