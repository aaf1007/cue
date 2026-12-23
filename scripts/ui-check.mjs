// UI scenarios for the editor, run in a headless Chrome against a Studio serving the sandbox (never
// the live one on 4317). Every scenario starts from the same throwaway project: a copy of --base with
// its .studio/ removed, reset on disk before each scenario. It acts like the creator (real pointer and
// key events), then asserts against edit.json on disk. All scenarios run at each Player size in
// --sizes, so the screen-to-video mapping is tested at two scales.
//
// Usage (Studio running with STUDIO_REPO=<sandbox>):
//   STUDIO_REPO=<sandbox> STUDIO_STATE=<sandbox>/.state node scripts/ui-check.mjs \
//     [--port 4318] [--base parity-black-clean] [--sizes 1440x900,1920x1200] [--only a,b] [--keep]
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Unanswered, launch, sleep} from './cdp.mjs';
import {readRgb} from './img.mjs';
import {MIN_RUN, caught, cropSpots, describe, drawOverlay, frameFetchTimeout, renderOverlayProbe, scanOverlay} from './scan-overlay.mjs';
import {VIDEOS, checkStub} from '../server/paths.ts';
import {clipSpans, textWindow} from '../shared/texts.ts';
import {totalFrames} from '../shared/types.ts';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const opt = (name, d) => (args.includes(name) ? args[args.indexOf(name) + 1] : d);
const port = Number(opt('--port', process.env.STUDIO_PORT || 4318));
if (port === 4317) throw new Error('port 4317 is the live Studio; run the check against the sandbox server');
checkStub();
const origin = `http://127.0.0.1:${port}`;
const base = opt('--base', 'parity-black-clean');
const sizes = opt('--sizes', '1440x900,1920x1200').split(',').map((s) => s.split('x').map(Number));
const only = opt('--only')?.split(',');
const keep = args.includes('--keep');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = path.join(path.dirname(VIDEOS), 'checks', `ui-${stamp}`);
fs.mkdirSync(out, {recursive: true});

// ---------- the throwaway project ----------
const project = `zz-ui-${stamp.toLowerCase()}`;
const dir = path.join(VIDEOS, project);
const file = path.join(dir, 'edit.json');
execFileSync('cp', ['-cR', path.join(VIDEOS, base), dir]);
for (const sub of ['.studio', 'out']) fs.rmSync(path.join(dir, sub), {recursive: true, force: true});
const baseText = fs.readFileSync(file, 'utf8');
// A second copy, for switching projects mid-scenario.
const project2 = `${project}-b`;
const dir2 = path.join(VIDEOS, project2);
const file2 = path.join(dir2, 'edit.json');
execFileSync('cp', ['-cR', dir, dir2]);
const baseDoc = JSON.parse(baseText);
if (baseDoc.version !== 2) throw new Error(`${base}/edit.json is not version 2; migrate the sandbox first`);
const disk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const textOf = (doc, id) => doc.texts.find((t) => t.id === id);
// JSON with sorted keys: the same doc whatever order its keys were written in.
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

class Fail extends Error {}
const check = (cond, msg) => {
  if (!cond) throw new Fail(msg);
};
// Wait for a condition on this side (not in the page).
const until = async (fn, what, timeout = 4000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > timeout) throw new Fail(`timed out waiting for ${what}`);
    await sleep(20);
  }
};
// The server's hash of a file's text (server/index.ts).
const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);
// Requests the page makes, held by CDP's Fetch domain until a check lets them go.
// urlPattern is one glob, or an array of exact globs (each held the same way).
async function holdRequests(h, urlPattern, requestStage = 'Request') {
  const paused = [];
  const off = h.page.on('Fetch.requestPaused', (p) => paused.push(p));
  await h.page.send('Fetch.enable', {patterns: [urlPattern].flat().map((p) => ({urlPattern: p, requestStage}))});
  return {
    paused,
    release: (p) => h.page.send('Fetch.continueRequest', {requestId: p.requestId}),
    header: (p, name) => Object.entries(p.request.headers).find(([k]) => k.toLowerCase() === name)?.[1],
    async stop() {
      off();
      await h.page.send('Fetch.disable').catch(() => {});
      for (const p of paused.splice(0)) await h.page.send('Fetch.continueRequest', {requestId: p.requestId}).catch(() => {});
    },
  };
}

// The editor's loads of the project (GET /api/project/<p>) and its disk checks (/hash), held once the
// server has answered them (so they carry the file as it was then); every other request under that path
// goes through. take(kind) hands over the next one held of that kind ('load' or 'check'), to release when
// the scenario says; drain(ms) lets everything through as it comes.
async function holdLoadsAndChecks(h) {
  const hold = await holdRequests(h, `${origin}/api/project/${project}*`, 'Response');
  const kind = (p) => (p.request.method === 'GET' && p.request.url === `${origin}/api/project/${project}` ? 'load'
    : p.request.url === `${origin}/api/project/${project}/hash` ? 'check' : 'other');
  let on = true;
  const others = (async () => {
    while (on) {
      for (let i = hold.paused.length - 1; i >= 0; i--) if (kind(hold.paused[i]) === 'other') await hold.release(hold.paused.splice(i, 1)[0]);
      await sleep(20);
    }
  })();
  return {
    count: (k) => hold.paused.filter((p) => kind(p) === k).length,
    async take(k, what) {
      await until(() => hold.paused.some((p) => kind(p) === k), what, 6000);
      return hold.paused.splice(hold.paused.findIndex((p) => kind(p) === k), 1)[0];
    },
    release: (p) => hold.release(p),
    async drain(ms) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        for (const p of hold.paused.splice(0)) await hold.release(p);
        await sleep(20);
      }
    },
    async stop() {
      on = false;
      await others;
      await hold.stop();
    },
  };
}
// Go Home and say whether the last change was still waiting for its autosave (neither saved nor on its
// way) as the editor closed: read in the same task as the click, so the 500 ms timer can't fire in
// between.
async function leaveWithChangeWaiting(h) {
  const waiting = await h.page.evaluate(`(() => { const w = __studio.dirty && !__studio.saving; const b = document.querySelector('.tb-home'); if (!b?.checkVisibility({visibilityProperty: true})) return 'no way Home'; b.click(); return w; })()`);
  check(waiting !== 'no way Home', 'no Home button in the header');
  await sleep(120);
  return waiting === true;
}

// The video preview failed: Enter on k1.label must not start typing (there is no video to type on).
async function previewTypingOff(h, when) {
  await h.clickOn('[data-lane-id="k1.label"]');
  await h.page.key('Enter');
  await sleep(250);
  check(!(await h.page.evaluate('__studio.typing')) && !(await h.typingOn()), `${when}: typing started with no preview to type on`);
  check((await h.text('.toast'))?.includes('Typing on the video is off'), `${when}: no notice about typing: ${await h.text('.toast')}`);
}
// A fresh preview, once the doc with these notes is loaded.
const previewBack = (h, notes) => h.page.waitFor(`!document.querySelector('[data-player-failed]') && !!document.querySelector('.player-wrap video') && __studio.edit.notes === ${JSON.stringify(notes)}`, {what: `a fresh preview with the doc "${notes}"`});
async function previewTypingOn(h, when) {
  await h.clickOn('[data-lane-id="k1.label"]');
  await h.page.key('Enter');
  await h.page.waitFor(`!!document.querySelector('[data-typing]')`, {what: `typing on the video ${when}`});
  await h.page.key('Escape');
  await sleep(150);
}
// Page errors a scenario caused on purpose: removed, and counted.
function dropPageErrors(h, text) {
  let n = 0;
  for (let i = h.page.errors.length - 1; i >= 0; i--) {
    if (String(h.page.errors[i]).includes(text)) {
      h.page.errors.splice(i, 1);
      n++;
    }
  }
  return n;
}
// A composition-only fault, fixed and kept in the file: a clip whose zoom focus x is an object that can't
// become a number. The editor's reader leaves zoom alone, so the file opens as it is; the preview then
// throws at the transform's arithmetic when it mounts that clip, and nowhere else. (JSON keeps the null.)
const brokenZoom = () => ({scale: 2, x: {toString: null}, y: 0.5});
const PREVIEW_FAULT = 'Cannot convert object to primitive value';

// ---------- page helpers ----------
function helpers(page) {
  const h = {
    page,
    // Reset the project on disk and open it in a fresh editor (empty undo history, nothing selected).
    async open({chat = false, doc, player = true} = {}) {
      await page.goto(`${origin}/api/projects`);
      await sleep(250); // a change the last page still had goes out as it closes; let it land before the reset
      fs.writeFileSync(file, doc ? JSON.stringify(doc, null, 2) + '\n' : baseText);
      await sleep(150); // let the server's watcher see the write before the editor loads
      await page.evaluate(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('studio.tab','edit'); localStorage.setItem('studio.project', ${JSON.stringify(project)}); localStorage.setItem('studio.side', ${JSON.stringify(chat ? 'chat' : 'video')}); true`);
      await page.goto(origin);
      await page.waitFor(`!!(window.__studio && window.__studio.edit${player ? ' && window.__studio.player' : ''})`, {timeout: 30000, what: 'the editor and its player'});
      await page.evaluate('document.fonts.ready.then(() => true)');
      await sleep(300);
    },
    // Click the button with this text inside `scope`. One behind another panel isn't there for a person.
    async button(scope, label) {
      const ok = await page.evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((x) => x.textContent === ${JSON.stringify(label)}); if (!b?.checkVisibility({visibilityProperty: true})) return false; b.click(); return true; })()`);
      check(ok, `no "${label}" button in view in ${scope}`);
      await sleep(120);
    },
    // Home, by its button in the header (the editor may refuse to be left).
    home: () => h.clickOn('.tb-home'),
    // From Home into a project, found by its name.
    async openFromHome(name = project) {
      await h.clickOn('.home-item[aria-label="Search"]');
      await page.waitFor(`!!document.activeElement?.closest('.home-search')`, {what: "Home's search box"});
      await page.type(name);
      const sel = `.home-open[title="${name}"]`;
      await page.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, {what: `${name} on Home`});
      await h.clickOn(sel);
    },
    // What the panel right of the video shows, by the name of its button on the strip beside the video.
    async panel(name) {
      const sel = `.strip-btn[aria-label="${name}"]`;
      if ((await page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-pressed')`)) !== 'true') await h.clickOn(sel);
    },
    // Chat in front, with whatever is selected still selected. An editor that failed or is loading has no
    // strip: Chat is in view there.
    async chat() {
      if (await page.evaluate(`document.querySelector('.chat-input textarea').checkVisibility({visibilityProperty: true})`)) return;
      await h.clickOn(await h.rect('.strip-back') ? '.strip-back' : '.strip-btn[aria-label="Chat"]');
    },
    // Open a project from the picker the way a person finds it among many: search, then click its card
    // (clickOn checks it is the thing under the pointer, so a missed click can't pass as a refused switch).
    async pickProject(name) {
      await h.clickOn('.pp-trigger');
      await page.waitFor(`document.activeElement === document.querySelector('.pp-panel input')`, {what: 'the picker search box'});
      await page.type(name);
      const sel = `.pp-card button.pp-open[title="Open ${name}"]`;
      await page.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, {what: `${name} in the picker`});
      await h.clickOn(sel);
    },
    // Pick a <select> option the way the browser reports it (React sees a change event).
    setSelect: (sel, value) => page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', {bubbles: true})); return true; })()`),
    // A text's block on screen (the union of its lines' boxes), in CSS px of the page.
    block: (id) => page.evaluate(`(() => {
      const el = document.querySelector('.player-wrap [data-text-id="${id}"]');
      if (!el) return null;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const part of el.querySelectorAll('[data-text-part]')) { const r = part.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue; x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom); }
      return x1 > x0 ? {x: x0, y: y0, width: x1 - x0, height: y1 - y0} : null;
    })()`),
    // One line of a text ([data-text-part]) on screen.
    line: (id, part) => page.evaluate(`(() => { const p = document.querySelector('.player-wrap [data-text-id="${id}"] [data-text-part="${part}"]'); if (!p) return null; const rg = document.createRange(); rg.selectNodeContents(p); const r = rg.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2}; })()`),
    typingOn: () => page.evaluate('document.activeElement?.dataset?.typing ?? null'),
    state: () => page.evaluate('({selection: __studio.selection, frame: __studio.frame, dirty: __studio.dirty, undoDepth: __studio.undoDepth, context: __studio.context, holding: __studio.holding, typing: __studio.typing})'),
    edit: () => page.evaluate('__studio.edit'),
    // Wait for the autosave to land, then read the file.
    async saved(timeout = 8000) {
      await sleep(80);
      await page.waitFor('__studio.dirty === false && __studio.saving === false', {timeout, what: 'the autosave'});
      return disk();
    },
    rect: (sel) => page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2}; })()`),
    async clickOn(sel, opts) {
      // A field low in the properties panel, a chat row above the fold, or a clip past the timeline's edge is
      // scrolled to first, as a person would.
      await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el?.closest('.inspector, .chat-list, .tl-scroll')) el.scrollIntoView({block: 'nearest'}); return true; })()`);
      const r = await h.rect(sel);
      check(r && r.width > 0, `nothing to click: ${sel}`);
      check(await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).contains(document.elementFromPoint(${r.cx}, ${r.cy}))`), `${sel} is not under the pointer: something covers it, or its panel is not in view`);
      await page.click(r.cx, r.cy, opts);
      await sleep(120);
    },
    // Where to press to drag a clip or a block of the timeline: scrolled into view first, as a person would, and
    // checked to be what is under the pointer.
    async grab(sel) {
      await page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({block: 'nearest', inline: 'center'}); true`);
      const r = await h.rect(sel);
      check(r && await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).contains(document.elementFromPoint(${r?.cx}, ${r?.cy}))`), `${sel} is not under the pointer`);
      return r;
    },
    text: (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`),
    value: (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)})?.value ?? null`),
    // Type into a field the way a person does: focus it, select what's there, type in pieces.
    async typeInto(sel, pieces) {
      await h.clickOn(sel);
      await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.select?.(); return true; })()`);
      for (const p of pieces) {
        await page.type(p);
        await sleep(60);
      }
      await page.evaluate('document.activeElement?.blur(); true');
      await sleep(100);
    },
    // Type into a field key by key, the way a person does: ⌘A, then each key its own input event.
    async keysInto(sel, keys) {
      await h.clickOn(sel);
      await page.evaluate(`document.querySelector(${JSON.stringify(sel)}).focus(); true`);
      await page.key('a', 4, ['selectAll']);
      for (const k of keys) {
        await page.key(k);
        await sleep(40);
      }
      await page.evaluate('document.activeElement?.blur(); true');
      await sleep(100);
    },
    async undo(n = 1) {
      await page.evaluate('document.activeElement?.blur(); true');
      for (let i = 0; i < n; i++) {
        await page.key('z', 4);
        await sleep(120);
      }
    },
    // Move the playhead and wait for the overlay to have measured the frame.
    async seek(f) {
      await page.evaluate(`__studio.player.pause(); __studio.player.seekTo(${f}); true`);
      await page.waitFor(`__studio.frame === ${f}`, {what: `the playhead at frame ${f}`});
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
      await sleep(120);
    },
    // A text's glyphs on screen (the union of its lines; a bubble's box), in CSS px of the page.
    glyph: (id) => page.evaluate(`(() => {
      const el = document.querySelector('.player-wrap [data-text-id="${id}"]');
      if (!el) return null;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const add = (r) => { if (r.width <= 0 || r.height <= 0) return; x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom); };
      for (const part of el.querySelectorAll('[data-text-part]')) {
        if (${JSON.stringify(id)}.endsWith('bubble')) add(part.getBoundingClientRect());
        else { const rg = document.createRange(); rg.selectNodeContents(part); for (const r of rg.getClientRects()) add(r); }
      }
      return x1 > x0 ? {x: x0, y: y0, width: x1 - x0, height: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2} : null;
    })()`),
    // The Player's scale: useCurrentScale() as the overlay reports it, and the canvas width / 1080.
    scale: () => page.evaluate(`(() => { const o = document.querySelector('[data-overlay]'); return {reported: parseFloat(o.dataset.scale), measured: o.getBoundingClientRect().width / 1080, origin: {x: o.getBoundingClientRect().x, y: o.getBoundingClientRect().y}}; })()`),
    async shot(name) {
      fs.writeFileSync(path.join(out, `${name}.png`), await page.screenshot());
    },
  };
  return h;
}

// ---------- chat (the test stub only: these never call Claude) ----------
async function requireStub() {
  const {stub} = await (await fetch(`${origin}/api/chat/stub`)).json();
  check(stub === true, 'refused: this Studio is not running the chat stub (start it with STUDIO_CHAT_STUB=1); this check never calls Claude');
}
async function sendChat(h, msg, pendingKey) {
  await h.chat();
  await h.clickOn('.chat-input textarea');
  await h.page.type('[external-write]' + msg);
  await h.page.evaluate('document.activeElement.blur(); true');
  if (pendingKey) await h.page.key(pendingKey, 1); // ⌥ + arrow: nudge the selected text 1 px
  const pending = await h.page.evaluate('__studio.dirty');
  await h.page.evaluate(`document.querySelector('.chat-input textarea').focus(); true`);
  await h.page.key('Enter');
  return pending;
}
const turnRows = (h) => h.page.evaluate(`[...document.querySelectorAll('.msg.turn')].map((m) => m.dataset.turn)`);
// A turn's Undo in Chat, which a selected clip's or text's properties may have in front of it.
async function undoTurn(h, turn) {
  await h.chat();
  await h.clickOn(`.msg.turn[data-turn="${turn}"] button`);
}
async function stopTurn(h) {
  await h.chat();
  await h.clickOn('.chat-stop');
}
const readTurn = (id, after) => JSON.parse(fs.readFileSync(path.join(dir, '.studio/turns', `${id}${after ? '.after' : ''}.json`), 'utf8'));

// ---------- scenarios ----------
// Each returns a one-line description of what it saw; a failed check throws.
const scenarios = [
  {
    name: 'inspector-text',
    // 1c: the clip panel lists the clip's words (their own button on the strip); picking one opens the
    // text panel; editing a field saves it; one undo puts the whole typing session back; the chat context names the text.
    async run(h) {
      await h.open();
      await h.clickOn('.clip[data-clip-id="k6"]'); // label, caption and bubble
      check((await h.state()).selection?.id === 'k6', 'clicking clip k6 did not select it');
      await h.panel('Words on this clip');
      const items = await h.page.evaluate(`[...document.querySelectorAll('[data-panel="clip"] .text-item')].map((b) => b.title)`);
      check(JSON.stringify(items) === JSON.stringify(['k6.label', 'k6.caption', 'k6.bubble']), `clip panel lists ${JSON.stringify(items)}`);
      await h.clickOn('[data-panel="clip"] .text-item[title="k6.caption"]');
      check(await h.rect('[data-panel="text"]'), 'the text panel did not open');
      check((await h.value('[data-panel="text"] textarea')) === 'the *best* part', 'the text field does not show the caption');
      const ctx = (await h.state()).context;
      check(ctx.includes('selected=text k6.caption (caption "the *best* part"'), `context line: ${ctx}`);
      const depth0 = (await h.state()).undoDepth;
      await h.typeInto('[data-panel="text"] textarea', ['the *very', ' best* ', 'part']);
      let d = await h.saved();
      check(textOf(d, 'k6.caption').text === 'the *very best* part', `on disk after typing: ${JSON.stringify(textOf(d, 'k6.caption').text)}`);
      check((await h.state()).undoDepth === depth0 + 1, `typing in pieces made ${(await h.state()).undoDepth - depth0} undo steps, not 1`);
      await h.shot(`${h.size}-inspector-text`);
      await h.undo();
      d = await h.saved();
      check(textOf(d, 'k6.caption').text === 'the *best* part', `after one undo: ${JSON.stringify(textOf(d, 'k6.caption').text)}`);
      check((await h.value('[data-panel="text"] textarea')) === 'the *best* part', 'the text field did not follow the undo');
      return 'clip panel → text panel, typed in 3 pieces = 1 undo step, *stars* kept, undo restored disk';
    },
  },
  {
    name: 'inspector-timing',
    // 1c: unsticking a text keeps its frames; duration writes dur; "auto" clears it.
    async run(h) {
      await h.open();
      await h.clickOn('.clip[data-clip-id="k8"]');
      await h.panel('Words on this clip');
      await h.clickOn('[data-panel="clip"] .text-item[title="k8.label"]');
      await h.panel('Timing');
      const before = await h.page.evaluate(`document.querySelector('[data-text-when]').textContent`);
      await h.clickOn('[data-panel="text"] .field.check input[type="checkbox"]'); // Sticks to clip: off
      let d = await h.saved();
      const t = textOf(d, 'k8.label');
      check(!t.clip && t.start > 0 && t.dur === 1.5, `unstuck label: ${JSON.stringify(t)}`);
      const after = await h.page.evaluate(`document.querySelector('[data-text-when]').textContent`);
      check(before === after, `the window moved: ${before} → ${after}`);
      await h.undo();
      d = await h.saved();
      check(textOf(d, 'k8.label').clip === 'k8', 'undo did not re-stick the label');
      return `unstick keeps "${after}", undo re-sticks`;
    },
  },
  {
    name: 'inspector-numbers',
    // Number fields take what's typed, key by key, even where the value applied on the way is clamped
    // or isn't a number yet: "150" in Size % (20 % after its first key), "1.05" and "2.5" in Start,
    // "12.5" in x %, and "1.75" in the clip panel's Out (where "1." alone reads as nothing).
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.clips.find((c) => c.id === 'k3').zoom = {scale: 2, x: 0.3, y: 0.7};
      await h.open({doc});
      await h.clickOn('[data-lane-id="k6.caption"]');
      check(await h.rect('[data-panel="text"]'), 'the text panel did not open for k6.caption');
      const typed = async (sel, keys) => {
        await h.keysInto(sel, keys);
        return {d: await h.saved(), shown: await h.value(sel)};
      };
      await h.panel('Text');
      let r = await typed('[data-panel="text"] [data-field="scale"]', '150');
      check(textOf(r.d, 'k6.caption').scale === 1.5 && r.shown === '150', `Size % typed 150: scale ${textOf(r.d, 'k6.caption').scale}, the field shows "${r.shown}"`);
      await h.panel('Timing');
      r = await typed('[data-panel="text"] [data-field="start"]', '1.05');
      check(textOf(r.d, 'k6.caption').start === 1.05 && r.shown === '1.05', `Start typed 1.05: start ${textOf(r.d, 'k6.caption').start}, the field shows "${r.shown}"`);
      // Replace the start, key by key, and read it before the last key.
      const startSel = '[data-panel="text"] [data-field="start"]';
      const retype = async (keys, last) => {
        await h.clickOn(startSel);
        await h.page.evaluate(`document.querySelector(${JSON.stringify(startSel)}).focus(); true`);
        await h.page.key('a', 4, ['selectAll']);
        for (const k of keys) await h.page.key(k);
        await sleep(60);
        const mid = textOf(await h.edit(), 'k6.caption').start;
        await h.page.key(last);
        await h.page.evaluate('document.activeElement?.blur(); true');
        await sleep(100);
        const d = await h.saved();
        return {mid, start: textOf(d, 'k6.caption').start, shown: await h.value(startSel)};
      };
      // "2." on the way to 2.5: Chrome reads it as 2, and the field keeps the "." so the 5 lands after it.
      let s = await retype(['2', '.'], '5');
      check(s.mid === 2 && s.start === 2.5 && s.shown === '2.5', `Start typed 2.5: after "2." the start was ${s.mid}, then ${s.start}; the field shows "${s.shown}"`);
      // "." on the way to .5 isn't a number yet (validity.badInput, value ""): the start stays 2.5 until
      // the 5 rather than being cleared.
      s = await retype(['.'], '5');
      check(s.mid === 2.5 && s.start === 0.5 && s.shown === '0.5', `Start typed .5: after "." the start was ${s.mid}, then ${s.start}; the field shows "${s.shown}"`);
      await h.panel('Position');
      r = await typed('[data-panel="text"] [data-field="x"]', '12.5');
      check(textOf(r.d, 'k6.caption').x === 0.125 && r.shown === '12.5', `x % typed 12.5: x ${textOf(r.d, 'k6.caption').x}, the field shows "${r.shown}"`);
      await h.clickOn('.clip[data-clip-id="k3"]');
      check(await h.rect('[data-panel="clip"] [data-field="out"]'), 'the clip panel has no Out field');
      r = await typed('[data-panel="clip"] [data-field="out"]', '1.75');
      const out = r.d.clips.find((c) => c.id === 'k3').out;
      check(out === 1.75 && r.shown === '1.75', `Out typed 1.75: out ${out}, the field shows "${r.shown}"`);
      // Zoom typed "1.5" over 2: it reads 1 (no zoom) on the way, and the focus point must outlive that.
      await h.panel('Transform');
      r = await typed('[data-panel="clip"] [data-field="zoom"]', '1.5');
      const z = r.d.clips.find((c) => c.id === 'k3').zoom;
      check(z?.scale === 1.5 && z.x === 0.3 && z.y === 0.7, `Zoom typed 1.5 over a zoom focused at 0.3, 0.7: ${JSON.stringify(z)}`);
      return 'typed key by key: Size % 150 → scale 1.5; Start 1.05, 2.5 (2 while "2." was typed) and .5 (kept at 2.5 while "." was typed); x % 12.5 → 0.125; clip Out 1.75; Zoom 1.5 keeps its focus point';
    },
  },
  {
    name: 'video-panel',
    // 1c: nothing selected shows the video panel with the title and end card, and warnings with fixes.
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.texts.splice(0, 0, {id: 'lost', kind: 'caption', clip: 'gone', text: 'stuck to a deleted clip'});
      doc.texts.find((t) => t.id === 'k3.bubble').hidden = true;
      await h.open({doc});
      check(await h.rect('[data-lane-id="lost"].missing'), 'the lane does not mark the text on a missing clip');
      check(await h.rect('[data-lane-id="k3.bubble"].ghost'), 'the lane does not show the hidden text as a ghost');
      check(await h.rect('[data-panel="video"]'), 'the video panel is not showing');
      const listed = await h.page.evaluate(`[...document.querySelectorAll('[data-panel="video"] .text-list .text-item')].map((b) => b.title)`);
      check(listed.includes('title') && listed.includes('end'), `video panel lists ${JSON.stringify(listed)}`);
      const warn = await h.text('[data-warnings]');
      check(warn?.includes('text lost is stuck to clip gone'), `warnings: ${warn}`);
      await h.page.evaluate(`[...document.querySelectorAll('[data-warnings] button')].find((b) => b.textContent === 'delete it').click(); true`);
      const d = await h.saved();
      check(!textOf(d, 'lost'), 'the fix did not delete the text');
      check(!(await h.rect('[data-warnings]')), 'the warning is still showing');
      return 'title and end card listed; lane marks the missing-clip text and the hidden one; warning fixed by "delete it"';
    },
  },
  {
    name: 'picker-cover',
    // 1c: the project picker draws the cover title with TextLook.
    async run(h) {
      await h.open();
      await h.clickOn('.pp-trigger');
      await h.page.waitFor(`!!document.querySelector('.pp-card button[title="Open ${project}"] [data-text-id="title"]')`, {what: 'the cover title'});
      const r = await h.page.evaluate(`(() => {
        const card = document.querySelector('.pp-card button[title="Open ${project}"]');
        const cover = card.querySelector('.pp-cover').getBoundingClientRect();
        const t = card.querySelector('[data-text-id="title"] [data-text-part="text"]');
        const range = document.createRange();
        range.selectNodeContents(t);
        const tr = range.getBoundingClientRect(); // the glyphs, not the block (which runs past the cover's edge)
        const f = (r) => [r.left, r.top, r.right, r.bottom].map(Math.round).join(',');
        return {text: t.textContent, rects: 'title ' + f(tr) + ' cover ' + f(cover), inside: tr.left >= cover.left - 1 && tr.right <= cover.right + 1 && tr.top >= cover.top - 1 && tr.bottom <= cover.bottom + 1 && tr.width > 10};
      })()`);
      check(r.text.includes('a tuesday'), `cover title: ${r.text}`);
      check(r.inside, `the cover title is not inside the cover: ${r.rects}`);
      await h.shot(`${h.size}-picker-cover`);
      await h.page.key('Escape');
      return `cover shows "${r.text.replace(/\n/g, ' ')}" inside the cover`;
    },
  },
  {
    name: 'lane-drag',
    // 1d: the lane lines up with the clips; dragging a block's body onto another clip re-anchors it;
    // an edge drag sets dur; each drag is one undo step; the ruler scrubs.
    async run(h) {
      await h.open();
      const clipRect = (id) => h.rect(`.clip[data-clip-id="${id}"]`);
      const lane = (id) => h.rect(`[data-lane-id="${id}"]`);
      // The last clip's texts start exactly where the last clip starts (the old 1 px clip margin drifted).
      const k8 = await clipRect('k8');
      const k8l = await lane('k8.label');
      check(Math.abs(k8.x - k8l.x) <= 1, `k8.label's block starts at ${k8l.x.toFixed(1)} px, its clip at ${k8.x.toFixed(1)} px`);
      // Body drag: k6.caption (whole k6) onto k5, 10 px past k5's left edge.
      const b0 = await h.grab('[data-lane-id="k6.caption"]');
      const k5 = await clipRect('k5');
      const depth0 = (await h.state()).undoDepth;
      await h.page.drag(b0.x + 30, b0.cy, k5.x + 10 + 30, b0.cy, {steps: 16});
      let d = await h.saved();
      let t = textOf(d, 'k6.caption');
      check(t.clip === 'k5' && t.start > 0 && t.dur === 2, `after the body drag k6.caption is ${JSON.stringify(t)}`);
      const b1 = await lane('k6.caption');
      check(Math.abs(b1.x - (k5.x + 10)) <= 2.5, `the block landed at ${b1.x.toFixed(1)} px, not ${(k5.x + 10).toFixed(1)} px (±1 frame)`);
      check((await h.state()).undoDepth === depth0 + 1, `one drag made ${(await h.state()).undoDepth - depth0} undo steps`);
      check((await h.state()).selection?.id === 'k6.caption', 'the dragged text is not selected');
      await h.shot(`${h.size}-lane-drag`);
      await h.undo();
      d = await h.saved();
      t = textOf(d, 'k6.caption');
      check(t.clip === 'k6' && t.start === undefined && t.dur === undefined, `after undo k6.caption is ${JSON.stringify(t)}`);
      // Right-edge drag: k1.label (whole k1, 2 s) shortened by about 30 px.
      const e0 = await h.grab('[data-lane-id="k1.label"]');
      await h.page.drag(e0.x + e0.width - 2, e0.cy, e0.x + e0.width - 32, e0.cy, {steps: 10});
      d = await h.saved();
      t = textOf(d, 'k1.label');
      const pps = e0.width / 2;
      const want = Math.round((2 - 30 / pps) * 30) / 30;
      check(t.clip === 'k1' && t.start === undefined && Math.abs(t.dur - want) <= 1 / 30 + 1e-9, `after the edge drag k1.label is ${JSON.stringify(t)} (want dur ≈ ${want.toFixed(2)})`);
      // Ruler scrub: press at 1 s, drag to 3 s (0:00 is where the first clip starts).
      const r = await h.rect('.ruler');
      const zero = (await clipRect('k0')).x;
      await h.page.drag(zero + pps, r.cy, zero + 3 * pps, r.cy, {steps: 8});
      await sleep(150);
      const f = (await h.state()).frame;
      check(Math.abs(f - 90) <= 1, `scrubbing the ruler to 3 s left the playhead at frame ${f}`);
      return `blocks line up with clips (k8 ${Math.abs(k8.x - k8l.x).toFixed(2)} px); body drag re-anchored k6.caption to k5 (1 undo step); edge drag set dur ${t.dur}; ruler scrub → frame ${f}`;
    },
  },
  {
    name: 'clip-reorder',
    // 1d: reordering clips moves their texts with them.
    async run(h) {
      await h.open();
      const k1 = await h.grab('.clip[data-clip-id="k1"]');
      const k3 = await h.rect('.clip[data-clip-id="k3"]');
      await h.page.drag(k1.cx, k1.cy, k3.cx + 4, k3.cy, {steps: 20, holdMs: 250});
      const d = await h.saved();
      const order = d.clips.map((c) => c.id).join(',');
      check(order === 'k0,k2,k3,k1,k4,k5,k6,k7,k8', `clip order after the drag: ${order}`);
      // The label plays where k1 now plays (later than before).
      const at = (doc) => clipSpans(doc).find((s) => s.clip.id === 'k1').from;
      const was = textWindow(baseDoc, textOf(baseDoc, 'k1.label'));
      const now = textWindow(d, textOf(d, 'k1.label'));
      check(was.from === at(baseDoc) && now.from === at(d) && now.from > was.from && now.len === was.len,
        `k1.label played at frame ${was.from} (k1 at ${at(baseDoc)}); now at ${now?.from} (k1 at ${at(d)}), ${now?.len} frames long (was ${was.len})`);
      const c = await h.rect('.clip[data-clip-id="k1"]');
      const b = await h.rect('[data-lane-id="k1.label"]');
      check(Math.abs(c.x - b.x) <= 1, `k1.label's block is at ${b.x.toFixed(1)} px, k1 at ${c.x.toFixed(1)} px`);
      return `k1 moved after k3 and k1.label moved with it: frame ${at(baseDoc)} → ${at(d)} (block at the clip's left edge)`;
    },
  },
  {
    name: 'clip-delete',
    // 1d: deleting a clip deletes its texts; one undo brings both back.
    async run(h) {
      await h.open();
      await h.clickOn('.clip[data-clip-id="k6"]');
      await h.page.key('Backspace');
      let d = await h.saved();
      check(!d.clips.some((c) => c.id === 'k6') && !d.texts.some((t) => t.clip === 'k6'), 'k6 or its texts survived the delete');
      check(!(await h.rect('[data-lane-id="k6.label"]')), 'the lane still shows k6.label');
      await h.undo();
      d = await h.saved();
      check(JSON.stringify(d) === JSON.stringify(baseDoc), 'one undo did not restore the clip and its three texts exactly');
      check(await h.rect('[data-lane-id="k6.bubble"]'), 'the lane did not bring k6.bubble back');
      return 'k6 and its 3 texts deleted together; one undo restored the file exactly';
    },
  },
  {
    name: 'canvas-select',
    // 1e: clicking a label on the video selects it: outline, text panel, chat context. The overlay's
    // scale is useCurrentScale(), and it matches the canvas on screen.
    async run(h) {
      await h.open();
      await h.seek(100); // inside k1: "9:57 am / walking in"
      const sc = await h.scale();
      check(Math.abs(sc.reported - sc.measured) < 0.001, `useCurrentScale() = ${sc.reported}, canvas width / 1080 = ${sc.measured}`);
      h.scales.push(sc.reported);
      const g = await h.glyph('k1.label');
      check(g, 'k1.label is not on screen at frame 100');
      await h.page.click(g.cx, g.cy);
      await sleep(150);
      const st = await h.state();
      check(st.selection?.kind === 'text' && st.selection.id === 'k1.label', `the click selected ${JSON.stringify(st.selection)}`);
      check(await h.rect('[data-outline="k1.label"]'), 'no outline around k1.label');
      check((await h.page.evaluate(`document.querySelectorAll('[data-handle]').length`)) === 6, 'the selected text does not have 6 handles');
      check(await h.rect('[data-panel="text"]'), 'the Inspector did not switch to the text panel');
      check(st.context.includes('selected=text k1.label (label "9:57 am / walking in"'), `context line: ${st.context}`);
      check(!(await h.state()).dirty, 'selecting a text changed the edit');
      await h.shot(`${h.size}-canvas-select`);
      // Empty canvas selects the clip under the playhead; Esc deselects.
      await h.page.click(sc.origin.x + 10, sc.origin.y + 10);
      await sleep(120);
      check((await h.state()).selection?.id === 'k1', `a click on empty video selected ${JSON.stringify((await h.state()).selection)}`);
      await h.page.key('Escape');
      await sleep(80);
      check((await h.state()).selection === null, 'Esc did not deselect');
      return `scale ${sc.reported.toFixed(4)} (= canvas/1080); click → outline + 6 handles + text panel + context; empty click → clip k1; Esc → none`;
    },
  },
  {
    name: 'canvas-drag',
    // 1e: dragging a text moves it by exactly the pointer's movement (no jump on the first move, for
    // a centred label and for the title's left-anchored box); one undo restores it.
    async run(h) {
      await h.open();
      const out = [];
      for (const [id, f, dxS, dyS] of [['k1.label', 100, 37, -53], ['title', 40, -23, 41]]) {
        await h.seek(f);
        const {reported: s} = await h.scale();
        const g0 = await h.glyph(id);
        check(g0, `${id} is not on screen at frame ${f}`);
        const before = textOf(disk(), id);
        // ⌘ held: no snapping, so the text must follow the pointer exactly.
        await h.page.drag(g0.cx, g0.cy, g0.cx + dxS, g0.cy + dyS, {steps: 14, modifiers: 4});
        const d = await h.saved();
        const t = textOf(d, id);
        const g1 = await h.glyph(id);
        const err = Math.max(Math.abs((g1.x - g0.x) - dxS), Math.abs((g1.y - g0.y) - dyS)) / s; // composition px
        check(err <= 1, `${id}'s glyphs moved by (${((g1.x - g0.x) / s).toFixed(1)}, ${((g1.y - g0.y) / s).toFixed(1)}) px, the pointer by (${(dxS / s).toFixed(1)}, ${(dyS / s).toFixed(1)})`);
        const bx = before.x ?? (id === 'title' ? 96 / 1080 : 0.5);
        const by = before.y ?? (id === 'title' ? 0.38 : 0.47);
        check(Math.abs(t.x - (bx + dxS / s / 1080)) < 0.0003 && Math.abs(t.y - (by + dyS / s / 1920)) < 0.0003, `${id} on disk: x ${t.x}, y ${t.y}`);
        check(t.w === undefined && t.scale === undefined && t.align === undefined, `${id}: a move wrote more than x and y: ${JSON.stringify(t)}`);
        await h.undo();
        const u = textOf(await h.saved(), id);
        check(u.x === before.x && u.y === before.y, `one undo left ${id} at x ${u.x}, y ${u.y}`);
        const g2 = await h.glyph(id);
        check(Math.abs(g2.x - g0.x) < 0.5 && Math.abs(g2.y - g0.y) < 0.5, `${id} did not return to its place after undo`);
        out.push(`${id} off by ${err.toFixed(2)} px`);
      }
      return `moves follow the pointer exactly (${out.join(', ')}); undo restores`;
    },
  },
  {
    name: 'canvas-resize',
    // 1e: a corner handle scales the text (and its wrap width); a side handle changes the wrap width only.
    async run(h) {
      await h.open();
      await h.seek(100);
      const g0 = await h.glyph('k1.label');
      await h.page.click(g0.cx, g0.cy);
      await sleep(150);
      const se = await h.rect('[data-handle="se"]');
      await h.page.drag(se.cx, se.cy, se.cx + 30, se.cy + 20, {steps: 10, modifiers: 4});
      let t = textOf(await h.saved(), 'k1.label');
      const g1 = await h.glyph('k1.label');
      check(t.scale > 1.05 && t.w > 760 / 1080 && t.x === undefined, `after the corner drag: ${JSON.stringify(t)}`);
      check(g1.width > g0.width * 1.05 && g1.height > g0.height * 1.05, `the glyphs did not grow (${g0.width.toFixed(0)}x${g0.height.toFixed(0)} → ${g1.width.toFixed(0)}x${g1.height.toFixed(0)})`);
      check(Math.abs(g1.cx - g0.cx) < 1.5, 'the centred label did not grow around its centre');
      const k = t.scale;
      await h.undo();
      t = textOf(await h.saved(), 'k1.label');
      check(t.scale === undefined && t.w === undefined, 'undo did not restore the size');
      // Side handle: pull the right edge in until the label wraps.
      await h.page.click(g0.cx, g0.cy);
      await sleep(120);
      const e = await h.rect('[data-handle="e"]');
      const target = g0.cx + g0.width * 0.2;
      await h.page.drag(e.cx, e.cy, target, e.cy, {steps: 10, modifiers: 4});
      t = textOf(await h.saved(), 'k1.label');
      const g2 = await h.glyph('k1.label');
      const {reported: s} = await h.scale();
      check(t.scale === undefined && Math.abs(t.w - (2 * (target - g0.cx)) / s / 1080) < 0.002, `after the side drag: ${JSON.stringify(t)}`);
      check(g2.height > g0.height * 1.3, 'the label did not wrap onto more lines');
      return `corner → scale ${k}, wrap width with it; side → w ${t.w} and the label re-wrapped`;
    },
  },
  {
    name: 'canvas-snap',
    // 1e: a text dragged near the frame's centre line snaps onto it (with a guide); with ⌘ held it doesn't.
    async run(h) {
      await h.open();
      await h.seek(40);
      const {reported: s} = await h.scale();
      const cx = (await h.scale()).origin.x + 540 * s; // the centre line on screen
      const res = [];
      for (const cmd of [false, true]) {
        const g0 = await h.glyph('title');
        const dx = cx + 4 - g0.cx; // leave its centre 4 screen px right of the line
        await h.page.mouse('mouseMoved', g0.cx, g0.cy);
        await h.page.mouse('mousePressed', g0.cx, g0.cy, {modifiers: cmd ? 4 : 0});
        for (let i = 1; i <= 12; i++) {
          await h.page.mouse('mouseMoved', g0.cx + (dx * i) / 12, g0.cy + 0.4 * i, {modifiers: cmd ? 4 : 0});
          await sleep(16);
        }
        await sleep(60);
        const guide = !!(await h.rect('[data-guide="x"]'));
        await h.page.mouse('mouseReleased', g0.cx + dx, g0.cy + 4.8, {modifiers: cmd ? 4 : 0});
        await h.saved();
        const g1 = await h.glyph('title');
        const off = (g1.cx - cx) / s; // composition px from the centre line
        if (cmd) check(Math.abs(off - 4 / s) < 1.5 && !guide, `with ⌘ the title snapped anyway (${off.toFixed(1)} px off centre, guide ${guide})`);
        else check(Math.abs(off) < 0.75 && guide, `the title did not snap to the centre (${off.toFixed(1)} px off, guide ${guide})`);
        res.push(`${cmd ? '⌘' : 'plain'} ${off.toFixed(2)} px off centre${guide ? ' + guide' : ''}`);
        await h.undo();
        await h.saved();
      }
      return res.join('; ');
    },
  },
  {
    name: 'type-canvas',
    // Double-click a line on the video. A pause saves the words without closing the box or undo group.
    // Esc commits the final input. *stars* and line breaks survive.
    async run(h) {
      await h.open();
      await h.seek(100);
      const g = await h.glyph('k1.label');
      await h.page.click(g.cx, g.cy);
      await sleep(120);
      // The "walking in" line: the label's second line.
      const line = await h.page.evaluate(`(() => { const p = document.querySelector('.player-wrap [data-text-id="k1.label"] [data-text-part="text"]'); const rg = document.createRange(); rg.selectNodeContents(p); const r = rg.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2}; })()`);
      await h.page.dblclick(line.cx, line.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:text'`, {what: 'the typing box, focused'});
      await sleep(150);
      // The typed copy starts where the hidden line is drawn (same font, size, place).
      const typed = await h.page.evaluate(`(() => { const el = document.querySelector('[data-typing]'); const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height}; })()`);
      const {reported: s} = await h.scale();
      const off = Math.max(Math.abs(typed.x - line.x), Math.abs(typed.y - line.y), Math.abs(typed.width - line.width)) / s;
      check(off <= 3, `the typing box is ${off.toFixed(1)} px off the line it replaces`);
      const ink = await h.page.evaluate(`getComputedStyle(document.querySelector('.player-wrap [data-text-id="k1.label"] [data-text-part="text"]')).color`);
      check(ink === 'rgba(0, 0, 0, 0)', `the line under the typing box is still drawn (${ink})`);
      const depth0 = (await h.state()).undoDepth;
      await h.page.key('a', 4, ['selectAll']); // ⌘A
      for (const piece of ['walking ', '*in* ']) await h.page.type(piece);
      await h.page.key('Enter'); // a line break, not a commit
      await h.page.type('lat');
      await sleep(650);
      check(textOf(disk(), 'k1.label').text === 'walking in', 'an active typing burst saved too early');
      const idle = await h.saved();
      check(textOf(idle, 'k1.label').text === 'walking *in* \nlat', 'a pause with focus in the typing box did not save');
      check(await h.typingOn() === 'k1.label:text' && (await h.state()).holding, 'typing lost focus on autosave');
      await h.page.type('e');
      await h.page.key('Escape');
      const d = await h.saved();
      check(textOf(d, 'k1.label').text === 'walking *in* \nlate', `on disk after Esc: ${JSON.stringify(textOf(d, 'k1.label').text)}`);
      check(!(await h.rect('[data-typing]')), 'the typing box is still open');
      check((await h.state()).undoDepth === depth0 + 1, `one typing session made ${(await h.state()).undoDepth - depth0} undo steps`);
      await h.shot(`${h.size}-type-canvas`);
      await h.undo();
      check(textOf(await h.saved(), 'k1.label').text === 'walking in', 'one undo did not restore the words');
      // A caption at size 1.05 (its line-height is a number, unlike the label's): the typing box has the
      // line's own font size, and a long line stays one line in it.
      const doc = structuredClone(baseDoc);
      doc.texts.splice(doc.texts.findIndex((t) => t.id === 'title'), 0, {id: 'k2.long', kind: 'caption', clip: 'k2', text: 'a caption line of some length', scale: 1.05});
      await h.open({doc});
      await h.seek(clipSpans(doc).find((x) => x.clip.id === 'k2').from + 20);
      const lineOf = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect(); return {width: r.width, height: r.height, size: parseFloat(getComputedStyle(el).fontSize)}; })()`;
      const cap = await h.page.evaluate(lineOf('.player-wrap [data-text-id="k2.long"] [data-text-part="text"]'));
      check(cap.width / s > 520 && cap.height < cap.size * 1.6 * s, `the 1.05 caption is not one line wider than 520 px: ${JSON.stringify(cap)}`);
      await h.clickOn('[data-lane-id="k2.long"]');
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k2.long:text'`, {what: 'typing on the 1.05 caption'});
      await sleep(150);
      const typedCap = await h.page.evaluate(lineOf('[data-typing]'));
      check(Math.abs(typedCap.size - cap.size) < 0.05, `the typing box's font is ${typedCap.size} px, the caption's ${cap.size} px`);
      check(Math.abs(typedCap.height - cap.height) / s < 2, `the typed copy is ${(typedCap.height / s).toFixed(1)} px tall, the caption line ${(cap.height / s).toFixed(1)} px (it wrapped)`);
      await h.page.key('Escape');
      return `typing box within ${off.toFixed(1)} px of the line; a pause saved in place; Esc saved the last letter; one undo restored; a 1.05 caption is typed at its own ${cap.size} px, on one line`;
    },
  },
  {
    name: 'type-T',
    // 1f: T makes a 2 s caption on the clip under the playhead and opens typing on it (one undo step
    // with the typing, no save of an untouched placeholder); a caption
    // committed empty is deleted; Esc pressed outside the typing box commits too.
    async run(h) {
      await h.open();
      await h.seek(400); // k6, 13 frames in
      await h.page.key('t');
      await h.page.waitFor(`document.activeElement?.dataset?.typing?.endsWith(':text')`, {what: 'typing on the new caption'});
      const id = (await h.state()).selection.id;
      await sleep(1550); // even longer than the typing autosave
      check(!textOf(disk(), id), 'the placeholder caption was saved while typing was still open');
      await h.page.type('hello *world*'); // replaces the selected placeholder
      await h.page.key('Escape');
      let d = await h.saved();
      const t = textOf(d, id);
      check(t && t.kind === 'caption' && t.clip === 'k6' && t.start === 0.43 && t.dur === 2 && t.text === 'hello *world*', `the T caption on disk: ${JSON.stringify(t)}`);
      check(d.texts.indexOf(t) < d.texts.findIndex((x) => x.id === 'title'), 'the new caption was put above the title and end card');
      await h.undo();
      d = await h.saved();
      check(!textOf(d, id) && JSON.stringify(d) === JSON.stringify(baseDoc), 'one undo did not remove the T caption and its typing');
      // Empty: T, delete the placeholder, Esc.
      await h.page.key('t');
      await h.page.waitFor(`document.activeElement?.dataset?.typing?.endsWith(':text')`, {what: 'typing on the second caption'});
      await h.page.key('Backspace');
      await h.page.key('Escape');
      d = await h.saved();
      check(JSON.stringify(d) === JSON.stringify(baseDoc), 'a caption committed empty was kept');
      // Esc on the page while typing is open but the box doesn't have the key (it lost focus mid-IME
      // composition): it commits rather than only deselecting.
      await h.page.key('t');
      await h.page.waitFor(`document.activeElement?.dataset?.typing?.endsWith(':text')`, {what: 'typing on the third caption'});
      const id3 = (await h.state()).selection.id;
      await h.page.type('esc outside');
      await h.page.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); true`);
      d = await h.saved();
      const st = await h.state();
      check(textOf(d, id3)?.text === 'esc outside' && !st.typing && !st.holding, `Esc outside the box: ${JSON.stringify(textOf(d, id3))}, typing ${JSON.stringify(st.typing)}, holding ${st.holding}`);
      return `T → caption on k6 at +0.43 s for 2 s, placeholder held, typed "hello *world*"; one undo removed it; an empty one is deleted; Esc outside the box committed`;
    },
  },
  {
    name: 'keys',
    // 1f: Enter types into the selection; ⌥+arrows nudge (one undo step per run); [ and ] set the
    // start and end at the playhead.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      await h.seek(100);
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:text'`, {what: 'Enter to open typing'});
      await h.page.key('Escape');
      await sleep(150);
      check(!(await h.state()).dirty && JSON.stringify(disk()) === JSON.stringify(baseDoc), 'Enter + Esc without typing changed the edit');
      const depth0 = (await h.state()).undoDepth;
      await h.page.key('ArrowRight', 1); // ⌥→
      await h.page.key('ArrowRight', 1);
      await h.page.key('ArrowDown', 1 | 8); // ⌥⇧↓
      let t = textOf(await h.saved(), 'k1.label');
      check(Math.abs(t.x - (0.5 + 2 / 1080)) < 0.0001 && Math.abs(t.y - (0.47 + 10 / 1920)) < 0.0001, `after the nudges: x ${t.x}, y ${t.y}`);
      check((await h.state()).undoDepth === depth0 + 1, 'a run of nudges is not one undo step');
      await h.undo();
      t = textOf(await h.saved(), 'k1.label');
      check(t.x === undefined && t.y === undefined, 'undo did not take the nudges back');
      await h.seek(80);
      await h.page.key('[');
      await h.seek(120);
      await h.page.key(']');
      const d = await h.saved();
      t = textOf(d, 'k1.label');
      const w = await h.page.evaluate(`(() => { const e = __studio.edit; let from = 0; for (const c of e.clips) { if (c.id === 'k1') break; from += Math.max(1, Math.round(((c.out - c.in) / (c.speed > 0 ? c.speed : 1)) * e.fps)); } return from; })()`);
      check(t.clip === 'k1' && Math.round(t.start * 30) === 80 - w && Math.round(t.dur * 30) === 41, `after [ at 80 and ] at 120: ${JSON.stringify(t)} (k1 starts at ${w})`);
      return `Enter opens typing; ⌥ nudges x +2 px, y +10 px in one undo step; [ ] → start +${t.start}s dur ${t.dur}s`;
    },
  },
  {
    name: 'save-hold',
    // 1f: a drag saves once, at the end. A change on disk during the drag waits for its end, then
    // raises the banner instead of being overwritten. A banner also cancels a save already scheduled.
    async run(h) {
      await h.open();
      await h.seek(100);
      const g = await h.glyph('k1.label');
      const outside = structuredClone(baseDoc);
      textOf(outside, 'k3.bubble').text = 'written by Claude';
      await h.page.mouse('mouseMoved', g.cx, g.cy);
      await h.page.mouse('mousePressed', g.cx, g.cy, {modifiers: 4});
      for (let i = 1; i <= 10; i++) {
        await h.page.mouse('mouseMoved', g.cx + 4 * i, g.cy + 3 * i, {modifiers: 4});
        await sleep(30);
      }
      await sleep(700);
      check(!textOf(disk(), 'k1.label').x, 'the drag saved before it ended');
      fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n'); // Claude writes mid-drag
      await sleep(700);
      check((await h.state()).holding && !(await h.rect('.banner')), 'the outside write interrupted the drag');
      // Leaving now (⌘R) would lose the drag: its save would go out on the version before that write and
      // be refused. The page asks first.
      check(await h.page.evaluate(`(() => { const ev = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(ev); return ev.defaultPrevented; })()`), 'dragging with an outside write waiting: reloading the page would not ask first');
      await h.page.mouse('mouseMoved', g.cx + 50, g.cy + 40, {modifiers: 4});
      await h.page.mouse('mouseReleased', g.cx + 50, g.cy + 40, {modifiers: 4});
      await sleep(900);
      check(textOf(disk(), 'k3.bubble').text === 'written by Claude' && !textOf(disk(), 'k1.label').x, 'the drag overwrote the change made on disk');
      check((await h.text('.banner'))?.includes('changed on disk'), 'no banner after the drag');
      await h.page.evaluate(`[...document.querySelectorAll('.banner button')].find((b) => b.textContent === 'Load disk version').click(); true`);
      await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'written by Claude'`, {what: 'the disk version in the editor'});
      check(!(await h.rect('.banner')) && JSON.stringify(disk()) === JSON.stringify(outside), 'loading the disk version changed the file');
      // A field edit schedules a save; a write on disk before it fires must win.
      await h.clickOn('[data-lane-id="k6.caption"]');
      await h.typeInto('[data-panel="text"] textarea', ['mine']);
      const outside2 = structuredClone(outside);
      textOf(outside2, 'k6.label').text = 'second outside write';
      fs.writeFileSync(file, JSON.stringify(outside2, null, 2) + '\n');
      await sleep(1200);
      check(JSON.stringify(disk()) === JSON.stringify(outside2), 'a save scheduled before the banner overwrote the disk');
      check((await h.text('.banner'))?.includes('changed on disk'), 'no banner for the second outside write');
      // A nudge whose autosave falls due during a drag that starts right after it: nothing saves until
      // the drag ends.
      await h.button('.banner', 'Load disk version');
      await h.page.waitFor(`!document.querySelector('.edit .banner') && __studio.dirty === false`, {what: 'the disk version, nothing unsaved'});
      await h.seek(100);
      const g2 = await h.glyph('k1.label');
      await h.page.click(g2.cx, g2.cy);
      await sleep(150);
      const x0 = textOf(disk(), 'k1.label').x;
      await h.page.key('ArrowRight', 1);
      const g3 = await h.glyph('k1.label');
      await h.page.mouse('mouseMoved', g3.cx, g3.cy);
      await h.page.mouse('mousePressed', g3.cx, g3.cy, {modifiers: 4});
      for (let i = 1; i <= 5; i++) {
        await h.page.mouse('mouseMoved', g3.cx + 4 * i, g3.cy, {modifiers: 4});
        await sleep(30);
      }
      await sleep(800);
      const mid = textOf(disk(), 'k1.label').x;
      await h.page.mouse('mouseReleased', g3.cx + 20, g3.cy, {modifiers: 4});
      const d3 = await h.saved();
      check(mid === x0 && textOf(d3, 'k1.label').x != null && textOf(d3, 'k1.label').x !== x0, `a nudge's autosave went out during the drag that followed it: x on disk ${x0} → ${mid} mid-drag → ${textOf(d3, 'k1.label').x} after`);
      return 'one save per drag; a write mid-drag survived (leaving asked first) and raised the banner; "Load disk version" loaded it; a scheduled save was cancelled by the banner; a nudge\'s autosave due mid-drag waited for the drag';
    },
  },
  {
    name: 'live-reload',
    // 1f/1g: an outside write while idle live-reloads, what changed flashes, and one undo restores the
    // previous state (and saves it).
    async run(h) {
      await h.open();
      // A route the server doesn't have answers 404, not Vite's index page (a 200 that the disk check
      // would read as "edit.json changed").
      const nope = await h.page.evaluate(`fetch('/api/project/${project}/no-such-route').then((r) => r.status + ' ' + r.headers.get('content-type'))`);
      check(nope.startsWith('404 application/json'), `an unknown /api route answered ${nope}`);
      // A file event with no change (edit.json written again as it is, as an APFS clone of the folder
      // signals) adds no version to the history.
      const hist = path.join(dir, '.studio', 'history');
      const names = () => (fs.existsSync(hist) ? fs.readdirSync(hist).filter((f) => /^edit-\d+\.json$/.test(f)) : []);
      const versions = () => names().length;
      await sleep(500); // the snapshot of the open's own write
      const n0 = versions();
      fs.writeFileSync(file, fs.readFileSync(file));
      await sleep(600);
      check(versions() === n0, `edit.json written again unchanged: ${versions() - n0} new history snapshot(s)`);
      await h.seek(100);
      const outside = structuredClone(baseDoc);
      textOf(outside, 'k1.label').text = 'changed by Claude';
      outside.clips.find((c) => c.id === 'k2').out = 3.6;
      const before = names();
      fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
      await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k1.label').text === 'changed by Claude'`, {what: 'the live reload'});
      await sleep(250);
      const flashing = await h.page.evaluate(`[...document.querySelectorAll('.flash, [data-flash]')].map((e) => e.dataset.laneId || e.dataset.clipId || e.dataset.flash)`);
      check(flashing.includes('k1.label') && flashing.includes('k2'), `flashing: ${JSON.stringify(flashing)}`);
      check(!flashing.includes('k6.label'), 'an unchanged text flashed');
      check(await h.rect('[data-flash="k1.label"]'), 'the changed label does not flash on the canvas');
      await h.shot(`${h.size}-live-reload`);
      await sleep(2200);
      check(!(await h.rect('.lane-block.flash')), 'the flash did not end');
      // ...while a real change adds one version, holding what is now on disk.
      const added = names().filter((f) => !before.includes(f));
      check(added.length === 1 && fs.readFileSync(path.join(hist, added[0]), 'utf8') === fs.readFileSync(file, 'utf8'), `the outside change added ${added.length} history version(s)${added.length === 1 ? ', not the file on disk' : ''}`);
      await h.undo();
      const d = await h.saved();
      check(JSON.stringify(d) === JSON.stringify(baseDoc), 'one undo did not restore the state before the reload');
      return `reloaded; flashed ${flashing.length} items (k1.label on canvas and lane, k2 on the track); one undo restored and saved; an unknown /api route is a 404; an unchanged write adds no history, a real one adds one version`;
    },
  },
  {
    name: 'legacy-write',
    // 1g: an outside write of an old-style caption field shows up as a text, with a notice.
    async run(h) {
      await h.open();
      const legacy = structuredClone(baseDoc);
      legacy.clips.find((c) => c.id === 'k3').caption = 'an *old* habit';
      fs.writeFileSync(file, JSON.stringify(legacy, null, 2) + '\n');
      await h.page.waitFor(`!!__studio.edit.texts.find((t) => t.id === 'k3.caption')`, {what: 'the legacy caption as a text'});
      await sleep(200);
      const t = await h.page.evaluate(`__studio.edit.texts.find((t) => t.id === 'k3.caption')`);
      check(t.kind === 'caption' && t.clip === 'k3' && t.text === 'an *old* habit', `k3.caption: ${JSON.stringify(t)}`);
      check(!(await h.page.evaluate(`'caption' in __studio.edit.clips.find((c) => c.id === 'k3')`)), 'the clip kept its old field');
      check(await h.rect('[data-lane-id="k3.caption"]'), 'the lane does not show it');
      const notice = await h.text('.toast');
      check(notice?.includes('an old-style field was turned into text k3.caption'), `the notice: ${notice}`);
      return 'clip k3 "caption" field → text k3.caption on the lane, with a notice';
    },
  },
  {
    name: 'bad-doc',
    // An edit.json written by hand (or by Claude) that the Player can't take must not stop the editor:
    // no fps and a width of 0 (the page went blank) read as 30 fps and 1080 wide, with a notice naming
    // both; an fps of 0 with no clips (the timeline's ruler counted forever) loads; a clip that runs
    // for 28 hours draws a ruler of at most about 2000 ticks. Clip numbers written wrong (a string in,
    // a null out, a null clip, a string or 0 speed: the timeline threw on them and the page went blank)
    // read as numbers, with a notice, and the selected clip's Inspector and chat line show them. And
    // anything still left that breaks the editor (a src that is a number) shows what went wrong while
    // the top bar, the project list and the chat keep working; fixing edit.json brings the editor back.
    async run(h) {
      await h.open();
      // Each doc carries its own notes, so a wait can't be met by the doc before it.
      const noFps = {...structuredClone(baseDoc), notes: 'no fps, width 0'};
      delete noFps.fps;
      noFps.width = 0;
      fs.writeFileSync(file, JSON.stringify(noFps, null, 2) + '\n');
      await h.page.waitFor(`__studio.edit.notes === 'no fps, width 0' && __studio.edit.fps === 30 && __studio.edit.width === 1080`, {what: 'the doc without fps and with width 0, read as 30 fps and 1080 wide'});
      await sleep(300);
      const notice = await h.text('.toast');
      check(notice?.includes('fps was missing; used 30') && notice.includes('width was 0; used 1080') && !notice.includes('Old-style'), `the notice: ${notice}`);
      check(await h.page.evaluate(`!!(__studio.player && document.querySelector('.player-wrap video'))`), 'no Player with its video on the page');
      const zero = {...structuredClone(baseDoc), notes: 'fps 0, no clips', fps: 0, clips: [], texts: []};
      fs.writeFileSync(file, JSON.stringify(zero, null, 2) + '\n');
      await h.page.waitFor(`__studio.edit.notes === 'fps 0, no clips' && __studio.edit.fps === 30`, {what: 'the doc with fps 0 and no clips'});
      // (__studio.edit is set before React draws the doc: wait for the drawn page too.)
      await h.page.waitFor(`!!document.querySelector('.player-empty') && !document.querySelector('.timeline .clip')`, {what: 'the empty editor for the doc with no clips'});
      const long = {...structuredClone(baseDoc), notes: '28 hours'};
      long.clips[0].out = 1e5;
      fs.writeFileSync(file, JSON.stringify(long, null, 2) + '\n');
      await h.page.waitFor(`__studio.edit.notes === '28 hours' && __studio.edit.clips[0]?.out === 1e5`, {what: 'the 28-hour clip'});
      await sleep(300);
      const ticks = await h.page.evaluate(`document.querySelectorAll('.ruler .tick').length`);
      check(ticks > 0 && ticks <= 2002, `the ruler of a 28-hour clip has ${ticks} ticks`);

      // Clip numbers written wrong.
      const nums = {...structuredClone(baseDoc), notes: 'clip numbers'};
      nums.clips[1].in = '0.5'; // k1
      nums.clips[2].speed = '1.5'; // k2 (was 2)
      nums.clips[3].out = null; // k3
      nums.clips[4].speed = 0; // k4
      nums.clips.splice(5, 0, null);
      fs.writeFileSync(file, JSON.stringify(nums, null, 2) + '\n');
      await h.page.waitFor(`document.querySelectorAll('.timeline .clip').length === 9 && !!document.querySelector('.player-wrap video') && __studio.edit.notes === 'clip numbers'`, {what: 'the doc with clip numbers written wrong, drawn'});
      await sleep(300);
      check(!(await h.rect('[data-editor-failed]')), 'the editor failed on the clip numbers');
      const fixed = await h.page.evaluate(`__studio.edit.clips.slice(1, 5).map((c) => [c.id, c.in, c.out, c.speed ?? null])`);
      check(JSON.stringify(fixed) === JSON.stringify([['k1', 0.5, 2, null], ['k2', 0, 4, 1.5], ['k3', 0, 2, null], ['k4', 0, 2.5, null]]), `the clips: ${JSON.stringify(fixed)}`);
      const numNotice = await h.text('.toast');
      for (const w of ['clip k1: "in" was "0.5"; read as 0.5', 'clip k2: "speed" was "1.5"; read as 1.5', 'clip k3: "out" was null; set to 2', 'clip k4: "speed" was 0; left out', 'clips[5] was null, not a clip; left out']) {
        check(numNotice?.includes(w), `the notice lacks "${w}": ${numNotice}`);
      }
      await h.clickOn('.timeline .clip[data-clip-id="k1"]');
      await h.page.waitFor(`__studio.selection?.id === 'k1'`, {what: 'k1 selected'});
      await sleep(150);
      const inField = await h.page.evaluate(`document.querySelector('[data-field="in"]')?.value`);
      check(inField === '0.5', `the Inspector's In field shows ${inField}`);
      const ctx = await h.page.evaluate(`__studio.context`);
      check(ctx.includes('clip k1 (raw/black.mp4 0.50–2.00s'), `the chat line: ${ctx.slice(0, 300)}`);

      // Something normalizing doesn't fix: a src that is a number (the editor builds its URL).
      const broken = {...structuredClone(baseDoc), notes: 'src 7'};
      broken.clips[0].src = 7;
      fs.writeFileSync(file, JSON.stringify(broken, null, 2) + '\n');
      await h.page.waitFor(`!!document.querySelector('[data-editor-failed]')`, {what: 'the editor saying it failed'});
      const msg = await h.text('[data-editor-failed]');
      check(msg?.includes(`Studio can't show ${project}:`) && msg.includes('split'), `the message: ${msg}`);
      check(await h.rect('.topbar .tb-home') && await h.rect('.pp-trigger'), 'the way Home or the project picker went');
      check((await h.page.evaluate(`fetch('/api/projects').then((r) => r.status)`)) === 200, 'the project list fails');
      check(await h.page.evaluate(`document.querySelector('aside.chat')?.checkVisibility({visibilityProperty: true})`), 'the chat panel went');
      await h.shot(`${h.size}-bad-doc-failed`);
      // Fixed on disk: the editor comes back by itself.
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'fixed'}, null, 2) + '\n');
      await h.page.waitFor(`!document.querySelector('[data-editor-failed]') && !!document.querySelector('.player-wrap video') && document.querySelectorAll('.timeline .clip').length === 9 && window.__studio?.edit?.notes === 'fixed'`, {what: 'the editor back after the fix'});
      // The editor's error, and React's report of it, were expected; any other page error still fails.
      let expected = 0;
      for (let i = h.page.errors.length - 1; i >= 0; i--) {
        if (String(h.page.errors[i]).includes('rel.split is not a function')) {
          h.page.errors.splice(i, 1);
          expected++;
        }
      }
      check(expected > 0, 'the page logged no error for the src of 7, so the boundary was not what showed the message');
      return `no fps and width 0 → 30 fps, 1080 wide, with a notice naming both; fps 0 with no clips loads; a 28-hour clip draws ${ticks} ruler ticks; wrong clip numbers read as numbers with a notice; a src of 7 shows what failed with the rest of Studio up, and the fix on disk brings the editor back`;
    },
  },
  {
    name: 'player-error',
    // A throw inside the composition (a zoom whose focus point isn't a number) stops only the video preview: it says
    // what failed, the timeline and panels keep working, and typing on the video is off. A change that
    // doesn't fix it (a nudge) mounts a fresh preview, which fails the same way on its first draw: that
    // is caught too. The change that fixes it (here the file fixed on disk) brings a fresh preview back,
    // at the editor's frame, with typing.
    async run(h) {
      await h.open();
      const bad = {...structuredClone(baseDoc), notes: 'zoom focus [object]'};
      bad.clips[0].zoom = brokenZoom();
      fs.writeFileSync(file, JSON.stringify(bad, null, 2) + '\n');
      await h.page.waitFor(`!!document.querySelector('[data-player-failed]')`, {what: 'the preview saying it failed'});
      const msg = await h.text('[data-player-failed]');
      check(msg?.includes(PREVIEW_FAULT), `the message: ${msg}`);
      check(!(await h.rect('[data-editor-failed]')) && await h.rect('.timeline .clip'), 'the rest of the editor went');
      await h.shot(`${h.size}-player-error`);
      await previewTypingOff(h, 'the preview failed');
      // A change that doesn't fix it: ⌥→ nudges k1.label (selected above).
      await h.page.evaluate('window.__failedPlayer = __studio.player; true');
      await h.page.key('ArrowRight', 1);
      await h.page.waitFor('!!__studio.player && __studio.player !== window.__failedPlayer', {what: 'a fresh preview for the nudge'});
      await h.saved();
      check(textOf(disk(), 'k1.label').x != null, 'the nudge was not saved');
      check(await h.rect('[data-player-failed]'), 'the fresh preview did not fail on the same box');
      await previewTypingOff(h, 'after a change that did not fix it');
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'fixed'}, null, 2) + '\n');
      await previewBack(h, 'fixed');
      await sleep(300);
      // The fresh preview is where the editor is (the playhead was moved into k1.label while it was down).
      const [shown, at] = await h.page.evaluate('[__studio.player.getCurrentFrame(), __studio.frame]');
      check(at > 0 && shown === at, `the fresh preview shows frame ${shown}, the editor is at ${at}`);
      await previewTypingOn(h, 'after the fix');
      const expected = dropPageErrors(h, PREVIEW_FAULT);
      check(expected === 2, `${expected} page errors for 2 failed previews: one failed more than once`);
      return `a zoom focus that isn't a number stopped the preview with "${msg.slice(0, 70)}…", the rest stayed up, typing was off; a nudge that left the zoom mounted a fresh preview that failed again, caught; the fix on disk brought a fresh preview at the editor's frame ${at} and typing back (${expected} expected page errors)`;
    },
  },
  {
    name: 'player-error-at-open',
    // The same throw with the bad zoom already in the file when the editor opens: the preview fails on
    // its first draw, which is caught the same way (typing off), and the fix brings it back.
    async run(h) {
      const bad = {...structuredClone(baseDoc), notes: 'zoom focus [object] at open'};
      bad.clips[0].zoom = brokenZoom();
      await h.open({doc: bad});
      await h.page.waitFor(`!!document.querySelector('[data-player-failed]')`, {what: 'the preview saying it failed'});
      await previewTypingOff(h, 'the preview failed as the editor opened');
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'fixed at open'}, null, 2) + '\n');
      await previewBack(h, 'fixed at open');
      await previewTypingOn(h, 'after the fix');
      const expected = dropPageErrors(h, PREVIEW_FAULT);
      check(expected === 1, `${expected} page errors for 1 failed preview: it failed more than once`);
      return `a zoom focus that isn't a number in the file at open stopped the preview, typing was off, and the fix on disk brought it back with typing (${expected} expected page errors)`;
    },
  },
  {
    name: 'player-error-typing',
    // Typing on an empty caption seeks into its window, where k1's zoom focus isn't a number: the preview
    // fails, and typing ends, which deletes the empty caption. The preview fails once: the doc it failed on
    // already lacks the caption, so no fresh preview is mounted for the deletion (one would fail again
    // on the same clip, as it is seeked back to the editor's frame).
    async run(h) {
      const doc = {...structuredClone(baseDoc), notes: 'an empty caption over a bad zoom'};
      const lens = doc.clips.slice(0, 4).map((c) => Math.round(((c.out - c.in) / (c.speed ?? 1)) * doc.fps));
      check(doc.fps === 30 && lens.join() === '72,60,60,60', `the base project changed (clip frames ${lens}): this scenario needs k1 at frames 72-131, k2 at 132-191, k3 at 192-251`);
      // k1's zoom focus isn't a number. An empty caption at frames 66-161 (k0's end, k1, then k2). Clips are
      // mounted 30 frames early (premountFor), so k1 is drawn only at frames 42-131 (k3 from 162).
      doc.clips[1].zoom = brokenZoom();
      doc.texts.push({id: 'free.empty', kind: 'caption', start: 2.2, dur: 3.2, text: ''});
      await h.open({doc});
      await h.seek(150); // inside the caption's window, on k2
      await h.clickOn('[data-lane-id="free.empty"]'); // selects it (the playhead is inside: no seek)
      await h.seek(170); // outside its window, so typing seeks to 66 + 8, on k1
      check(!(await h.rect('[data-player-failed]')), 'the preview failed before typing');
      await h.page.evaluate('window.__playerBefore = __studio.player; true');
      await h.page.key('Enter');
      await h.page.waitFor(`!!document.querySelector('[data-player-failed]')`, {what: 'the preview failing as typing seeks into the bad box'});
      await sleep(1200);
      check(!(await h.page.evaluate('__studio.typing')), 'typing is still on');
      check(!(await h.edit()).texts.some((t) => t.id === 'free.empty'), 'the empty caption was kept');
      check(await h.rect('[data-player-failed]'), 'the preview is no longer saying it failed');
      check(await h.page.evaluate('__studio.player === window.__playerBefore'), 'a fresh preview was mounted for the deletion');
      const n = dropPageErrors(h, PREVIEW_FAULT);
      check(n === 1, `the preview failed ${n} times`);
      return 'typing an empty caption into a bad zoom failed the preview once; typing ended, the caption went, and no fresh preview was mounted for that';
    },
  },
  {
    name: 'popup-edit',
    // A popup is a block like the others: a click on its window selects it (an outline around the
    // window, the text panel with its Title bar and Button fields, the chat line); a drag moves it by
    // the pointer's movement; a double-click on the title bar types into it; a corner handle scales
    // the window (its width on screen grows by the size once, around its centre, not squared); a side
    // handle changes only its width, and the edge lands on the pointer. Each is one undo step.
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.texts.splice(doc.texts.findIndex((t) => t.id === 'title'), 0, {id: 'k3.popup', kind: 'popup', clip: 'k3', start: 0.25, dur: 1.5, text: 'free *pizza*', bar: 'Heads up', button: 'Nice'});
      // A second window, high above the first, for a starred word in a title bar.
      doc.texts.splice(doc.texts.findIndex((t) => t.id === 'title'), 0, {id: 'k3.note', kind: 'popup', clip: 'k3', start: 0.25, dur: 1.5, text: 'x', bar: 'Heads *up*', y: 0.1});
      await h.open({doc});
      const f = clipSpans(doc).find((s) => s.clip.id === 'k3').from + 8 + 14; // open and still, the cursor on its way
      await h.seek(f);
      const boxSel = '.player-wrap [data-text-id="k3.popup"] [data-text-box]';
      const b0 = await h.rect(boxSel);
      check(b0 && b0.width > 0, 'the popup is not on screen');
      const {reported: s} = await h.scale();
      // 610 px with its padding inside (border-box), as the render draws it.
      check(Math.abs(b0.width / s - 610) < 1, `the window is ${(b0.width / s).toFixed(1)} px wide, not 610`);
      // A *starred* word is blue on the grey window and yellow on the blue title bar (not the look's
      // yellow, which is lost on the grey).
      const starColor = (id, part, word) => h.page.evaluate(`(() => { const el = [...document.querySelectorAll('.player-wrap [data-text-id="${id}"] [data-text-part="${part}"] span')].find((x) => x.textContent === ${JSON.stringify(word)}); return el ? getComputedStyle(el).color : null; })()`);
      const [inBody, inBar] = [await starColor('k3.popup', 'text', 'pizza'), await starColor('k3.note', 'bar', 'up')];
      check(inBody === 'rgb(31, 85, 214)' && inBar === 'rgb(255, 225, 77)', `starred words: ${inBody} in the window, ${inBar} in the title bar`);
      // A click on the window, away from its words and from the handles (once it is selected).
      const grab = {x: b0.x + 0.15 * b0.width, y: b0.y + 0.85 * b0.height};
      await h.page.click(grab.x, grab.y);
      await sleep(150);
      const st = await h.state();
      check(st.selection?.kind === 'text' && st.selection.id === 'k3.popup', `the click selected ${JSON.stringify(st.selection)}`);
      const o = await h.rect('[data-outline="k3.popup"]');
      // (Outlines sit 4 screen px outside the box.)
      check(o && Math.abs(o.x - (b0.x - 4)) <= 1 && Math.abs(o.y - (b0.y - 4)) <= 1 && Math.abs(o.width - (b0.width + 8)) <= 1 && Math.abs(o.height - (b0.height + 8)) <= 1, `the outline ${JSON.stringify(o)} is not around the window ${JSON.stringify(b0)}`);
      check((await h.value('[data-field="bar"]')) === 'Heads up' && (await h.value('[data-field="button"]')) === 'Nice', 'the text panel lacks the Title bar and Button fields');
      check(st.context.includes('selected=text k3.popup (popup "free *pizza*", on k3 +0.25s for 1.5s'), `context line: ${st.context}`);
      await h.shot(`${h.size}-popup-select`);

      // Move.
      const [dx, dy] = [41, -37];
      await h.page.drag(grab.x, grab.y, grab.x + dx, grab.y + dy, {steps: 14, modifiers: 4});
      let t = textOf(await h.saved(), 'k3.popup');
      const b1 = await h.rect(boxSel);
      check(Math.abs(b1.x - b0.x - dx) <= s + 0.5 && Math.abs(b1.y - b0.y - dy) <= s + 0.5, `the window moved by (${(b1.x - b0.x).toFixed(1)}, ${(b1.y - b0.y).toFixed(1)}), the pointer by (${dx}, ${dy})`);
      check(t.x != null && t.y != null && t.w === undefined && t.scale === undefined, `a move wrote ${JSON.stringify(t)}`);
      await h.undo();
      t = textOf(await h.saved(), 'k3.popup');
      check(t.x === undefined && t.y === undefined, `one undo left ${JSON.stringify(t)}`);

      // Type into the title bar.
      const bar = await h.line('k3.popup', 'bar');
      await h.page.dblclick(bar.cx, bar.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k3.popup:bar'`, {what: 'the typing box on the title bar'});
      await sleep(150);
      const typed = await h.page.evaluate(`(() => { const el = document.querySelector('[data-typing]'); const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width}; })()`);
      const off = Math.max(Math.abs(typed.x - bar.x), Math.abs(typed.y - bar.y), Math.abs(typed.width - bar.width)) / s;
      check(off <= 3, `the typing box is ${off.toFixed(1)} px off the title bar's words`);
      await h.page.key('a', 4, ['selectAll']);
      await h.page.type('Psst');
      await h.page.key('Escape');
      t = textOf(await h.saved(), 'k3.popup');
      check(t.bar === 'Psst' && t.text === 'free *pizza*' && t.button === 'Nice', `after typing: ${JSON.stringify(t)}`);
      check((await h.text(`${boxSel} [data-text-part="bar"]`)) === 'Psst', 'the title bar does not show the new words');
      await h.undo();
      check(textOf(await h.saved(), 'k3.popup').bar === 'Heads up', 'one undo did not restore the title bar');

      // Corner: scale.
      await h.page.click(grab.x, grab.y);
      await sleep(120);
      const se = await h.rect('[data-handle="se"]');
      await h.page.drag(se.cx, se.cy, se.cx + 40, se.cy + 30, {steps: 10, modifiers: 4});
      t = textOf(await h.saved(), 'k3.popup');
      const b2 = await h.rect(boxSel);
      check(t.scale > 1.05, `after the corner drag: ${JSON.stringify(t)}`);
      check(Math.abs(b2.width / b0.width - t.scale) < 0.01, `the window grew ${(b2.width / b0.width).toFixed(3)}x for a size of ${t.scale}`);
      check(Math.abs(b2.cx - b0.cx) <= 1.5 && Math.abs(b2.y - b0.y) <= 1.5, `the window did not grow around its top centre (${JSON.stringify(b0)} → ${JSON.stringify(b2)})`);
      const k = t.scale;
      await h.undo();
      t = textOf(await h.saved(), 'k3.popup');
      check(t.scale === undefined && t.w === undefined, `one undo left ${JSON.stringify(t)}`);

      // Side: width only; the window's right edge follows the pointer, from the first move.
      await h.page.click(grab.x, grab.y);
      await sleep(120);
      const e = await h.rect('[data-handle="e"]');
      check(Math.abs(e.cx - (b0.x + b0.width + 4)) <= 1, `the right handle is at ${e.cx.toFixed(1)}, the window's edge at ${(b0.x + b0.width).toFixed(1)} (handles sit on the outline, 4 px out)`);
      await h.page.drag(e.cx, e.cy, e.cx + 60, e.cy, {steps: 10, modifiers: 4});
      t = textOf(await h.saved(), 'k3.popup');
      const b3 = await h.rect(boxSel);
      check(t.scale === undefined && t.w > 610 / 1080, `after the side drag: ${JSON.stringify(t)}`);
      check(Math.abs(b3.x + b3.width - (e.cx + 60)) <= 1 && Math.abs(b3.cx - b0.cx) <= 1, `the window's right edge is at ${(b3.x + b3.width).toFixed(1)}, the pointer at ${(e.cx + 60).toFixed(1)}; centre ${b0.cx.toFixed(1)} → ${b3.cx.toFixed(1)}`);
      await h.shot(`${h.size}-popup-wide`);
      await h.undo();
      t = textOf(await h.saved(), 'k3.popup');
      check(t.w === undefined && t.x === undefined, `one undo after the side drag left ${JSON.stringify(t)}`);
      return `click → outline around the 610 px window, Title bar/Button fields, context; move follows the pointer; title bar typed and undone; corner → ${(b2.width / b0.width).toFixed(3)}x for size ${k}; side → right edge on the pointer, undone`;
    },
  },
  {
    name: 'clip-title',
    // A clip's own title and popup: Title and Popup in the clip panel's "Add text" menu make <clip>.title
    // (from the clip's start, 2 s) and <clip>.popup (0.25 s in, 2 s), each on the lane; deleting an
    // earlier clip moves them with their clip; the title draws over the clip words.
    async run(h) {
      // Opens the menu and picks the kind, with real clicks.
      const addText = async (kind) => {
        await h.panel('Words on this clip');
        await h.clickOn('[data-panel="clip"] .add-menu-btn');
        await h.clickOn(`[data-panel="clip"] .add-menu-list.open .k-${kind}`);
      };
      await h.open();
      await h.clickOn('.clip[data-clip-id="k5"]');
      await addText('title');
      check((await h.state()).selection?.id === 'k5.title', 'the new title is not selected');
      await h.clickOn('.clip[data-clip-id="k5"]'); // (the new text took the selection)
      await addText('popup');
      let d = await h.saved();
      const title = textOf(d, 'k5.title');
      const popup = textOf(d, 'k5.popup');
      check(title && title.kind === 'title' && title.clip === 'k5' && title.dur === 2 && title.start === undefined, `k5.title: ${JSON.stringify(title)}`);
      check(popup && popup.kind === 'popup' && popup.clip === 'k5' && popup.start === 0.25 && popup.dur === 2, `k5.popup: ${JSON.stringify(popup)}`);
      // A second title on k5: k5.title is taken, so it gets an id of its own.
      await h.clickOn('.clip[data-clip-id="k5"]');
      await addText('title');
      const second = (await h.state()).selection?.id;
      d = await h.saved();
      check(second && second !== 'k5.title' && /^t/.test(second) && textOf(d, second)?.clip === 'k5' && textOf(d, second)?.kind === 'title', `a second Title on k5 made ${second}: ${JSON.stringify(textOf(d, second))}`);
      await h.undo();
      d = await h.saved();
      check(!textOf(d, second) && textOf(d, 'k5.title'), 'one undo did not take the second title away');
      const ids = d.texts.map((t) => t.id);
      check(ids.indexOf('k5.popup') < ids.indexOf('title') && ids.indexOf('k5.title') > ids.indexOf('title') && ids.indexOf('k5.title') < ids.indexOf('end'), `stacking: ${ids.join(', ')}`);
      const k5 = (doc) => clipSpans(doc).find((s) => s.clip.id === 'k5').from;
      check(textWindow(d, title).from === k5(d) && textWindow(d, title).len === 60, `k5.title plays at ${JSON.stringify(textWindow(d, title))}, k5 at ${k5(d)}`);
      check(await h.rect('[data-lane-id="k5.title"]') && await h.rect('[data-lane-id="k5.popup"]'), 'the lane does not show the new title and popup');
      // On the canvas, 20 frames into k5: the title is up, over the caption.
      await h.seek(k5(d) + 20);
      check(await h.block('k5.title'), 'the clip title is not on screen');
      const order = await h.page.evaluate(`(() => { const a = document.querySelector('.player-wrap [data-text-id="k5.caption"]'); const b = document.querySelector('.player-wrap [data-text-id="k5.title"]'); return a && b ? !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) : null; })()`);
      check(order === true, `the title is not drawn after (over) the caption (${order})`);
      await h.shot(`${h.size}-clip-title`);
      // Delete k2: k5 and its title and popup play 60 frames earlier.
      await h.clickOn('.clip[data-clip-id="k2"]');
      await h.page.key('Backspace');
      const after = await h.saved();
      const shift = k5(d) - k5(after);
      check(shift === 60 && textWindow(after, textOf(after, 'k5.title')).from === k5(after) && textWindow(after, textOf(after, 'k5.popup')).from === k5(after) + 8, `after deleting k2: k5 at ${k5(after)} (moved ${shift}), title at ${textWindow(after, textOf(after, 'k5.title'))?.from}, popup at ${textWindow(after, textOf(after, 'k5.popup'))?.from}`);
      return 'clip panel Add text › Title → k5.title (2 s from the clip start, over the clip words), Popup → k5.popup (0.25 s in, 2 s); a second title gets its own id; both on the lane; they move with k5 when k2 is deleted';
    },
  },
  {
    name: 'popup-more',
    // A popup with a size but no width sits where the unaligned one does whatever its align (its
    // default width grows with its size). A corner drag on one aligned left keeps its left edge (the
    // anchor). Typing on a scaled popup shows the words at the window's size, and the title bar starts
    // with the words it shows (its default); left as they were, or emptied, they write nothing, and a
    // bar set to the default words, typed into and left as it was, is no undo step. Typing never
    // deletes a popup: not typing into the title bar of one whose message is empty, not leaving that
    // message empty, and not emptying a message that had words (its bar and button still show, and
    // name it on the lane).
    async run(h) {
      const doc = structuredClone(baseDoc);
      const pop = (id, clip, extra) => ({id, kind: 'popup', clip, start: 0.25, dur: 1.5, text: 'hi', ...extra});
      doc.texts.splice(doc.texts.findIndex((t) => t.id === 'title'), 0,
        pop('k3.c', 'k3', {scale: 1.2, y: 0.05}), pop('k3.l', 'k3', {scale: 1.2, align: 'left', y: 0.35}), pop('k3.r', 'k3', {scale: 1.2, align: 'right', y: 0.65}),
        pop('k4.e', 'k4', {text: ''}), pop('k5.f', 'k5', {font: 'Special Elite'}), pop('k2.d', 'k2', {bar: 'A friendly reminder'}));
      await h.open({doc});
      const at = (clip) => clipSpans(doc).find((s) => s.clip.id === clip).from + 8 + 14; // open and still
      await h.seek(at('k3'));
      const box = (id) => h.rect(`.player-wrap [data-text-id="${id}"] [data-text-box]`);
      const [c, l, r] = [await box('k3.c'), await box('k3.l'), await box('k3.r')];
      const {reported: s} = await h.scale();
      check(Math.abs(c.width / s - 610 * 1.2) < 1.5, `the window at size 1.2 is ${(c.width / s).toFixed(1)} px wide, not ${610 * 1.2}`);
      check(Math.abs(l.x - c.x) <= 1 && Math.abs(r.x - c.x) <= 1 && Math.abs(l.width - c.width) <= 1 && Math.abs(r.width - c.width) <= 1, `align moved the window: unaligned ${c.x.toFixed(1)}+${c.width.toFixed(1)}, left ${l.x.toFixed(1)}+${l.width.toFixed(1)}, right ${r.x.toFixed(1)}+${r.width.toFixed(1)}`);

      // Corner drag on the left-aligned one: its left and top edges stay.
      await h.page.click(l.x + 0.15 * l.width, l.y + 0.85 * l.height);
      await sleep(150);
      check((await h.state()).selection?.id === 'k3.l', `the click selected ${JSON.stringify((await h.state()).selection)}`);
      const se = await h.rect('[data-handle="se"]');
      await h.page.drag(se.cx, se.cy, se.cx + 50, se.cy + 40, {steps: 10, modifiers: 4});
      let t = textOf(await h.saved(), 'k3.l');
      const l2 = await box('k3.l');
      check(t.scale > 1.25, `after the corner drag: ${JSON.stringify(t)}`);
      check(Math.abs(l2.x - l.x) <= 1.5 && Math.abs(l2.y - l.y) <= 1.5, `the left-aligned window's anchor moved: ${l.x.toFixed(1)},${l.y.toFixed(1)} → ${l2.x.toFixed(1)},${l2.y.toFixed(1)}`);
      await h.undo();
      t = textOf(await h.saved(), 'k3.l');
      check(t.scale === 1.2 && t.x === undefined && t.w === undefined, `one undo left ${JSON.stringify(t)}`);

      // Typing on the scaled one: the title bar's own words, at its size.
      const bar = await h.line('k3.c', 'bar');
      await h.page.dblclick(bar.cx, bar.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k3.c:bar'`, {what: 'the typing box on the scaled popup\'s title bar'});
      await sleep(150);
      const typed = await h.page.evaluate(`(() => { const el = document.querySelector('[data-typing]'); const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height, text: el.textContent}; })()`);
      check(typed.text === 'A friendly reminder', `the typing box starts with ${JSON.stringify(typed.text)}, not the words the title bar shows`);
      const off = Math.max(Math.abs(typed.x - bar.x), Math.abs(typed.y - bar.y), Math.abs(typed.width - bar.width), Math.abs(typed.height - bar.height)) / s;
      check(off <= 3, `on a popup at size 1.2 the typed words are ${off.toFixed(1)} px off the title bar's (typed ${JSON.stringify(typed)}, bar ${JSON.stringify(bar)})`);
      await h.page.key('Escape');
      await sleep(200);
      t = textOf(await h.saved(), 'k3.c');
      check(!('bar' in t), `leaving the title bar's words as they were wrote ${JSON.stringify(t)}`);

      // A popup in a font with no bold: its title bar takes a weight the font has, not a faked bold.
      await h.seek(at('k5'));
      const barWeight = await h.page.evaluate(`getComputedStyle(document.querySelector('.player-wrap [data-text-id="k5.f"] [data-text-part="bar"]')).fontWeight`);
      check(barWeight === '400', `the title bar of a popup in Special Elite (which has only 400) is weight ${barWeight}`);

      // The popup with no message: Enter types into that message, and leaving it empty keeps the popup;
      // typing into its title bar keeps it; emptied, the bar writes nothing.
      await h.seek(at('k4'));
      await h.clickOn('[data-lane-id="k4.e"]');
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k4.e:text'`, {what: "the typing box on the empty popup's message"});
      await h.page.key('Escape');
      await sleep(200);
      check(!!textOf(await h.saved(), 'k4.e'), 'Enter then Esc on the popup with no message deleted it');
      const ebar = await h.line('k4.e', 'bar');
      await h.page.dblclick(ebar.cx, ebar.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k4.e:bar'`, {what: 'the typing box on the empty popup\'s title bar'});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.type('Hey');
      await h.page.key('Escape');
      t = textOf(await h.saved(), 'k4.e');
      check(t && t.bar === 'Hey' && t.text === '', `after typing into the title bar of the popup with no message: ${JSON.stringify(t)}`);
      check(await h.text('[data-lane-id="k4.e"]') !== null && !(await h.text('[data-lane-id="k4.e"]')).includes('(empty)'), `the lane calls it ${await h.text('[data-lane-id="k4.e"]')}`);
      const ebar2 = await h.line('k4.e', 'bar');
      await h.page.dblclick(ebar2.cx, ebar2.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k4.e:bar'`, {what: 'the typing box again'});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.key('Backspace');
      await h.page.key('Escape');
      t = textOf(await h.saved(), 'k4.e');
      check(t && !('bar' in t), `after emptying the title bar: ${JSON.stringify(t)}`);

      // A bar set to the default words, typed into and left as it was: no undo step, nothing written.
      await h.seek(at('k2'));
      const dbar = await h.line('k2.d', 'bar');
      const depth0 = (await h.state()).undoDepth;
      await h.page.dblclick(dbar.cx, dbar.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k2.d:bar'`, {what: "the typing box on k2.d's title bar"});
      await h.page.key('Escape');
      await sleep(200);
      t = textOf(await h.saved(), 'k2.d');
      check((await h.state()).undoDepth === depth0 && t.bar === 'A friendly reminder', `a bar of the default words left as it was: ${(await h.state()).undoDepth - depth0} undo steps, ${JSON.stringify(t)}`);

      // Emptying a message that had words keeps the popup, named on the lane by its bar and button.
      await h.seek(at('k3'));
      await h.clickOn('[data-lane-id="k3.c"]');
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k3.c:text'`, {what: "the typing box on k3.c's message"});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.key('Backspace');
      await h.page.key('Escape');
      await sleep(200);
      t = textOf(await h.saved(), 'k3.c');
      const named = await h.text('[data-lane-id="k3.c"]');
      check(t && t.text === '' && named?.includes('A friendly reminder / Thanks!'), `after emptying a popup's message: ${JSON.stringify(t)}, on the lane "${named}"`);
      return `size 1.2 without width: ${(c.width / s).toFixed(0)} px wide, the same place aligned left, right or not; a corner drag on the left-aligned one kept its anchor; typing on it ${off.toFixed(1)} px off its words, starting from the default; a title bar in Special Elite at weight ${barWeight}; the popup with no message kept through Enter and Esc, its bar typed then emptied; a default bar typed and left: no undo step; an emptied message kept the popup, named "${named}"`;
    },
  },
  {
    name: 'kind-change',
    // A new kind keeps the frames a text shows on (a title or popup lasts 2 s without a length, other
    // clip words run to their clip's end, so the length is written when that differs) and drops what
    // only the old kind had: a title's sub, a popup's title bar and button.
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.texts.splice(doc.texts.findIndex((t) => t.id === 'title'), 0,
        {id: 'k8.t', kind: 'title', clip: 'k8', text: 'act two', sub: 'later'},
        {id: 'k3.p', kind: 'popup', clip: 'k3', start: 0.25, dur: 1.5, text: 'hi', bar: 'Heads up', button: 'OK'});
      await h.open({doc});
      const change = async (id, kind) => {
        await h.clickOn(`[data-lane-id="${id}"]`);
        check((await h.state()).selection?.id === id, `clicking ${id} on the lane did not select it`);
        const before = textWindow(disk(), textOf(disk(), id));
        await h.setSelect('[data-panel="text"] select[data-field="kind"]', kind);
        const d = await h.saved();
        const t = textOf(d, id);
        check(t?.kind === kind, `${id} → ${kind}: ${JSON.stringify(t)}`);
        const w = textWindow(d, t);
        check(w && w.from === before.from && w.len === before.len, `${id} → ${kind} moved it from ${JSON.stringify(before)} to ${JSON.stringify(w)}`);
        return t;
      };
      const a = await change('k4.bubble', 'title'); // to its clip's end (2.33 s) → a title (2 s without a length)
      const b = await change('k8.t', 'caption'); // 2 s → a caption (to its clip's end without a length)
      check(!('sub' in b), `the caption kept the title's sub: ${JSON.stringify(b)}`);
      const c = await change('k3.p', 'label');
      check(!('bar' in c) && !('button' in c), `the label kept the popup's title bar and button: ${JSON.stringify(c)}`);
      return `k4.bubble → title kept its ${a.dur} s; k8.t → caption kept 2 s and dropped its sub; k3.p → label dropped its title bar and button`;
    },
  },
  {
    name: 'held-lines',
    // A caption repeated across a cut doesn't pop again, and a bold-look label repeated across a cut
    // doesn't rise again: splitting a clip (S) copies its whole-clip caption and label onto the second
    // half, and at the cut both are drawn settled, while a caption that starts there with other words
    // pops (opacity 0 on its first frame). Undo puts the clip back in one piece.
    async run(h) {
      const look = async (id, f) => {
        await h.seek(f);
        return h.page.evaluate(`(() => {
          const part = document.querySelector('.player-wrap [data-text-id="${id}"] [data-text-part="text"]');
          if (!part) return null;
          let o = 1;
          const tf = [];
          for (let el = part; el && el.closest('.player-wrap'); el = el.parentElement) {
            const cs = getComputedStyle(el);
            o *= parseFloat(cs.opacity);
            if (cs.transform !== 'none') tf.push(cs.transform);
            if (el.dataset.textId) break;
          }
          return {opacity: +o.toFixed(3), transforms: tf};
        })()`);
      };
      const settled = (l) => !!l && l.opacity === 1 && l.transforms.every((m) => m === 'matrix(1, 0, 0, 1, 0, 0)');
      const out = [];
      for (const style of ['clean', 'bold']) {
        const doc = {...structuredClone(baseDoc), style};
        await h.open({doc});
        const k6 = clipSpans(doc).find((s) => s.clip.id === 'k6').from; // 387
        // Control: k6.caption pops on its first frame (a different caption, k5's, ends there).
        const first = await look('k6.caption', k6);
        check(first && first.opacity === 0, `${style}: k6.caption on its first frame: ${JSON.stringify(first)} (it should pop from 0)`);
        if (style === 'bold') {
          const rise = await look('k6.label', k6);
          check(rise && rise.opacity === 0, `bold: k6.label on its first frame: ${JSON.stringify(rise)} (it should rise from 0)`);
        }
        await h.seek(k6 + 30);
        await h.page.key('s');
        const d = await h.saved();
        const copies = d.texts.filter((t) => t.clip === d.clips[7].id).map((t) => t);
        const cap = copies.find((t) => t.kind === 'caption');
        const lab = copies.find((t) => t.kind === 'label');
        check(d.clips.length === 10 && cap?.text === 'the *best* part' && lab?.text === 'lunch', `${style}: after the split, on ${d.clips[7].id}: ${JSON.stringify(copies)}`);
        const c = await look(cap.id, k6 + 30);
        const l = await look(lab.id, k6 + 30);
        check(settled(c), `${style}: the caption copy pops at the cut: ${JSON.stringify(c)}`);
        check(settled(l), `${style}: the label copy rises at the cut: ${JSON.stringify(l)}`);
        out.push(`${style}: caption ${first.opacity}→pops, copy settled at the cut; label copy settled`);
        await h.undo();
        check((await h.saved()).clips.length === 9, `${style}: undo did not put k6 back in one piece`);
      }
      return out.join('; ');
    },
  },
  {
    name: 'bold-look',
    // The bold look, chosen in the library's Styles: labels and captions in Montserrat 700, the title in
    // Inter 600 at 186 px.
    async run(h) {
      await h.open();
      await h.button('.asset-tabs', 'Styles');
      await h.clickOn('.style-tile[title="Use the bold style"]');
      const d = await h.saved();
      check(d.style === 'bold', `style on disk: ${d.style}`);
      await h.seek(40);
      const title = await h.page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('.player-wrap [data-text-id="title"] [data-text-part="text"]')); return s.fontFamily + ' ' + s.fontWeight + ' ' + s.fontSize; })()`);
      check(/Inter/.test(title) && title.includes(' 600 ') && title.endsWith('186px'), `the title: ${title}`);
      await h.seek(100);
      const label = await h.page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('.player-wrap [data-text-id="k1.label"] [data-text-part="time"]')); return s.fontFamily + ' ' + s.fontWeight + ' ' + s.fontSize; })()`);
      check(/Montserrat/.test(label) && label.includes(' 700 ') && label.endsWith('39px'), `the label: ${label}`);
      await h.seek(162); // k2, the caption
      const caption = await h.page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('.player-wrap [data-text-id="k2.caption"] [data-text-part="text"]')); return s.fontFamily + ' ' + s.fontWeight + ' ' + s.fontSize; })()`);
      check(/Montserrat/.test(caption) && caption.includes(' 700 ') && caption.endsWith('39px'), `the caption: ${caption}`);
      await h.page.waitFor('document.fonts.check("700 39px Montserrat")', {what: 'Montserrat 700 loaded'});
      await h.shot(`${h.size}-bold-look`);
      return `title ${title}; label ${label}; caption ${caption}`;
    },
  },
  {
    name: 'chat-turn',
    // 1g: a chat message (to the test stub, never Claude) first saves a change still waiting for its
    // autosave; the server keeps copies from before and after the turn; "Claude is editing…" shows
    // while it runs; the reply's edit live-reloads and flashes; "Undo this turn" puts the before copy
    // back as one undoable step, and asks first, naming what would be lost, when the edit changed
    // after the turn.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      const first = baseDoc.texts[0].id; // the stub's one edit: " (stub)" after the first text's words

      await h.clickOn('[data-lane-id="k6.caption"]');
      check((await h.state()).selection?.id === 'k6.caption', 'clicking the k6.caption block did not select it');
      const pending = await sendChat(h, 'make this caption bigger', 'ArrowRight');
      check(pending, 'the nudge had already saved when the message went out, so the save-before-send was not tested');
      await h.page.waitFor('!!document.querySelector("[data-claude-busy]")', {timeout: 3000, what: '"Claude is editing…"'});
      await h.shot(`${h.size}-chat-busy`);
      await h.page.waitFor(`__studio.edit.texts[0].text.endsWith('(stub)')`, {what: 'the stub edit live-reloading'});
      await sleep(150);
      check(await h.rect(`.lane-block.flash[data-lane-id="${first}"]`), `${first}, which the reply changed, does not flash on the lane`);
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 10000, what: 'the end of the turn'});
      await h.page.waitFor('!document.querySelector("[data-claude-busy]")', {timeout: 1000, what: '"Claude is editing…" to go away after the turn'});
      const reply = await h.page.evaluate(`[...document.querySelectorAll('.msg.assistant')].map((m) => m.textContent).join(' / ')`);
      check(reply.includes('Stub reply') && reply.includes('selected=text k6.caption'), `the reply does not echo the [studio] line naming the selection: ${reply.slice(0, 240)}`);
      const [turn] = await turnRows(h);
      const before = readTurn(turn);
      const after = readTurn(turn, true);
      const nudged = textOf(before, 'k6.caption').x;
      check(nudged != null && nudged !== textOf(baseDoc, 'k6.caption').x, 'the copy from before the turn misses the nudge made just before sending');
      check(textOf(after, first).text === `${textOf(before, first).text} (stub)`, 'the copy from after the turn lacks the reply\'s edit');
      await h.shot(`${h.size}-chat-turn`);

      // Nothing changed after the turn: one click, no question.
      await undoTurn(h, turn);
      check(!(await h.rect('[data-confirm]')), 'it asked before an undo that loses nothing');
      let d = await h.saved();
      check(canon(d) === canon(before), '"Undo this turn" did not restore the copy from before the turn');
      check((await h.text(`.msg.turn[data-turn="${turn}"]`)).includes('Turn undone'), 'the turn is not marked undone');
      await h.undo(); // the restore was one step: ⌘Z brings the turn back
      d = await h.saved();
      check(canon(d) === canon(after), 'one ⌘Z did not bring the undone turn back');

      // A second turn whose write comes last, right before the turn ends (before the watcher reports
      // it): its row shows only once the editor has loaded that write. Then a change of mine after
      // it: the undo asks first.
      await sendChat(h, 'add a bubble here (late write)');
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 2', {timeout: 10000, interval: 10, what: 'the end of the second turn'});
      const caught = await h.page.evaluate(`({text: __studio.edit.texts[0].text, dirty: __studio.dirty, banner: !!document.querySelector('.banner')})`);
      check(caught.text.endsWith('(stub) (stub)') && !caught.dirty && !caught.banner, `the second turn's row showed before the editor had its last write: ${JSON.stringify(caught)}`);
      const turn2 = (await turnRows(h))[1];
      const before2 = readTurn(turn2);
      await h.clickOn('[data-lane-id="k6.caption"]');
      await h.page.key('ArrowDown', 1);
      const mine = await h.saved();
      await undoTurn(h, turn2);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before the undo'});
      const asked = await h.text('[data-confirm]');
      check(asked.includes('k6.caption') && !asked.includes(first), `the question should name k6.caption only: ${asked}`);
      await h.shot(`${h.size}-chat-confirm`);
      await h.page.evaluate(`[...document.querySelectorAll('[data-confirm] button')].find((b) => b.textContent === 'Cancel').click(); true`);
      await sleep(600);
      check(!(await h.rect('[data-confirm]')) && canon(disk()) === canon(mine), 'Cancel changed the edit');
      await undoTurn(h, turn2);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question again'});
      await h.page.evaluate(`[...document.querySelectorAll('[data-confirm] button')].find((b) => b.textContent === 'Undo anyway').click(); true`);
      d = await h.saved();
      check(canon(d) === canon(before2), '"Undo anyway" did not restore the copy from before the second turn');
      return `saved a pending nudge before sending; turn ${turn} copies kept; "Claude is editing…" while it ran; reply named k6.caption; ${first} flashed; undo restored, ⌘Z re-applied; a turn ending on its write showed its row after the editor loaded it; after a later nudge it asked ("${asked.slice(0, 60)}…"), Cancel kept it, "Undo anyway" restored`;
    },
  },
  {
    name: 'typing-guards',
    // Typing never sticks or lands in the wrong line. A text that isn't on screen (after the video's
    // end, or no video at all) refuses typing and holds nothing; typing whose line leaves the screen
    // ends by itself and saves; emptying the line being typed into keeps typing on it; a typing
    // session that changes nothing adds no undo step and keeps redo.
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.texts.splice(0, 0, {id: 'late', kind: 'caption', start: Math.ceil(totalFrames(doc) / doc.fps) + 1, dur: 2, text: 'after the end'});
      await h.open({doc});
      // After the video's end: "Type on video" refuses, and an edit after it still saves.
      await h.clickOn('[data-panel="video"] .text-item[title="late"]');
      await h.clickOn('[data-panel="text"] .field-btn[title^="Type on the video"]');
      await sleep(200);
      let s = await h.state();
      check(!s.typing && !s.holding, `typing a text after the end: typing ${JSON.stringify(s.typing)}, holding ${s.holding}`);
      check((await h.text('.toast'))?.includes('not on screen'), `no notice for a text after the end (${await h.text('.toast')})`);
      await h.page.key('ArrowRight', 1);
      check(textOf(await h.saved(), 'late').x != null, 'a nudge after the refused typing did not save');
      // The line leaves the screen while typing (the playhead moves away): typing ends and saves.
      await h.seek(100);
      const g = await h.glyph('k1.label');
      await h.page.click(g.cx, g.cy);
      await sleep(120);
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:text'`, {what: 'typing on k1.label'});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.type('gone soon');
      await h.page.evaluate('__studio.player.seekTo(0); true');
      await h.page.waitFor('__studio.typing === null && !__studio.holding', {timeout: 3000, what: 'typing to end once its line left the screen'});
      check(textOf(await h.saved(), 'k1.label').text === 'gone soon', `after the line left the screen: ${JSON.stringify(textOf(disk(), 'k1.label'))}`);
      // Emptying the line being typed into: typing stays on it, and the new words go into it.
      await h.seek(100);
      const time = await h.line('k1.label', 'time');
      await h.page.dblclick(time.cx, time.cy);
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:time'`, {what: 'typing on the time line'});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.key('Backspace');
      await sleep(1200); // longer than the overlay waits before it ends typing on a line that's gone
      check((await h.typingOn()) === 'k1.label:time', `emptying the time line moved typing to ${await h.typingOn()}`);
      const emptied = textOf(await h.edit(), 'k1.label').time;
      check(emptied === '', `an emptied line reads as ${JSON.stringify(emptied)}, not ""`);
      await h.page.type('10:00 am');
      await h.page.key('Escape');
      let d = await h.saved();
      check(textOf(d, 'k1.label').time === '10:00 am' && textOf(d, 'k1.label').text === 'gone soon', `after retyping the time: ${JSON.stringify(textOf(d, 'k1.label'))}`);
      // A typing session that changes nothing (the same words typed over them): no undo step, redo kept.
      await h.undo();
      check(textOf(await h.saved(), 'k1.label').time === '9:57 am', 'undo did not take the new time back');
      const depth = (await h.state()).undoDepth;
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:text'`, {what: 'typing again'});
      await h.page.key('a', 4, ['selectAll']);
      await h.page.evaluate(`document.execCommand('insertText', false, 'gone soon'); true`);
      await h.page.key('Escape');
      await sleep(400);
      s = await h.state();
      check(s.undoDepth === depth && !s.dirty, `typing that changed nothing made ${s.undoDepth - depth} undo steps (unsaved changes: ${s.dirty})`);
      await h.page.key('z', 4 | 8); // ⇧⌘Z
      check(textOf(await h.saved(), 'k1.label').time === '10:00 am', 'redo did nothing after a typing session that changed nothing');
      // No video at all (no clips): "Type on video" refuses, and an edit after it still saves.
      const empty = {...structuredClone(baseDoc), clips: [], texts: baseDoc.texts.filter((t) => t.kind === 'title' || t.kind === 'end')};
      await h.open({doc: empty, player: false});
      await h.clickOn('[data-panel="video"] .text-item[title="title"]');
      await h.clickOn('[data-panel="text"] .field-btn[title^="Type on the video"]');
      await sleep(200);
      s = await h.state();
      check(!s.typing && !s.holding && (await h.text('.toast'))?.includes('Add a clip first'), `typing with no clips: typing ${JSON.stringify(s.typing)}, holding ${s.holding}, notice ${await h.text('.toast')}`);
      await h.typeInto('[data-panel="text"] textarea', ['no clips yet']);
      check(textOf(await h.saved(), 'title').text === 'no clips yet', 'an edit after the refused typing (no clips) did not save');
      return 'after the end and with no clips: refused with a notice, nothing held; line left the screen → typing ended and saved; emptied time line kept typing (→ "10:00 am"); same-words session: 0 undo steps, redo kept';
    },
  },
  {
    name: 'keep-mine-during-load',
    // "Load disk version", then "Keep mine" before that load has answered (it reads the media, which
    // can take seconds): yours stays on screen and in the file, the load's late answer is dropped, and
    // the next change saves as usual.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      const outside = {...disk(), notes: 'written while I nudge'};
      await h.page.key('ArrowRight', 1); // mine, not saved yet...
      fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n'); // ...when the file changes
      await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 5000, what: 'the banner'});
      const mine = await h.edit();
      const depth = (await h.state()).undoDepth;
      // The load's answer is held once the server has read the file (the disk version).
      const hold = await holdRequests(h, `${origin}/api/project/${project}`, 'Response'); // not /edit or /hash
      try {
        await h.button('.edit .banner', 'Load disk version');
        await until(() => hold.paused.length === 1, "the disk version's answer");
        await h.button('.edit .banner', 'Keep mine');
        await h.saved();
        check(canon(disk()) === canon(mine), '"Keep mine" did not save mine');
        await sleep(400); // its file event
        await hold.release(hold.paused[0]);
        await sleep(800);
      } finally {
        await hold.stop();
      }
      // Dropped, the answer adds no undo step and no "updated on disk" notice, whenever Keep mine's own
      // file event comes (a late one would load mine again, which the screen check alone can't tell).
      const depthNow = (await h.state()).undoDepth;
      const notice = await h.text('.toast');
      check(depthNow === depth && !notice?.includes('updated on disk'), `the load's late answer was applied (undo steps ${depth} → ${depthNow}; notice: ${notice})`);
      const shown = await h.edit();
      check(canon(shown) === canon(mine), `the load's late answer replaced mine on screen (notes: ${shown.notes})`);
      check(canon(disk()) === canon(mine), 'the file is no longer mine');
      check(!(await h.rect('.edit .banner')), 'the banner came back');
      await h.page.key('ArrowRight', 1);
      const d = await h.saved();
      check(textOf(d, 'k1.label').x === textOf(await h.edit(), 'k1.label').x && d.notes === mine.notes, 'the next change was not saved on mine');
      return '"Keep mine" while "Load disk version" was on its way: mine stayed on screen and in the file, and the next change saved';
    },
  },
  {
    name: 'load-disk-second-write',
    // "Load disk version", then a second outside write lands after the server has read the first, and
    // its file event is checked while the banner still asks: once the first loads, the second loads
    // too, so the screen ends on what is on disk, with no banner, nothing unsaved and the disk's hash.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      await h.page.key('ArrowRight', 1); // mine, not saved yet...
      fs.writeFileSync(file, JSON.stringify({...disk(), notes: 'first outside write'}, null, 2) + '\n'); // ...when the file changes
      await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 5000, what: 'the banner'});
      await sleep(400); // the first write's own file event, if it comes after the banner
      const hold = await holdLoadsAndChecks(h);
      try {
        await h.button('.edit .banner', 'Load disk version');
        const first = await hold.take('load', "the first write's answer"); // the server has read the first write
        fs.writeFileSync(file, JSON.stringify({...disk(), notes: 'second outside write'}, null, 2) + '\n');
        await until(() => hold.count('check') > 0, "the check of the second write's file event", 6000);
        await sleep(300);
        while (hold.count('check')) await hold.release(await hold.take('check', 'a check')); // the banner still up: nothing loads
        await sleep(250);
        await hold.release(first); // the first write, after the second's check
        await hold.drain(2500); // whatever follows, as it comes
      } finally {
        await hold.stop();
      }
      const shown = await h.edit();
      check(!(await h.rect('.edit .banner')), 'the banner is up');
      check(canon(shown) === canon(disk()), `the screen shows the ${shown.notes} over the ${disk().notes} on disk`);
      check(await h.page.evaluate(`!__studio.dirty && __studio.savedHash === ${JSON.stringify(hashOf(fs.readFileSync(file, 'utf8')))}`), "the editor is not on the disk's version (unsaved, or another hash)");
      return '"Load disk version" with a second write after the server read the first: the second loaded too; screen = disk, no banner';
    },
  },
  {
    name: 'save-conflict',
    // A save based on an older edit.json is refused (409), so a write by Claude that lands just before
    // the autosave (before the watcher reports it) is never overwritten: the banner asks. While it
    // asks, leaving for Home or another project is refused. "Keep mine" saves the editor's version;
    // "Load disk version" loads the file and clears redo. Leaving with a save pending saves it.
    async run(h) {
      await h.open();
      const url = `${origin}/api/project/${project}`;
      const cur = await (await fetch(url)).json();
      const changed = structuredClone(cur.edit);
      textOf(changed, 'k3.bubble').text = 'saved through the API';
      const put = (headers, doc = changed) => fetch(`${url}/edit`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(doc)});
      const raw0 = fs.readFileSync(file, 'utf8');
      let r = await put({'X-Base-Hash': 'stale0000000'});
      check(r.status === 409 && fs.readFileSync(file, 'utf8') === raw0, `a save on a stale base: ${r.status}`);
      const m0 = fs.statSync(file).mtimeMs;
      r = await put({'X-Base-Hash': 'stale0000000'}, cur.edit); // exactly what's on disk: nothing to refuse, nothing to write
      check(r.status === 200 && (await r.json()).hash === cur.hash && fs.statSync(file).mtimeMs === m0, `a save of what's on disk, on a stale base: ${r.status}`);
      r = await put({'X-Base-Hash': cur.hash});
      check(r.status === 200, `a save on the current base: ${r.status}`);
      r = await put({});
      check(r.status === 200, `a forced save: ${r.status}`);
      // A tab from before the update (a version 1 doc, or old-style fields) is refused and writes nothing.
      const raw1 = fs.readFileSync(file, 'utf8');
      r = await put({}, {version: 1, fps: 30, width: 1080, height: 1920, title: {text: 'an old tab'}, clips: changed.clips});
      check(r.status === 400 && (await r.json()).error.includes('reload the page') && fs.readFileSync(file, 'utf8') === raw1, `a version 1 save: ${r.status}`);
      r = await put({}, {...changed, title: {text: 'an old field'}});
      check(r.status === 400 && fs.readFileSync(file, 'utf8') === raw1, `a save with an old-style title field: ${r.status}`);
      // The editor with its live events held back, so it can't hear Claude's write in time.
      await h.page.send('Fetch.enable', {patterns: [{urlPattern: '*/api/events*', requestStage: 'Request'}]});
      try {
        await h.open();
        await h.clickOn('[data-lane-id="k1.label"]');
        const outside = structuredClone(baseDoc);
        textOf(outside, 'k3.bubble').text = 'written by Claude';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n'); // Claude writes...
        await h.page.key('ArrowRight', 1); // ...then the editor saves a nudge, based on the old file
        await h.page.waitFor(`!!document.querySelector('.banner')`, {timeout: 5000, what: 'the banner after the refused save'});
        check(canon(disk()) === canon(outside), 'the nudge overwrote the write on disk');
        await h.home();
        check(await h.rect('.edit') && !(await h.rect('.home')) && (await h.text('.toast'))?.includes('First choose'), 'leaving for Home was not refused while the banner asked');
        await h.pickProject(project2);
        await sleep(300);
        check((await h.page.evaluate(`localStorage.getItem('studio.project')`)) === project && (await h.rect('.banner')), 'switching project was not refused while the banner asked');
        await h.page.key('Escape');
        await h.button('.banner', 'Keep mine');
        let d = await h.saved();
        check(textOf(d, 'k1.label').x != null && textOf(d, 'k3.bubble').text === textOf(baseDoc, 'k3.bubble').text, `"Keep mine" saved ${JSON.stringify(textOf(d, 'k1.label'))} / ${JSON.stringify(textOf(d, 'k3.bubble').text)}`);
        // "Load disk version" clears redo: write, undo (its save is refused), load.
        const outside2 = structuredClone(baseDoc);
        textOf(outside2, 'k6.label').text = 'second write';
        fs.writeFileSync(file, JSON.stringify(outside2, null, 2) + '\n');
        await h.undo(); // the nudge comes off; ⇧⌘Z could bring it back
        await h.page.waitFor(`!!document.querySelector('.banner')`, {timeout: 5000, what: 'the banner after the second refused save'});
        await h.button('.banner', 'Load disk version');
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k6.label').text === 'second write'`, {what: 'the disk version in the editor'});
        await h.page.key('z', 4 | 8); // ⇧⌘Z
        await sleep(700);
        check(canon(await h.edit()) === canon(outside2) && canon(disk()) === canon(outside2), 'redo after "Load disk version" brought back an edit from before it');
        // Leaving with a change still waiting for its autosave: it is saved on the way out, at once
        // (well before the 500 ms autosave would have).
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowRight', 1);
        await h.home();
        await sleep(300);
        check(textOf(disk(), 'k1.label').x != null && textOf(disk(), 'k6.label').text === 'second write', `a change waiting for its autosave when leaving: ${JSON.stringify(textOf(disk(), 'k1.label'))}`);
        // Leaving just as Claude writes (the editor hasn't heard): the save on the way out is refused,
        // the app says so, and the change comes back, with the banner, when the project opens again.
        await h.openFromHome();
        await h.page.waitFor('!!window.__studio?.player', {what: 'the editor again'});
        await sleep(300);
        const xLeft = textOf(disk(), 'k1.label').x;
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowRight', 1);
        const outside3 = disk();
        textOf(outside3, 'k3.bubble').text = 'third write';
        fs.writeFileSync(file, JSON.stringify(outside3, null, 2) + '\n');
        await h.home();
        await h.page.waitFor('!!document.querySelector("[data-unsaved-notice]")', {timeout: 4000, what: 'the notice that the change was not saved'});
        // With no editor open, the notice heads Home's page and names the project; it covers nothing.
        const head = await h.page.evaluate(`(() => { const n = document.querySelector('.home-main > [data-unsaved-notice]'); if (!n) return null; const r = n.getBoundingClientRect(); return {names: n.textContent.includes(${JSON.stringify(project)}), clear: r.bottom <= n.nextElementSibling.getBoundingClientRect().top && n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))}; })()`);
        check(head?.names && head.clear, `the notice with no editor open: ${JSON.stringify(head)}`);
        // Where the open editor failed there is no column of notices either: it is a pill in the top bar.
        const broken = structuredClone(baseDoc);
        broken.clips[0].src = 7;
        fs.writeFileSync(file2, JSON.stringify(broken, null, 2) + '\n');
        await h.openFromHome(project2);
        await h.page.waitFor(`!!document.querySelector('[data-editor-failed]')`, {what: 'the other project failing to open'});
        const pill = await h.page.evaluate(`(() => { const n = document.querySelector('[data-unsaved-notice]'); if (!n) return null; const r = n.getBoundingClientRect(), c = document.querySelector('.claude-toggle').getBoundingClientRect(); return {inTopbar: !!n.closest('.topbar-right'), names: n.textContent.includes(${JSON.stringify(project)}), clear: r.right <= c.left && r.bottom <= document.querySelector('.topbar').getBoundingClientRect().bottom}; })()`);
        check(pill?.inTopbar && pill.names && pill.clear, `the notice over an editor that failed: ${JSON.stringify(pill)}`);
        await h.home();
        fs.writeFileSync(file2, baseText);
        check(dropPageErrors(h, 'rel.split is not a function') > 0, 'the other project logged no error, so it did not fail');
        check(canon(disk()) === canon(outside3), 'the refused save on the way out changed the file');
        // The kept change lives only in this page: reloading or closing it now, the browser asks first.
        check(await h.page.evaluate(`(() => { const ev = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(ev); return ev.defaultPrevented; })()`), 'with a change kept from leaving (no editor open), reloading the page would not ask first');
        await h.openFromHome();
        await h.page.waitFor(`!!window.__studio?.edit && !!document.querySelector('.edit .banner')`, {timeout: 6000, what: 'the banner over the change kept from leaving'});
        const kept = textOf(await h.edit(), 'k1.label').x;
        check(kept > xLeft && canon(disk()) === canon(outside3), `the change kept from leaving: x ${xLeft} → ${kept} on screen, disk changed: ${canon(disk()) !== canon(outside3)}`);
        // Reloading while the banner asks: the browser asks first ("Leave site?").
        const nDialogs = h.page.dialogs.length;
        await h.page.goto(`${origin}/api/projects`);
        await sleep(300);
        check(h.page.dialogs.slice(nDialogs).some((dg) => dg.type === 'beforeunload'), 'reloading while the banner asked did not ask first');
        await h.page.goto(origin);
        await h.page.waitFor('!!window.__studio?.player', {what: 'the editor after the reload'});
        await sleep(300);
        // The change kept from leaving was recovered on this load: its banner asks, the screen shows the kept
        // change, and the disk is still outside3's. "Load disk version" then loads the disk, clean.
        await h.page.waitFor(`!!document.querySelector('.edit .banner.recovered')`, {timeout: 6000, what: 'the recovered-work banner after the reload'});
        check((await h.page.evaluate(`document.querySelector('.edit .banner')?.textContent`)).startsWith('Recovered changes that'), 'the recovered-work banner text');
        check(textOf(await h.edit(), 'k1.label').x === kept, `the recovered change on screen: x ${textOf(await h.edit(), 'k1.label').x}, kept ${kept}`);
        check(canon(disk()) === canon(outside3), 'the recovery after the reload changed the disk');
        await h.button('.edit .banner', 'Load disk version');
        await h.page.waitFor(`!document.querySelector('.edit .banner') && __studio.dirty === false && __studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'third write'`, {timeout: 6000, what: 'the clean load of the disk version'});
        check(canon(await h.edit()) === canon(disk()) && canon(disk()) === canon(outside3), 'the screen differs from the disk after "Load disk version"');
        // Reloading the page right after a change (before the autosave's 500 ms): it goes out as the page closes.
        const x0 = textOf(disk(), 'k1.label').x;
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowRight', 1);
        const nDialogs2 = h.page.dialogs.length;
        await h.page.goto(`${origin}/api/projects`);
        await sleep(600);
        check(textOf(disk(), 'k1.label').x > x0, `a change made just before reloading was lost: x ${x0} → ${textOf(disk(), 'k1.label').x}`);
        check(h.page.dialogs.length === nDialogs2, 'reloading with only a pending change asked first');
      } finally {
        await h.page.send('Fetch.disable').catch(() => {});
      }
      return 'PUT on a stale base → 409 (200 and no write when it is what is on disk), current base and forced → 200; a nudge saved after an unheard write → 409 + banner, disk kept; leaving refused while it asked; Keep mine saved; Load disk version cleared redo; a pending change saved on leaving (within 300 ms) and on reloading (no prompt); leaving as Claude wrote → notice, the change back with the banner; reloading with the banner up asked first';
    },
  },
  {
    name: 'undo-turn-elsewhere',
    // Each project keeps its own conversation. Switching projects clears a pending confirmation.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      fs.writeFileSync(file2, baseText);
      await h.open({chat: true});
      await sendChat(h, 'make it pop');
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 10000, what: 'the end of the turn'});
      const [turn] = await turnRows(h);
      await h.clickOn('[data-lane-id="k6.caption"]');
      await h.page.key('ArrowDown', 1); // a change after the turn, so the undo asks first
      const mine = await h.saved();
      await undoTurn(h, turn);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before the undo'});
      await h.pickProject(project2);
      await h.page.waitFor(`localStorage.getItem('studio.project') === ${JSON.stringify(project2)} && !!window.__studio?.player`, {what: 'the other project in the editor'});
      await sleep(500);
      const other = fs.readFileSync(file2, 'utf8');
      check(!(await h.rect('[data-confirm]')), 'an undo confirmation leaked into another project');
      check((await turnRows(h)).length === 0, 'the other project can see this project’s turns');
      check(fs.readFileSync(file2, 'utf8') === other && canon(await h.edit()) === canon(JSON.parse(other)), 'the other cut changed');
      check(canon(disk()) === canon(mine), 'the first cut changed while another one was open');
      await h.pickProject(project);
      await h.page.waitFor(`localStorage.getItem('studio.project') === ${JSON.stringify(project)} && !!window.__studio?.player && !!document.querySelector('.msg.turn[data-turn="${turn}"]')`, {what: 'the original conversation restored'});
      check(!(await h.rect('[data-confirm]')), 'an old confirmation stayed open on return');
      await undoTurn(h, turn);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'a fresh undo comparison'});
      await h.button('[data-confirm]', 'Undo anyway');
      await until(() => canon(disk()) === canon(readTurn(turn)), 'first project restored');
      check(fs.readFileSync(file2, 'utf8') === other, 'undo changed the wrong cut');
      return 'confirmations stay in their project, a fresh comparison on return restores only the intended cut';
    },
  },
  {
    name: 'undo-turn-loading',
    // "Undo this turn" while the editor is still loading the project: the chat says to try again, the
    // row keeps its button and the file is unchanged; once loaded, the undo works.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      await sendChat(h, 'make it pop');
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 10000, what: 'the end of the turn'});
      const [turn] = await turnRows(h);
      const after = canon(disk());
      await h.home();
      const hold = await holdRequests(h, `${origin}/api/project/${project}`); // the exact URL: not /hash or /turn
      try {
        await h.openFromHome();
        await until(() => hold.paused.length === 1, "the editor's load");
        check(await h.page.evaluate(`[...document.querySelectorAll('.empty')].some((e) => e.textContent === 'Loading…')`), 'the editor is not loading');
        await undoTurn(h, turn);
        await until(() => hold.paused.length === 2, "the undo's look at the file");
        await hold.release(hold.paused[1]);
        await h.page.waitFor(`[...document.querySelectorAll('.msg.error')].some((m) => m.textContent.includes('Could not undo that turn'))`, {what: 'the chat saying the editor is loading'});
        const said = await h.page.evaluate(`[...document.querySelectorAll('.msg.error')].pop().textContent`);
        check(said.includes('still loading'), `the chat: ${said}`);
        check(!(await h.text(`.msg.turn[data-turn="${turn}"]`)).includes('Turn undone') && await h.rect(`.msg.turn[data-turn="${turn}"] button`), 'the row says the turn was undone, or lost its button');
        check(canon(disk()) === after, 'the file changed');
      } finally {
        await hold.stop();
      }
      await h.page.waitFor('!!window.__studio?.edit && !!window.__studio?.player', {what: 'the editor, loaded'});
      await undoTurn(h, turn);
      await h.page.waitFor(`(document.querySelector('.msg.turn[data-turn="${turn}"]')?.textContent ?? '').includes('Turn undone')`, {what: 'the undo once loaded'});
      await until(() => canon(disk()) === canon(readTurn(turn)), 'the copy from before the turn on disk', 6000);
      return 'an undo while the editor was loading said to try again and changed nothing; once loaded it undid the turn';
    },
  },
  {
    name: 'turn-end-during-load',
    // A chat turn that writes edit.json and ends while "Load disk version" is still on its way: its
    // "Undo this turn" row waits until the editor shows the turn's write (the disk version first, then
    // the turn's write after it), so the row never offers to undo a version the editor hasn't shown.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      await h.clickOn('[data-lane-id="k1.label"]');
      await h.page.key('ArrowRight', 1); // mine, not saved yet...
      fs.writeFileSync(file, JSON.stringify({...disk(), notes: 'written before the turn'}, null, 2) + '\n'); // ...when the file changes
      await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 5000, what: 'the banner'});
      await sleep(400);
      const hold = await holdRequests(h, `${origin}/api/project/${project}`, 'Response'); // the loads only: not /hash, /turn or /edit
      try {
        await h.button('.edit .banner', 'Load disk version');
        await until(() => hold.paused.length === 1, "the disk version's answer");
        await sendChat(h, 'make it pop');
        await h.page.waitFor(`[...document.querySelectorAll('.msg')].some((m) => m.textContent.includes('Stub reply'))`, {timeout: 10000, what: "the stub's reply"});
        await sleep(1500); // the turn ends with its reply: a row pushed then would show by now
        check((await turnRows(h)).length === 0, "the turn's row came while the editor's load of the disk version was still on its way");
        check(await h.rect('[data-claude-busy]'), '"Claude is editing…" went while the editor was still catching up with the turn');
        const t0 = Date.now();
        while (!(await turnRows(h)).length) {
          check(Date.now() - t0 < 8000, 'no row for the turn after the load was let go');
          for (const p of hold.paused.splice(0)) await hold.release(p);
          await sleep(30);
        }
      } finally {
        await hold.stop();
      }
      const [turn] = await turnRows(h);
      const shown = await h.edit();
      check(canon(shown) === canon(readTurn(turn, true)) && canon(disk()) === canon(shown), `when the row came, the editor showed "${shown.notes}", not the turn's write`);
      check(!(await h.rect('.edit .banner')), 'the banner is up');
      await h.page.waitFor(`!document.querySelector('[data-claude-busy]')`, {what: 'the end of the turn'});
      return "a turn that ended while \"Load disk version\" was out: its row came once the editor showed the turn's write";
    },
  },
  {
    name: 'undo-turn-opening',
    // "Undo this turn" clicked while the editor is still loading, the editor's load answering before the
    // undo's own look at the file: a change made in the editor meanwhile is listed in the question, not
    // taken back unasked.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      await sendChat(h, 'make it pop');
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 10000, what: 'the end of the turn'});
      const [turn] = await turnRows(h);
      await h.home();
      const hold = await holdRequests(h, `${origin}/api/project/${project}`, 'Response'); // both reads of the file, as it was
      let mine;
      try {
        await h.openFromHome();
        await until(() => hold.paused.length === 1, "the editor's load");
        await undoTurn(h, turn);
        await until(() => hold.paused.length === 2, "the undo's look at the file");
        await hold.release(hold.paused[0]); // the editor's answer first
        await h.page.waitFor('!!window.__studio?.edit && !!window.__studio?.player', {what: 'the editor, loaded'});
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowRight', 1); // a change of mine, after the undo's look at the file
        mine = await h.edit();
        await hold.release(hold.paused[1]);
        await h.page.waitFor(`!!document.querySelector('[data-confirm]') || (document.querySelector('.msg.turn[data-turn="${turn}"]')?.textContent ?? '').includes('Turn undone')`, {what: 'the question, or the undo'});
      } finally {
        await hold.stop();
      }
      const asked = await h.text('[data-confirm]');
      check(asked?.includes('k1.label'), `the undo took back my change without asking: ${asked ?? await h.text(`.msg.turn[data-turn="${turn}"]`)}`);
      await h.page.evaluate(`[...document.querySelectorAll('[data-confirm] button')].find((b) => b.textContent === 'Cancel').click(); true`);
      await h.saved();
      check(canon(disk()) === canon(mine) && canon(await h.edit()) === canon(mine), 'Cancel did not keep my change');
      return 'an undo clicked while the editor opened, answered after it loaded and I changed k1.label: the question listed k1.label; Cancel kept it';
    },
  },
  {
    name: 'undo-turn-banner',
    // "Undo this turn" while the editor's "changed on disk" banner asks which version to keep: the chat
    // says to choose first and asks nothing; the editor's doc, the banner, the file and the row stay as
    // they were. The same when the banner rises while the undo's question is up, at "Undo anyway".
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      await sendChat(h, 'make it pop');
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 10000, what: 'the end of the turn'});
      const [turn] = await turnRows(h);
      const undoErrors = `[...document.querySelectorAll('.msg.error')].filter((m) => m.textContent.includes('Could not undo that turn'))`;
      const lastUndoError = (n, what) => h.page.waitFor(`${undoErrors}.length === ${n}`, {what}).then(() => h.page.evaluate(`${undoErrors}.pop().textContent`));
      // A change of mine, not saved yet, when the file changes: the banner.
      const clash = async (notes) => {
        await h.clickOn('[data-lane-id="k1.label"]');
        const outside = {...disk(), notes};
        await h.page.key('ArrowRight', 1);
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 5000, what: `the banner (${notes})`});
        return [outside, await h.edit()];
      };
      const stayed = async (outside, mine, what) => {
        await sleep(400);
        check(!(await h.text(`.msg.turn[data-turn="${turn}"]`)).includes('Turn undone') && await h.rect(`.msg.turn[data-turn="${turn}"] button`), `${what}: the row says the turn was undone, or lost its button`);
        check(canon(await h.edit()) === canon(mine), `${what}: the editor's doc changed`);
        check(await h.rect('.edit .banner'), `${what}: the banner went`);
        check(canon(disk()) === canon(outside), `${what}: the file changed`);
      };

      // 1. The banner is up when the row is clicked.
      const [outside1, mine1] = await clash('written while I nudge');
      await undoTurn(h, turn);
      const said1 = await lastUndoError(1, 'the chat saying to choose first');
      check(said1.includes('first choose'), `the chat: ${said1}`);
      check(!(await h.rect('[data-confirm]')), 'the undo asked its question with the banner up');
      await stayed(outside1, mine1, 'an undo clicked while the banner asked');

      // 2. The banner rises while the undo's question is up.
      await h.button('.edit .banner', 'Load disk version');
      await h.page.waitFor(`!document.querySelector('.edit .banner') && __studio.edit.notes === 'written while I nudge'`, {what: 'the disk version loaded'});
      await undoTurn(h, turn);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before the undo'});
      const [outside2, mine2] = await clash('written while it asks');
      await h.chat();
      await h.button('[data-confirm]', 'Undo anyway');
      const said2 = await lastUndoError(2, 'the chat saying to choose first (the banner rose while it asked)');
      check(said2.includes('first choose'), `the chat: ${said2}`);
      await stayed(outside2, mine2, 'an undo answered after the banner rose');
      return 'an undo clicked while the banner asked said to choose first and asked nothing; one answered after the banner rose said the same; the doc, the banner, the file and the row stayed';
    },
  },
  {
    name: 'undo-turn-editor-fails',
    // "Undo anyway" answered after the editor failed on a write the question never listed (the undo then
    // goes through the stand-in): refused, saying the undo hadn't seen the change, and the write stays.
    // (a) The write lands while the question is up. (b) The write is already on disk when the undo is
    // clicked, but the editor's reload of it is still on the way, so the question lists the editor's doc.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      const failedUp = `!!document.querySelector('[data-editor-failed]')`;
      const undoErrors = `[...document.querySelectorAll('.msg.error')].filter((m) => m.textContent.includes('Could not undo that turn'))`;
      const lastUndoError = (n, what) => h.page.waitFor(`${undoErrors}.length === ${n}`, {what}).then(() => h.page.evaluate(`${undoErrors}.pop().textContent`));
      const notUndone = async (t, what) => check(!(await h.text(`.msg.turn[data-turn="${t}"]`)).includes('Turn undone') && await h.rect(`.msg.turn[data-turn="${t}"] button`), `${what}: the row says the turn was undone, or lost its button`);
      // A turn, then a change of mine saved after it, so the undo asks first.
      const turnThenNudge = async (n) => {
        await sendChat(h, `turn ${n}`);
        await h.page.waitFor(`document.querySelectorAll('.msg.turn').length === ${n}`, {timeout: 10000, what: `the row of turn ${n}`});
        const t = (await turnRows(h))[n - 1];
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowLeft', 1);
        await h.saved();
        return t;
      };
      const broken = (notes) => {
        const d = {...disk(), notes};
        d.clips[0].src = 7; // the editor can't show it
        return d;
      };

      // (a)
      const t1 = await turnThenNudge(1);
      await undoTurn(h, t1);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before undoing turn 1'});
      fs.writeFileSync(file, JSON.stringify(broken('broken while asked'), null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor failing while the question is up'});
      await sleep(300);
      await h.button('[data-confirm]', 'Undo anyway');
      const said1 = await lastUndoError(1, 'the chat saying the undo was refused (a)');
      check(said1.includes("hadn't seen that change"), `(a) the chat: ${said1}`);
      await notUndone(t1, '(a)');
      check(disk().notes === 'broken while asked', `(a) the write made while the question was up was overwritten: ${disk().notes}`);

      // (b)
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'good'}, null, 2) + '\n');
      await h.page.waitFor(`!document.querySelector('[data-editor-failed]') && !!document.querySelector('.player-wrap video') && window.__studio?.edit?.notes === 'good'`, {what: 'the editor back on a good file'});
      const t2 = await turnThenNudge(2);
      const hold = await holdRequests(h, `${origin}/api/project/${project}`); // the editor's reload: not /hash or /turn
      try {
        fs.writeFileSync(file, JSON.stringify(broken('broken, not loaded yet'), null, 2) + '\n');
        await until(() => hold.paused.length === 1, "the editor's reload of the broken file");
        await undoTurn(h, t2);
        await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before undoing turn 2'});
        await hold.release(hold.paused[0]);
        await h.page.waitFor(failedUp, {what: 'the editor failing on the file it was loading'});
      } finally {
        await hold.stop();
      }
      await sleep(300);
      await h.button('[data-confirm]', 'Undo anyway');
      const said2 = await lastUndoError(2, 'the chat saying the undo was refused (b)');
      check(said2.includes("hadn't seen that change"), `(b) the chat: ${said2}`);
      await notUndone(t2, '(b)');
      check(disk().notes === 'broken, not loaded yet', `(b) the write the editor was loading was overwritten: ${disk().notes}`);
      const expected = dropPageErrors(h, 'rel.split is not a function') + dropPageErrors(h, "reading 'split'");
      check(expected > 0, 'no editor error was logged, so the boundary was not what showed the message');
      return 'an "Undo anyway" answered after the editor failed on a write the question never listed was refused and the write kept: written while it asked, and on disk but still loading when it was clicked';
    },
  },
  {
    name: 'chat-stop',
    // Stopping a turn after its edit landed still gives it an "Undo this turn" row.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      const first = baseDoc.texts[0].id;
      await sendChat(h, 'change something (slow)'); // the stub works on for 20 s after its edit unless stopped
      await h.page.waitFor(`__studio.edit.texts[0].text.endsWith('(stub)')`, {what: 'the stub edit live-reloading'});
      const t0 = Date.now();
      await stopTurn(h);
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 6000, what: 'the turn row after Stop (the copy from after the turn is written when Claude has exited)'});
      const took = Date.now() - t0;
      check(took < 2500, `the turn row came ${took} ms after Stop: Stop did not end the turn`);
      const said = await h.page.evaluate(`[...document.querySelectorAll('.msg.info')].map((m) => m.textContent).join(' / ')`);
      check(said.includes('Stopped'), `no "Stopped" notice: ${said}`);
      const [turn] = await turnRows(h);
      await undoTurn(h, turn);
      const d = await h.saved();
      check(canon(d) === canon(readTurn(turn)) && !textOf(d, first).text.endsWith('(stub)'), '"Undo this turn" after Stop did not restore the copy from before the turn');
      return `stopped after the stub's edit; the turn row came ${took} ms later (Stop ended a turn that would have run 20 s more); undo restored ${first}`;
    },
  },
  {
    name: 'failed-editor-chat',
    // While the editor can't show a project, the chat still names that project and what failed, a chat
    // turn on it is tracked, and its "Undo this turn" puts the file back. A turn whose write broke the
    // doc is undone the same way, which brings the editor back. And an undo that restores a copy the
    // editor can't show (a clip without src) isn't kept to come back each time: "Try again" shows the
    // file on disk, and the editor saves as usual after it. An undo the server refuses says so.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      const first = baseDoc.texts[0].id;
      const firstText = baseDoc.texts[0].text;
      const failedUp = `!!document.querySelector('[data-editor-failed]')`;
      const editorBack = (notes) => `!document.querySelector('[data-editor-failed]') && !!document.querySelector('.player-wrap video') && window.__studio?.edit?.notes === ${JSON.stringify(notes)}`;
      const rows = (n, what) => h.page.waitFor(`document.querySelectorAll('.msg.turn').length === ${n}`, {timeout: 10000, what});
      const undoErrors = `[...document.querySelectorAll('.msg.error')].filter((m) => m.textContent.includes('Could not undo that turn'))`;
      const lastUndoError = (n, what) => h.page.waitFor(`${undoErrors}.length === ${n}`, {what}).then(() => h.page.evaluate(`${undoErrors}.pop().textContent`));
      const notUndone = async (t, what) => check(!(await h.text(`.msg.turn[data-turn="${t}"]`)).includes('Turn undone') && await h.rect(`.msg.turn[data-turn="${t}"] button`), `${what}: the row says the turn was undone, or lost its button`);

      // 1. The editor fails (a src that is a number); a message goes out meanwhile.
      const broken = {...structuredClone(baseDoc), notes: 'src 7'};
      broken.clips[0].src = 7;
      fs.writeFileSync(file, JSON.stringify(broken, null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor saying it failed'});
      await sendChat(h, 'fix this');
      await rows(1, 'a turn row for the turn made while the editor was down');
      const reply = await h.page.evaluate(`[...document.querySelectorAll('.msg.assistant')].map((m) => m.textContent).join(' / ')`);
      check(reply.includes(`I was told: [studio] view=edit project=${project} `) && reply.includes("can't show this project"), `the [studio] line while the editor was down: ${reply.slice(0, 300)}`);
      check(textOf(disk(), first).text === `${firstText} (stub)`, 'the stub did not edit the file');
      const [t1] = await turnRows(h);
      await undoTurn(h, t1);
      await until(() => textOf(disk(), first).text === firstText, 'the undo of the turn made while the editor was down', 6000);
      check(canon(disk()) === canon(readTurn(t1)), 'the file is not the copy from before the turn');
      await h.page.waitFor(`(document.querySelector('.msg.turn[data-turn="${t1}"]')?.textContent ?? '').includes('Turn undone')`, {what: 'the row marked undone'});

      // 2. A turn whose write breaks the doc: undone from the chat, the editor comes back.
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'good'}, null, 2) + '\n');
      await h.page.waitFor(editorBack('good'), {what: 'the editor back on a good file'});
      await sendChat(h, 'change something (slow)');
      await h.page.waitFor(`__studio.edit?.texts?.[0]?.text?.endsWith('(stub)')`, {what: "the stub's edit"});
      const bad = {...disk(), notes: 'broken by the turn'};
      bad.clips[0].src = 7;
      fs.writeFileSync(file, JSON.stringify(bad, null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor failing on what the turn wrote'});
      await stopTurn(h);
      await rows(2, 'the row of the stopped turn');
      const t2 = (await turnRows(h))[1];
      await undoTurn(h, t2);
      await h.page.waitFor(editorBack('good'), {timeout: 8000, what: 'the editor back with the copy from before the turn'});
      check(textOf(disk(), first).text === firstText, `after the undo: ${textOf(disk(), first).text}`);

      // 3. An undo that restores a copy the editor can't show.
      const noSrc = {...structuredClone(baseDoc), notes: 'no src'};
      delete noSrc.clips[0].src;
      fs.writeFileSync(file, JSON.stringify(noSrc, null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor failing on a clip without src'});
      await sendChat(h, 'try');
      await rows(3, 'the row of a turn made on the doc without src');
      const t3 = (await turnRows(h))[2];
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'good again'}, null, 2) + '\n');
      await h.page.waitFor(editorBack('good again'), {what: 'the editor back on a good file again'});
      await undoTurn(h, t3);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before the undo'});
      await h.page.evaluate(`[...document.querySelectorAll('[data-confirm] button')].find((b) => b.textContent === 'Undo anyway').click(); true`);
      await h.page.waitFor(failedUp, {what: 'the editor failing on the restored copy'});
      // The server refused the copy (no src): the chat says so, and the row keeps its button.
      const said3 = await lastUndoError(1, 'the chat saying the undo was not saved');
      check(said3.includes('could not be saved'), `the chat after an undo the server refused: ${said3}`);
      await notUndone(t3, 'an undo whose copy was refused');
      await sleep(1500); // a refused save of that copy would have kept it by now
      check(!(await h.rect('[data-unsaved-notice]')), 'the copy the editor failed on was kept, to be put back when it opens again');
      await h.button('[data-editor-failed]', 'Try again');
      await h.page.waitFor(editorBack('good again'), {timeout: 8000, what: '"Try again" showing the file on disk'});
      // "Try again" clears what the failure left behind: a change made after it is saved as the editor closes.
      await h.clickOn('[data-lane-id="k1.label"]');
      await h.page.key('ArrowRight', 1);
      check(await leaveWithChangeWaiting(h), 'the nudge after "Try again" was saved (or on its way) before leaving: this check proves nothing');
      await sleep(300);
      check(textOf(disk(), 'k1.label').x != null, `a change made after "Try again" was not saved as the editor closed: ${JSON.stringify(textOf(disk(), 'k1.label'))}`);
      await h.openFromHome();
      await h.page.waitFor(editorBack('good again'), {what: 'the editor again'});

      // 4. An undo the server refuses while the editor is down (the copy from before the turn has a clip
      // without src): the chat says so, the row is not marked undone, and the file stays as it is.
      const noSrc2 = {...structuredClone(baseDoc), notes: 'no src again'};
      delete noSrc2.clips[0].src;
      fs.writeFileSync(file, JSON.stringify(noSrc2, null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor failing on a clip without src again'});
      await sendChat(h, 'try again');
      await rows(4, 'the row of the turn made on it');
      const t4 = (await turnRows(h))[3];
      const before4 = canon(disk());
      await undoTurn(h, t4);
      await lastUndoError(2, 'the chat saying the undo failed');
      await sleep(300);
      await notUndone(t4, 'an undo the server refused');
      check(canon(disk()) === before4, 'the undo that failed changed the file');

      // 4b. "Undo anyway" while the editor is down, after edit.json changed again while the question was
      // up: the undo was decided on the file the question listed, so it is refused and the new hand edit
      // stays; the chat says so and the row keeps its button.
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'good before t5'}, null, 2) + '\n');
      await h.page.waitFor(editorBack('good before t5'), {what: 'the editor back before t5'});
      await sendChat(h, 'one more');
      await rows(5, 'the row of t5');
      const t5 = (await turnRows(h))[4];
      const hand = (n) => {
        const d = {...structuredClone(readTurn(t5, true)), notes: `hand edit ${n}`};
        d.clips[0].src = 7; // the editor can't show it: the undo goes through the stand-in
        textOf(d, 'k1.label').text = `hand ${n}`;
        return d;
      };
      fs.writeFileSync(file, JSON.stringify(hand(1), null, 2) + '\n');
      await h.page.waitFor(failedUp, {what: 'the editor failing on hand edit 1'});
      await undoTurn(h, t5);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {what: 'the question before undoing t5'});
      fs.writeFileSync(file, JSON.stringify(hand(2), null, 2) + '\n');
      await sleep(800); // the editor tries again on the file event, and fails again
      check(await h.rect('[data-editor-failed]'), 'the editor came back on hand edit 2');
      await h.button('[data-confirm]', 'Undo anyway');
      const said5 = await lastUndoError(3, 'the chat saying the undo was refused');
      check(said5.includes("hadn't seen that change"), `the chat after an undo refused for a change made while it asked: ${said5}`);
      await notUndone(t5, 'an undo refused for a change made while it asked');
      check(textOf(disk(), 'k1.label').text === 'hand 2', `the hand edit made while the question was up was overwritten: ${textOf(disk(), 'k1.label').text}`);

      // 5. Leaving the editor while it is down, then coming back to a fixed file: it saves as usual (a
      // change made just before leaving goes out as it closes).
      await h.home();
      fs.writeFileSync(file, JSON.stringify({...structuredClone(baseDoc), notes: 'fixed while away'}, null, 2) + '\n');
      await sleep(300);
      await h.openFromHome();
      await h.page.waitFor(editorBack('fixed while away'), {what: 'the editor on the file fixed while away'});
      await h.clickOn('[data-lane-id="k1.label"]');
      await h.page.key('ArrowRight', 1);
      check(await leaveWithChangeWaiting(h), 'the nudge on the fixed file was saved (or on its way) before leaving: this check proves nothing');
      await sleep(300);
      check(textOf(disk(), 'k1.label').x != null, `a change made after coming back to a fixed file was not saved as the editor closed: ${JSON.stringify(textOf(disk(), 'k1.label'))}`);
      await h.openFromHome();
      await h.page.waitFor(editorBack('fixed while away'), {what: 'the editor again'});
      let expected = 0;
      for (let i = h.page.errors.length - 1; i >= 0; i--) {
        if (/rel\.split is not a function|reading 'split'/.test(String(h.page.errors[i]))) {
          h.page.errors.splice(i, 1);
          expected++;
        }
      }
      check(expected > 0, 'no editor error was logged, so the boundary was not what showed the message');
      return `editor down: the [studio] line named ${project} and the failure, the turn had a row and its undo wrote the file; a turn that broke the doc was undone and the editor came back; a restored copy it couldn't show was refused and said so, "Try again" showed the file and a change after it was saved on leaving; an undo the server refused said so and changed nothing; "Undo anyway" after a hand edit made while it asked was refused, the hand edit kept; leaving while down and coming back to a fixed file saves as usual`;
    },
  },
  {
    name: 'chat-midturn',
    // A change of mine saved while Claude works lands between the turn's two copies, so undoing the turn
    // would take it too: the undo asks first, and says so.
    async run(h) {
      await requireStub();
      fs.rmSync(path.join(dir, '.studio/turns'), {recursive: true, force: true});
      await h.open({chat: true});
      await sendChat(h, 'tidy the captions (slow)');
      await h.page.waitFor(`__studio.edit.texts[0].text.endsWith('(stub)')`, {what: 'the stub edit live-reloading'});
      await h.clickOn('[data-lane-id="k6.caption"]');
      await h.page.key('ArrowDown', 1); // a change of mine while the turn runs
      const mine = await h.saved();
      check(textOf(mine, 'k6.caption').y != null && (await h.rect('[data-claude-busy]')), 'the change was not saved while the turn was still running');
      await stopTurn(h);
      await h.page.waitFor('document.querySelectorAll(".msg.turn").length === 1', {timeout: 6000, what: 'the turn row'});
      const [turn] = await turnRows(h);
      await undoTurn(h, turn);
      await h.page.waitFor('!!document.querySelector("[data-confirm]")', {timeout: 2000, what: 'the question before undoing a turn with my own change in it'});
      const asked = await h.text('[data-confirm]');
      check(/changes you saved while the assistant was working/.test(asked), `the question does not say that my changes made during the turn go too: ${asked}`);
      await h.page.evaluate(`[...document.querySelectorAll('[data-confirm] button')].find((b) => b.textContent === 'Cancel').click(); true`);
      await sleep(600);
      check(!(await h.rect('[data-confirm]')) && canon(disk()) === canon(mine), 'Cancel changed the edit');
      return `undoing a turn that has my own change in it asked first ("${asked.slice(0, 90)}…"); Cancel kept it`;
    },
  },
  {
    name: 'lane-edges',
    // A click on a lane block seeks past the text's pop, so it shows settled; a lane drag released off
    // its block keeps the text selected; a right-edge drag on a text that starts after the video's end
    // changes its length by the drag (not to one frame); a clip trim cancelled by the system
    // (pointercancel) ends the gesture and saves, and the mouse no longer trims after it; a right-click
    // or a click without a move on a trim handle changes nothing.
    async run(h) {
      const doc = structuredClone(baseDoc);
      doc.texts.splice(0, 0, {id: 'late', kind: 'caption', start: Math.ceil(totalFrames(doc) / doc.fps) + 1, dur: 2, text: 'after the end'});
      await h.open({doc});
      await h.seek(0);
      await h.clickOn('[data-lane-id="k6.caption"]');
      const w6 = textWindow(doc, textOf(doc, 'k6.caption'));
      await h.page.waitFor(`__studio.frame === ${w6.from + Math.min(8, w6.len - 1)}`, {timeout: 3000, what: `a lane click to seek to frame ${w6.from + Math.min(8, w6.len - 1)}, past the pop`});
      const b = await h.grab('[data-lane-id="k6.caption"]');
      const lane = await h.rect('.lane');
      await h.page.drag(b.cx, b.cy, b.cx + 40, lane.y + lane.height - 2, {steps: 12});
      await sleep(500);
      let d = await h.saved();
      check(textOf(d, 'k6.caption').start != null, `the lane drag did not move k6.caption: ${JSON.stringify(textOf(d, 'k6.caption'))}`);
      check((await h.state()).selection?.id === 'k6.caption', `released off its block, the dragged text lost the selection (${JSON.stringify((await h.state()).selection)})`);
      // The text after the end: scroll to it, pull its right edge in by 0.25 s.
      await h.page.evaluate(`(() => { const s = document.querySelector('.tl-scroll'); s.scrollLeft = s.scrollWidth; return true; })()`);
      await sleep(200);
      const late = await h.rect('[data-lane-id="late"]');
      const box = await h.rect('.tl-scroll');
      check(late && late.width > 20 && late.x >= box.x && late.x + late.width <= box.x + box.width, `the block of the text after the end is not reachable: ${JSON.stringify(late)}`);
      const edge = await h.rect('[data-lane-id="late"] .lane-edge.r');
      await h.page.drag(edge.cx, edge.cy, edge.cx - 0.25 * (late.width / 2), edge.cy, {steps: 8});
      d = await h.saved();
      const lt = textOf(d, 'late');
      check(lt.dur > 1.6 && lt.dur < 1.9 && lt.start === textOf(doc, 'late').start, `a 0.25 s pull on the right edge of a text after the end left ${JSON.stringify(lt)}`);
      // A trim the system cancels.
      await h.page.evaluate(`(() => { document.querySelector('.tl-scroll').scrollLeft = 0; return true; })()`);
      await sleep(150);
      const hd = await h.rect('.clip[data-clip-id="k3"] .handle.r');
      await h.page.mouse('mouseMoved', hd.cx, hd.cy);
      await h.page.mouse('mousePressed', hd.cx, hd.cy);
      for (let i = 1; i <= 6; i++) {
        await h.page.mouse('mouseMoved', hd.cx - 4 * i, hd.cy);
        await sleep(20);
      }
      await sleep(100);
      const during = (await h.state()).holding;
      await h.page.evaluate(`window.dispatchEvent(new PointerEvent('pointercancel')); true`);
      await sleep(150);
      const after = (await h.state()).holding;
      d = await h.saved(3000).catch(() => null);
      const out = d?.clips.find((c) => c.id === 'k3').out;
      await h.page.mouse('mouseMoved', hd.cx - 60, hd.cy); // still pressed: a trim that wasn't let go would follow
      await sleep(150);
      const outAfter = (await h.edit()).clips.find((c) => c.id === 'k3').out;
      await h.page.mouse('mouseReleased', hd.cx - 60, hd.cy);
      check(during && !after && out != null && out < 2, `trim then pointercancel: held during ${during}, after ${after}, k3 out on disk ${out}`);
      check(outAfter === out, `after the pointercancel the mouse still trimmed: k3 out ${out} → ${outAfter}`);
      // A right-click, then a move: no trim. A click without a move: no undo step, nothing to save.
      await sleep(300);
      const depth0 = (await h.state()).undoDepth;
      const hd2 = await h.rect('.clip[data-clip-id="k3"] .handle.r');
      await h.page.mouse('mouseMoved', hd2.cx, hd2.cy);
      await h.page.mouse('mousePressed', hd2.cx, hd2.cy, {button: 'right'});
      await h.page.mouse('mouseMoved', hd2.cx - 30, hd2.cy, {button: 'right'});
      await h.page.mouse('mouseReleased', hd2.cx - 30, hd2.cy, {button: 'right'});
      await sleep(150);
      const outRight = (await h.edit()).clips.find((c) => c.id === 'k3').out;
      await h.page.mouse('mousePressed', hd2.cx, hd2.cy); // a click that wobbles 2 px
      await h.page.mouse('mouseMoved', hd2.cx - 2, hd2.cy);
      await h.page.mouse('mouseReleased', hd2.cx - 2, hd2.cy);
      await sleep(150);
      const st = await h.state();
      check(outRight === out && st.undoDepth === depth0 && !st.dirty, `a right-click drag or a 2 px click on a trim handle changed the edit: out ${out} → ${outRight}, undo ${depth0} → ${st.undoDepth}, dirty ${st.dirty}`);
      // A ruler scrub the system cancels: the playhead stops following the mouse.
      const ru = await h.rect('.ruler');
      await h.page.mouse('mouseMoved', ru.x + 40, ru.cy);
      await h.page.mouse('mousePressed', ru.x + 40, ru.cy);
      await h.page.mouse('mouseMoved', ru.x + 80, ru.cy);
      await sleep(100);
      await h.page.evaluate(`window.dispatchEvent(new PointerEvent('pointercancel')); true`);
      const f0 = (await h.state()).frame;
      await h.page.mouse('mouseMoved', ru.x + 200, ru.cy);
      await sleep(150);
      const f1 = (await h.state()).frame;
      await h.page.mouse('mouseReleased', ru.x + 200, ru.cy);
      check(f1 === f0, `after a cancelled ruler scrub the playhead still followed the mouse: frame ${f0} → ${f1}`);
      return `lane click → frame ${w6.from + Math.min(8, w6.len - 1)} (past the pop); released off its block: k6.caption stays selected; after-the-end text: dur 2 → ${lt.dur}; cancelled trim: hold ended, k3 out ${out} saved, the mouse no longer trims; right-click and a 2 px click on a handle: no change; cancelled ruler scrub: the playhead stopped`;
    },
  },
  {
    name: 'resize-own-corner',
    // Dragging the corner a text is anchored at (the title's top-left) resizes it around the opposite
    // corner, which stays put.
    async run(h) {
      await h.open();
      await h.seek(40);
      const g = await h.glyph('title');
      await h.page.click(g.cx, g.cy);
      await sleep(150);
      const nw = await h.rect('[data-handle="nw"]');
      const se0 = await h.rect('[data-handle="se"]');
      await h.page.drag(nw.cx, nw.cy, nw.cx - 30, nw.cy - 24, {steps: 10, modifiers: 4});
      const t = textOf(await h.saved(), 'title');
      await sleep(200);
      const se1 = await h.rect('[data-handle="se"]');
      const {reported: s} = await h.scale();
      const moved = Math.max(Math.abs(se1.cx - se0.cx), Math.abs(se1.cy - se0.cy)) / s;
      check(t.scale > 1.05 && t.x != null && t.y != null, `after dragging the title's top-left corner: ${JSON.stringify(t)}`);
      check(moved <= 2, `the opposite corner moved ${moved.toFixed(1)} px`);
      // A right-aligned caption is anchored at its top-right corner: that one scales around the bottom left.
      const doc = structuredClone(baseDoc);
      textOf(doc, 'k5.caption').align = 'right';
      await h.open({doc});
      const k5 = clipSpans(doc).find((sp) => sp.clip.id === 'k5');
      await h.seek(k5.from + 20);
      const g5 = await h.glyph('k5.caption');
      await h.page.click(g5.cx, g5.cy);
      await sleep(150);
      const ne = await h.rect('[data-handle="ne"]');
      const sw0 = await h.rect('[data-handle="sw"]');
      await h.page.drag(ne.cx, ne.cy, ne.cx + 30, ne.cy - 24, {steps: 10, modifiers: 4});
      const t5 = textOf(await h.saved(), 'k5.caption');
      await sleep(200);
      const sw1 = await h.rect('[data-handle="sw"]');
      const moved5 = Math.max(Math.abs(sw1.cx - sw0.cx), Math.abs(sw1.cy - sw0.cy)) / s;
      check(t5.scale > 1.05 && t5.align === 'right' && t5.x != null, `after dragging the right-aligned caption's top-right corner: ${JSON.stringify(t5)}`);
      check(moved5 <= 2, `the right-aligned caption's bottom-left corner moved ${moved5.toFixed(1)} px`);
      // A title aligned left without x: its x comes from the look, so a corner drag (not at its anchor)
      // writes none, and the title keeps following the look.
      const doc2 = structuredClone(baseDoc);
      textOf(doc2, 'title').align = 'left';
      await h.open({doc: doc2});
      await h.seek(40);
      const g2 = await h.glyph('title');
      await h.page.click(g2.cx, g2.cy);
      await sleep(150);
      const se = await h.rect('[data-handle="se"]');
      await h.page.drag(se.cx, se.cy, se.cx + 30, se.cy + 24, {steps: 10, modifiers: 4});
      const t2 = textOf(await h.saved(), 'title');
      check(t2.scale > 1.05 && !('x' in t2), `after a corner drag on a left-aligned title without x: ${JSON.stringify(t2)}`);
      return `title top-left corner → scale ${t.scale}, x ${t.x}, y ${t.y}, bottom-right moved ${moved.toFixed(2)} px; right-aligned caption top-right → scale ${t5.scale}, bottom-left moved ${moved5.toFixed(2)} px; a left-aligned title's corner drag wrote no x`;
    },
  },
  {
    name: 'align-keeps-place',
    // Changing a text's align in the panel keeps it where it is (x moves to the new anchor).
    async run(h) {
      await h.open();
      const k5 = clipSpans(baseDoc).find((sp) => sp.clip.id === 'k5');
      await h.seek(k5.from + 20);
      const g = await h.glyph('k5.caption');
      await h.page.click(g.cx, g.cy);
      await sleep(150);
      await h.panel('Text');
      const field = '[data-panel="text"] [data-field="align"]';
      check(await h.rect(field), 'no align field in the text panel');
      const {reported: s, origin: o} = await h.scale();
      const b0 = await h.block('k5.caption');
      const res = [];
      for (const align of ['left', 'right', 'center']) {
        await h.clickOn(`${field} [data-align="${align}"]`);
        const t = textOf(await h.saved(), 'k5.caption');
        await sleep(150);
        const b = await h.block('k5.caption');
        const off = Math.max(Math.abs(b.x - b0.x), Math.abs(b.y - b0.y), Math.abs(b.width - b0.width)) / s;
        const want = ((b0.x - o.x) / s + {left: 0, center: 0.5, right: 1}[align] * (b0.width / s)) / 1080;
        check(t.align === align && off <= 1 && Math.abs(t.x - want) < 0.0006, `align ${align}: the block moved ${off.toFixed(1)} px; x ${t.x}, its ${align} edge is at ${want.toFixed(4)}`);
        res.push(`${align} → x ${t.x} (moved ${off.toFixed(2)} px)`);
      }
      return res.join('; ');
    },
  },
  {
    name: 'save-queue',
    // One save at a time: a change made while a save is out waits for it, then goes out on the hash it
    // returned (no 409, no banner). The editor's own file event, arriving before its save's answer, is
    // not taken for an outside write; an outside write landing while a save's answer is on its way
    // loads after it, without the banner.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      let hold = await holdRequests(h, `*/api/project/${project}/edit`);
      try {
        await h.page.key('ArrowRight', 1);
        await until(() => hold.paused.length === 1, 'the first save');
        await h.page.key('ArrowRight', 1); // a second nudge while the first save is out
        await sleep(900);
        check(hold.paused.length === 1, `a second save went out while the first was still out (${hold.paused.length} out)`);
        const base1 = hold.header(hold.paused[0], 'x-base-hash');
        await hold.release(hold.paused[0]);
        await until(() => hold.paused.length === 2, 'the second save, after the first came back');
        const base2 = hold.header(hold.paused[1], 'x-base-hash');
        const hash1 = hashOf(fs.readFileSync(file, 'utf8'));
        check(base2 === hash1 && base2 !== base1, `the second save went out on ${base2}; the first save's file is ${hash1} (it started from ${base1})`);
        await hold.release(hold.paused[1]);
        await hold.stop();
        let d = await h.saved();
        check(!(await h.rect('.edit .banner')) && canon(d) === canon(await h.edit()), 'two quick saves: the banner came up, or the disk is not what the editor shows');

        // The answer held after the server wrote: the editor's own file event comes first.
        hold = await holdRequests(h, `*/api/project/${project}/edit`, 'Response');
        await h.page.key('ArrowRight', 1);
        await until(() => hold.paused.length === 1, 'the third save\'s answer');
        await sleep(600); // its file event (150 ms after the write) arrives while the answer is held
        await hold.release(hold.paused[0]);
        d = await h.saved();
        await sleep(300);
        check(!(await h.rect('.edit .banner')) && canon(d) === canon(await h.edit()), 'the editor\'s own file event, before its save\'s answer, was taken for an outside write');

        // An outside write after the server wrote, while the answer is held: it loads after the answer.
        await h.page.key('ArrowRight', 1);
        await until(() => hold.paused.length === 2, 'the fourth save\'s answer');
        const outside = disk();
        textOf(outside, 'k3.bubble').text = 'written while the answer was out';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await sleep(600);
        await hold.release(hold.paused[1]);
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'written while the answer was out'`, {timeout: 4000, what: 'the outside write loading after the answer'});
        await sleep(200);
        check(!(await h.rect('.edit .banner')) && canon(await h.edit()) === canon(outside), 'the outside write that came during the save did not load cleanly');
        await hold.stop();

        // A save queued behind one that's out, with a drag started before it could go: it waits for
        // the end of the drag (one save for the drag, with the queued change in it).
        hold = await holdRequests(h, `*/api/project/${project}/edit`);
        await h.page.key('ArrowRight', 1);
        await until(() => hold.paused.length === 1, 'the save that is out');
        await h.page.key('ArrowRight', 1);
        await sleep(700); // its autosave queues a save behind the one that's out
        const g = await h.glyph('k1.label');
        await h.page.mouse('mouseMoved', g.cx, g.cy);
        await h.page.mouse('mousePressed', g.cx, g.cy, {modifiers: 4});
        for (let i = 1; i <= 5; i++) {
          await h.page.mouse('mouseMoved', g.cx + 4 * i, g.cy, {modifiers: 4});
          await sleep(30);
        }
        await hold.release(hold.paused[0]);
        await sleep(700);
        const during = hold.paused.length;
        await h.page.mouse('mouseReleased', g.cx + 20, g.cy, {modifiers: 4});
        check(during === 1, `a save queued before a drag went out during the drag (${during} saves out by then)`);
        await until(() => hold.paused.length === 2, 'the save after the drag');
        await hold.release(hold.paused[1]);
        d = await h.saved();
        check(canon(d) === canon(await h.edit()) && !(await h.rect('.edit .banner')), 'the drag\'s save missed something, or the banner came up');
      } finally {
        await hold.stop();
      }
      return 'a nudge during a save went out after it, on the hash it returned; the own file event before the answer and an outside write during it: no banner, the write loaded; a save queued before a drag waited for its end';
    },
  },
  {
    name: 'load-race',
    // A reload from disk (its project GET; the hash check before it is let through) is not applied over
    // a change made while it was on its way: the banner asks. Typing started while it was on its way
    // makes it wait for the typing to end. Of two overlapping reloads only the later one applies.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      const hold = await holdRequests(h, `${origin}/api/project/${project}`); // the exact URL: not /hash
      try {
        const outside = structuredClone(baseDoc);
        textOf(outside, 'k3.bubble').text = 'written by Claude';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await until(() => hold.paused.length === 1, 'the reload after the outside write');
        await h.page.key('ArrowRight', 1); // a nudge while the reload is out
        await hold.release(hold.paused[0]);
        await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 3000, what: 'the banner'});
        const ed = await h.edit();
        check(textOf(ed, 'k1.label').x != null && textOf(ed, 'k3.bubble').text !== 'written by Claude', `the reload replaced the nudge made while it was out: ${JSON.stringify(textOf(ed, 'k1.label'))}`);
        check(canon(disk()) === canon(outside), 'the outside write was overwritten');
      } finally {
        await hold.stop();
      }
      // Typing opened while the reload is on its way: the reload waits for the typing to end, then the
      // banner asks (the typing changed the line Claude also wrote).
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      const hold1 = await holdRequests(h, `${origin}/api/project/${project}`);
      try {
        const outside = structuredClone(baseDoc);
        textOf(outside, 'k1.label').text = 'written by Claude';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await until(() => hold1.paused.length === 1, 'the reload after the outside write');
        await h.page.key('Enter'); // typing opens on k1.label's words
        await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k1.label:text'`, {what: 'typing on k1.label'});
        await hold1.release(hold1.paused[0]);
        await sleep(400);
        const during = textOf(await h.edit(), 'k1.label').text;
        check(during === textOf(baseDoc, 'k1.label').text, `the reload was applied under the open typing box: "${during}"`);
        await h.page.type('!');
        await sleep(1550);
        check(canon(disk()) === canon(outside), 'idle typing overwrote an outside write');
        // Leaving now (⌘R, ⌘W) would lose the "!": its save would go out on the version before Claude's
        // write and be refused. The page asks first.
        const asks = await h.page.evaluate(`(() => { const ev = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(ev); return ev.defaultPrevented; })()`);
        check(asks, 'typing with an outside write waiting: reloading the page would not ask first');
        await h.page.key('Escape');
        await h.page.waitFor(`!!document.querySelector('.edit .banner')`, {timeout: 3000, what: 'the banner once the typing ended'});
        check(canon(disk()) === canon(outside), 'the typing overwrote the outside write');
      } finally {
        await hold1.stop();
      }
      // Two writes in a row, their reloads overlapping and answered out of order: the later one wins,
      // as one undo step, with no banner.
      await h.open();
      const hold2 = await holdRequests(h, `${origin}/api/project/${project}`);
      try {
        const depth0 = (await h.state()).undoDepth;
        const w1 = structuredClone(baseDoc);
        textOf(w1, 'k3.bubble').text = 'first write';
        fs.writeFileSync(file, JSON.stringify(w1, null, 2) + '\n');
        await until(() => hold2.paused.length === 1, 'the reload after the first write');
        const w2 = structuredClone(baseDoc);
        textOf(w2, 'k3.bubble').text = 'second write';
        fs.writeFileSync(file, JSON.stringify(w2, null, 2) + '\n');
        await until(() => hold2.paused.length === 2, 'the reload after the second write');
        await hold2.release(hold2.paused[1]);
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'second write'`, {timeout: 3000, what: 'the second write'});
        await hold2.release(hold2.paused[0]);
        await sleep(500);
        const st = await h.state();
        check(textOf(await h.edit(), 'k3.bubble').text === 'second write' && !(await h.rect('.edit .banner')) && st.undoDepth === depth0 + 1, `overlapping reloads: on screen "${textOf(await h.edit(), 'k3.bubble').text}", banner ${!!(await h.rect('.edit .banner'))}, undo steps ${st.undoDepth - depth0}`);
      } finally {
        await hold2.stop();
      }
      return 'a nudge made while a reload was out: kept on screen, the banner asks, the disk keeps the outside write; typing opened while it was out: the reload waited (leaving asked first), then the banner; overlapping reloads answered out of order: the later write, one undo step, no banner';
    },
  },
  {
    name: 'stream-resync',
    // A write whose file event never arrived (the event stream dropped it) loads when the stream
    // reconnects. Chrome's offline mode loses the event; the reconnect is the 'open' event the browser
    // fires on the same EventSource when it gets the stream back.
    async run(h) {
      const {identifier} = await h.page.send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => { const ES = window.EventSource; window.__es = []; window.EventSource = class extends ES { constructor(...a) { super(...a); window.__es.push(this); } }; })();`});
      const net = (offline) => h.page.send('Network.emulateNetworkConditions', {offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
      try {
        await h.open();
        await h.page.send('Network.enable');
        await net(true);
        await sleep(500);
        const outside = structuredClone(baseDoc);
        textOf(outside, 'k3.bubble').text = 'written while the stream was down';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await sleep(1200);
        await net(false);
        await sleep(800);
        check(textOf(await h.edit(), 'k3.bubble').text !== outside.texts.find((t) => t.id === 'k3.bubble').text, 'the file event was not lost, so the reconnect was not tested');
        await h.page.evaluate(`window.__es.at(-1).dispatchEvent(new Event('open')); true`);
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'written while the stream was down'`, {timeout: 4000, what: 'the missed write after the reconnect'});
        check(!(await h.rect('.edit .banner')), 'the banner came up for a write made while nothing was unsaved');
      } finally {
        await net(false).catch(() => {});
        await h.page.send('Network.disable').catch(() => {});
        await h.page.send('Page.removeScriptToEvaluateOnNewDocument', {identifier}).catch(() => {});
      }
      return 'a write whose file event was lost loaded when the stream reconnected';
    },
  },
  {
    name: 'stale-event',
    // The watcher reads edit.json 150 ms after it changes, so one save's file event can arrive after the
    // next save, carrying the older hash. That is not an outside write: no reload (no undo step, no
    // toast) and no banner over a change not yet saved, whether it comes between saves or during one.
    // The events go into the page's own event stream.
    async run(h) {
      const {identifier} = await h.page.send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => { const ES = window.EventSource; window.__es = []; window.EventSource = class extends ES { constructor(...a) { super(...a); window.__es.push(this); } }; })();`});
      const event = (hash) => h.page.evaluate(`window.__es.at(-1).dispatchEvent(new MessageEvent('message', {data: ${JSON.stringify(JSON.stringify({type: 'file', path: `${project}/edit.json`, hash}))}})); true`);
      const reloaded = async () => (await h.text('.toast'))?.includes('updated on disk') ?? false;
      let hold;
      try {
        await h.open();
        await h.clickOn('[data-lane-id="k1.label"]');
        await h.page.key('ArrowRight', 1);
        await h.saved();
        const h1 = hashOf(fs.readFileSync(file, 'utf8'));
        await h.page.key('ArrowRight', 1);
        await h.saved();
        const h2 = hashOf(fs.readFileSync(file, 'utf8'));
        check(h1 !== h2 && (await h.page.evaluate('__studio.savedHash')) === h2, 'setup: two saves did not give two hashes');
        // Between saves, nothing unsaved: the first save's late event.
        const depth = (await h.state()).undoDepth;
        await event(h1);
        await sleep(600);
        check((await h.state()).undoDepth === depth && !(await reloaded()) && !(await h.rect('.edit .banner')), `the late event of the editor's own earlier save reloaded the doc (undo steps +${(await h.state()).undoDepth - depth}, toast "${await h.text('.toast')}")`);
        // With a change not yet saved: no banner, and the change saves.
        await h.page.key('ArrowRight', 1);
        await event(h1);
        await sleep(250);
        check(!(await h.rect('.edit .banner')), "the late event of the editor's own earlier save raised the banner over a change not yet saved");
        let d = await h.saved();
        check(canon(d) === canon(await h.edit()) && !(await h.rect('.edit .banner')), 'the change made before the late event did not save cleanly');
        // During a save: the late event waits for the save's answer, then is checked against the disk.
        hold = await holdRequests(h, `*/api/project/${project}/edit`);
        await h.page.key('ArrowRight', 1);
        await until(() => hold.paused.length === 1, 'the save');
        const depth2 = (await h.state()).undoDepth;
        await event(h1);
        await sleep(200);
        await hold.release(hold.paused[0]);
        await hold.stop();
        d = await h.saved();
        await sleep(600);
        check((await h.state()).undoDepth === depth2 && !(await reloaded()) && !(await h.rect('.edit .banner')) && canon(d) === canon(await h.edit()), `the late event that came during a save reloaded the doc or raised the banner (undo steps +${(await h.state()).undoDepth - depth2}, toast "${await h.text('.toast')}")`);
        // A real outside write still loads: its event carries a hash the editor never saved.
        const outside = disk();
        textOf(outside, 'k3.bubble').text = 'written by Claude';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'written by Claude'`, {timeout: 4000, what: 'the outside write'});
      } finally {
        await hold?.stop();
        await h.page.send('Page.removeScriptToEvaluateOnNewDocument', {identifier}).catch(() => {});
      }
      return "an older own save's late event: between saves, with a change pending and during a save: no reload, no banner, the change saved; an outside write still loaded";
    },
  },
  {
    name: 'leftover-kept',
    // A change kept from leaving (its save was refused) while the project was already open again is not
    // dropped by a reload from disk there: it comes back, with the banner, the next time it opens.
    async run(h) {
      await h.open();
      await h.clickOn('[data-lane-id="k1.label"]');
      const x0 = textOf(disk(), 'k1.label').x;
      // Hold the editor's loads, its disk checks and its saves, by their exact URLs (not the renders or
      // other requests under the project path), to order them.
      const hold = await holdRequests(h, [
        `${origin}/api/project/${project}`,
        `${origin}/api/project/${project}/hash`,
        `${origin}/api/project/${project}/edit`,
      ]);
      const next = async (method, what) => {
        await until(() => hold.paused.some((p) => p.request.method === method), what);
        const i = hold.paused.findIndex((p) => p.request.method === method);
        const [p] = hold.paused.splice(i, 1);
        return p;
      };
      try {
        await h.page.key('ArrowRight', 1);
        await h.home(); // the editor closes: its save goes out, and is held
        const put = await next('PUT', 'the save on the way out');
        await h.openFromHome(); // open again while that save is out
        await hold.release(await next('GET', 'the load of the editor opened again'));
        await h.page.waitFor('!!window.__studio?.player', {what: 'the editor opened again'});
        await sleep(300);
        const outside = structuredClone(baseDoc);
        textOf(outside, 'k3.bubble').text = 'written by Claude';
        fs.writeFileSync(file, JSON.stringify(outside, null, 2) + '\n');
        const check1 = await next('GET', 'the check after the outside write');
        await hold.release(put); // refused: the disk changed under it
        await h.page.waitFor('!!document.querySelector("[data-unsaved-notice]")', {timeout: 4000, what: 'the notice that the change was not saved'});
        // With an editor open, the notice heads its column of notices (it doesn't float over the toast).
        check(await h.page.evaluate(`!!document.querySelector('.edit .notices > .notice-slot > [data-unsaved-notice]')`), 'the notice is not at the head of the open editor\'s notices');
        await hold.release(check1);
        await hold.release(await next('GET', 'the reload of the outside write'));
        await h.page.waitFor(`__studio.edit.texts.find((t) => t.id === 'k3.bubble').text === 'written by Claude'`, {timeout: 4000, what: 'the outside write in the editor'});
      } finally {
        await hold.stop();
      }
      check(textOf(disk(), 'k3.bubble').text === 'written by Claude' && textOf(disk(), 'k1.label').x === x0, 'the refused save changed the file');
      await h.home();
      await h.openFromHome();
      await h.page.waitFor(`!!window.__studio?.edit && !!document.querySelector('.edit .banner')`, {timeout: 6000, what: 'the banner over the change kept from leaving'});
      const kept = textOf(await h.edit(), 'k1.label').x;
      check(kept != null && kept !== x0 && textOf(disk(), 'k3.bubble').text === 'written by Claude', `the change kept from leaving: x ${x0} → ${kept} on screen`);

      // An editor closed before its first load came back leaves a kept change for the next one.
      // The app's notice ("Open … again to get them back") went as they came back.
      check(!(await h.rect('[data-unsaved-notice]')), 'the notice of the unsaved change stayed after the change came back');
      await h.button('.edit .banner', 'Load disk version');
      await h.page.waitFor(`!document.querySelector('.edit .banner')`, {what: 'the banner answered'});
      await h.clickOn('[data-lane-id="k1.label"]');
      const x1 = textOf(disk(), 'k1.label').x;
      const holdPut = await holdRequests(h, `*/api/project/${project}/edit`);
      try {
        await h.page.key('ArrowRight', 1);
        await h.home(); // the save on the way out is held...
        await until(() => holdPut.paused.length === 1, 'the save on the way out');
        const outside2 = disk();
        textOf(outside2, 'k3.bubble').text = 'written by Claude again';
        fs.writeFileSync(file, JSON.stringify(outside2, null, 2) + '\n');
        await sleep(300);
        await holdPut.release(holdPut.paused[0]); // ...and refused: the disk changed under it
        await h.page.waitFor('!!document.querySelector("[data-unsaved-notice]")', {timeout: 4000, what: 'the notice that the change was not saved'});
      } finally {
        await holdPut.stop();
      }
      const holdGet = await holdRequests(h, `${origin}/api/project/${project}`);
      try {
        await h.openFromHome();
        await until(() => holdGet.paused.length === 1, 'the first load of the editor opened again');
        await h.home(); // closed before that load came back
        await sleep(200);
        await holdGet.release(holdGet.paused[0]);
        await sleep(500);
      } finally {
        await holdGet.stop();
      }
      await h.openFromHome();
      await h.page.waitFor(`!!window.__studio?.edit && !!document.querySelector('.edit .banner')`, {timeout: 6000, what: 'the banner over the kept change, after an editor closed mid-load'});
      const kept2 = textOf(await h.edit(), 'k1.label').x;
      check(kept2 != null && kept2 !== x1 && textOf(disk(), 'k3.bubble').text === 'written by Claude again', `the change kept from leaving, after an editor closed mid-load: x ${x1} → ${kept2} on screen`);
      return `a change kept while the project was open again survived its reload from disk and came back with the banner (x ${x0} → ${kept}); one kept while an editor closed before its first load came back did too (x ${x1} → ${kept2})`;
    },
  },
  {
    name: 'off-frame',
    // Text placed past the frame's edge is cut at the edge in the editor, as in the mp4 (a render is the
    // 1080×1920 frame): nothing of it shows on the stage beside the video, also while typing on it.
    async run(h) {
      const doc = structuredClone(baseDoc);
      textOf(doc, 'k5.caption').x = 0.97;
      await h.open({doc});
      const w = textWindow(doc, textOf(doc, 'k5.caption'));
      await h.seek(w.from + 20);
      const canvas = await h.rect('[data-overlay]');
      const right = canvas.x + canvas.width;
      // Pixels brighter than the stage in a part of the page; text is white, so the light stage goes black here.
      await h.page.evaluate(`document.querySelector('.stage').style.background = '#000'; true`);
      const bright = async (name, clip) => {
        const f = path.join(out, `${h.size}-off-frame-${name}.png`);
        fs.writeFileSync(f, await h.page.screenshot(clip));
        const img = readRgb(f);
        let n = 0;
        for (let i = 0; i < img.data.length; i += 3) if (img.data[i] > 150 && img.data[i + 1] > 150 && img.data[i + 2] > 150) n++;
        return n;
      };
      const strips = async (name) => {
        const g = await h.glyph('k5.caption');
        check(g && g.x + g.width > right + 20, `setup: k5.caption does not run past the frame (glyphs ${JSON.stringify(g)}, frame right ${right})`);
        // Inside the frame, by its right edge: the caption shows there (the pixel test sees text). On a
        // loaded machine the page may not have painted the seek yet (round 8: one all-black strip in a
        // full run, deep in swap), so this waits up to 3 s for it; the strip beside is taken after.
        let inside = 0;
        for (const t0 = Date.now(); ; await sleep(200)) {
          inside = await bright(`${name}-inside`, {x: right - 60, y: g.y, width: 55, height: g.height});
          if (inside > 20 || Date.now() - t0 > 3000) break;
        }
        check(inside > 20, `the pixel test found no text inside the frame (${inside} bright pixels): it can't see any`);
        // The stage right of the frame, over the caption's lines, short of where its outline could be.
        return bright(`${name}-beside`, {x: right + 2, y: g.y, width: Math.min(g.x + g.width - 6, right + 200) - right - 2, height: g.height});
      };
      const shown = await strips('playhead');
      check(shown === 0, `${shown} bright pixels on the stage right of the frame, where k5.caption runs past the edge`);
      await h.clickOn('[data-lane-id="k5.caption"]');
      await h.page.key('Enter');
      await h.page.waitFor(`document.activeElement?.dataset?.typing === 'k5.caption:text'`, {what: 'typing on k5.caption'});
      await sleep(200);
      const typing = await strips('typing');
      check(typing === 0, `${typing} bright pixels right of the frame while typing on k5.caption`);
      // Typing at the end of the words, past the frame's edge: the caret goes out of the frame. The typing
      // layer clips without scrolling, so the typed line stays over the text it replaces.
      await h.page.evaluate(`(() => { const r = document.createRange(); r.selectNodeContents(document.activeElement); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`);
      await h.page.type(' and more');
      await sleep(150);
      // First what scrolled: a scroll that brought the caret into view would also pull the typed end
      // inside the frame, and must be reported as a scroll, not as the setup check below failing.
      const scrolled = await h.page.evaluate(`(() => { const out = []; for (let el = document.activeElement; el; el = el.parentElement) if (el.scrollLeft || el.scrollTop) out.push((el.getAttribute('class') || el.tagName) + ' ' + el.scrollLeft + ',' + el.scrollTop); return out; })()`);
      check(scrolled.length === 0, `typing past the frame's edge scrolled ${JSON.stringify(scrolled)}`);
      // That check means something only if typing is still open and the typed end is past the frame's
      // edge: measure the last character with a range over it (a collapsed caret can measure as zeros).
      const end = await h.page.evaluate(`(() => {
        const el = document.activeElement;
        if (el?.dataset?.typing !== 'k5.caption:text') return {typing: el?.dataset?.typing ?? null};
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let last = null;
        for (let n = w.nextNode(); n; n = w.nextNode()) if (n.length) last = n;
        if (!last) return {typing: el.dataset.typing, right: null};
        const r = document.createRange();
        r.setStart(last, last.length - 1);
        r.setEnd(last, last.length);
        return {typing: el.dataset.typing, text: last.data.slice(-9), right: r.getBoundingClientRect().right};
      })()`);
      check(end.typing === 'k5.caption:text' && end.right > right, `setup: typing on k5.caption ended or its typed end is inside the frame (${JSON.stringify(end)}, frame right ${right})`);
      await h.page.key('Escape');
      return 'k5.caption at x 0.97 runs past the frame: nothing of it beside the video, also while typing on it; typing past the edge scrolls nothing';
    },
  },
  {
    name: 'ctrl-click',
    // On a Mac, ctrl-click is the context-menu click. On a text on the video, a resize handle, a lane
    // block or a clip it selects nothing, starts no drag and changes nothing.
    async run(h) {
      await h.open();
      const w = textWindow(baseDoc, textOf(baseDoc, 'k1.label'));
      await h.seek(w.from + 20);
      const depth0 = (await h.state()).undoDepth;
      let g = await h.glyph('k1.label');
      await h.page.drag(g.cx, g.cy, g.cx + 40, g.cy + 20, {modifiers: 2});
      await sleep(300);
      let st = await h.state();
      check(st.selection == null && textOf(await h.edit(), 'k1.label').x == null && st.undoDepth === depth0 && !st.holding, `a ctrl-drag on k1.label: selection ${JSON.stringify(st.selection)}, x ${textOf(await h.edit(), 'k1.label').x}, undo +${st.undoDepth - depth0}, holding ${st.holding}`);
      await h.page.click(g.cx, g.cy); // a plain click selects it, with handles
      await sleep(250);
      check((await h.state()).selection?.id === 'k1.label', 'a plain click did not select k1.label');
      const e = await h.rect('[data-handle="e"]');
      await h.page.drag(e.cx, e.cy, e.cx + 40, e.cy, {modifiers: 2});
      await sleep(300);
      st = await h.state();
      check(textOf(await h.edit(), 'k1.label').w == null && textOf(await h.edit(), 'k1.label').scale == null && st.undoDepth === depth0 && !st.holding, `a ctrl-drag on a resize handle changed k1.label: ${JSON.stringify(textOf(await h.edit(), 'k1.label'))}`);
      const b = await h.grab('[data-lane-id="k6.caption"]');
      await h.page.drag(b.cx, b.cy, b.cx + 50, b.cy, {modifiers: 2});
      await sleep(300);
      st = await h.state();
      check(st.selection?.id === 'k1.label' && canon(await h.edit()) === canon(baseDoc) && st.undoDepth === depth0 && !st.holding, `a ctrl-drag on the k6.caption lane block: selection ${JSON.stringify(st.selection)}, k6.caption ${JSON.stringify(textOf(await h.edit(), 'k6.caption'))}`);
      // A ctrl-drag of clip k2 onto k4 doesn't reorder (a plain one does: clip-reorder).
      const c2 = await h.grab('.clip[data-clip-id="k2"]');
      const c4 = await h.rect('.clip[data-clip-id="k4"]');
      await h.page.drag(c2.cx, c2.cy, c4.cx, c4.cy, {modifiers: 2, steps: 20});
      await sleep(400);
      const order = (await h.edit()).clips.map((c) => c.id).join();
      check(order === baseDoc.clips.map((c) => c.id).join() && (await h.state()).undoDepth === depth0, `a ctrl-drag of clip k2 onto k4 reordered the clips: ${order}`);
      return 'ctrl-drags on a text, a resize handle, a lane block and a clip: nothing selected, moved, reordered or held';
    },
  },
  {
    name: 'render-error',
    // A render that fails part way (a clip whose file is cut in half) ends on "Export failed", and stays
    // there: Remotion still reports progress for a moment after it gives up, which must not put its
    // progress back in the place of the Export button. Tested at the render's end, not its start: the
    // first clip renders fine.
    async run(h) {
      const name = `zz-ui-renderfail-${stamp.toLowerCase()}-${h.size}`;
      const rdir = path.join(VIDEOS, name);
      fs.mkdirSync(path.join(rdir, 'raw'), {recursive: true});
      const black = fs.readFileSync(path.join(dir, 'raw', 'black.mp4'));
      fs.writeFileSync(path.join(rdir, 'raw', 'black.mp4'), black);
      fs.writeFileSync(path.join(rdir, 'raw', 'broken.mp4'), black.subarray(0, Math.floor(black.length / 2)));
      const doc = {version: 2, fps: 30, width: 1080, height: 1920, style: 'clean', texts: [],
        clips: [{id: 'a', src: 'raw/black.mp4', in: 0, out: 6}, {id: 'b', src: 'raw/broken.mp4', in: 0, out: 1}]};
      fs.writeFileSync(path.join(rdir, 'edit.json'), JSON.stringify(doc, null, 2) + '\n');
      try {
        await h.page.goto(`${origin}/api/projects`);
        await h.page.evaluate(`localStorage.clear(); localStorage.setItem('studio.tab','edit'); localStorage.setItem('studio.project', ${JSON.stringify(name)}); localStorage.setItem('studio.side','video'); true`);
        await h.page.goto(origin);
        await h.page.waitFor(`!!(window.__studio && window.__studio.edit && window.__studio.player)`, {timeout: 30000, what: 'the project in the editor'});
        await h.page.evaluate(`document.querySelector('[data-render]').click(); true`);
        await h.page.waitFor(`!!document.querySelector('.render.error, .render.done')`, {timeout: 90000, interval: 250, what: 'the render to end'});
        const said = await h.text('.render');
        check(said?.startsWith('Export failed'), `the render of a broken clip ended on: ${said}`);
        await sleep(5000);
        const later = await h.text('.render');
        const enabled = await h.page.evaluate(`document.querySelector('[data-render]')?.disabled === false`);
        await h.shot(`${h.size}-render-error`);
        check(later?.startsWith('Export failed'), `5 s after "Export failed" the line went back to: ${later}`);
        check(enabled, 'Export is still gone or disabled after the render failed');
        return `a render that fails part way (clip 2 is half a file) shows "${said.slice(0, 60)}…", still 5 s later, with Export enabled`;
      } finally {
        if (!keep) fs.rmSync(rdir, {recursive: true, force: true});
      }
    },
  },
  {
    name: 'v6-render',
    // 1g: the overlay can't reach an mp4. Root.tsx registers Vlog alone and nothing under remotion/
    // imports from src/, where the overlay lives. Then a throwaway copy of v6 is rendered with
    // Export while the editor shows a caption's outline and handles, and every frame is scanned
    // for the outline, the guides and the handles (scripts/scan-overlay.mjs). The scan is first shown
    // to find them: in the real overlay rendered to h264 (the editor's canvas with that caption
    // selected, from the test-only composition in scripts/overlay-probe/), and in lines and handles
    // drawn onto the render with ffmpeg.
    async run(h) {
      const root = fs.readFileSync(path.join(STUDIO, 'remotion/Root.tsx'), 'utf8');
      const ids = [...root.matchAll(/<Composition\b[^>]*?\bid="([^"]+)"/g)].map((m) => m[1]);
      check(ids.length === 1 && ids[0] === 'Vlog' && (root.match(/<Composition\b/g) || []).length === 1, `Root.tsx registers ${JSON.stringify(ids)}`);
      const fromSrc = fs.readdirSync(path.join(STUDIO, 'remotion')).filter((f) => /['"][^'"]*\bsrc\//.test(fs.readFileSync(path.join(STUDIO, 'remotion', f), 'utf8')));
      check(!fromSrc.length, `remotion/ files that mention src/: ${fromSrc.join(', ')}`);

      const v6 = `zz-ui-v6-${stamp.toLowerCase()}-${h.size}`;
      const v6dir = path.join(VIDEOS, v6);
      execFileSync('cp', ['-cR', path.join(VIDEOS, 'diml-v6-journal'), v6dir]);
      for (const sub of ['.studio', 'out']) fs.rmSync(path.join(v6dir, sub), {recursive: true, force: true});
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(v6dir, 'edit.json'), 'utf8'));
        await h.page.goto(`${origin}/api/projects`);
        await h.page.evaluate(`localStorage.clear(); localStorage.setItem('studio.tab','edit'); localStorage.setItem('studio.project', ${JSON.stringify(v6)}); localStorage.setItem('studio.side','video'); true`);
        await h.page.goto(origin);
        await h.page.waitFor('!!(window.__studio && window.__studio.edit && window.__studio.player)', {timeout: 30000, what: 'the v6 copy in the editor'});
        await h.page.evaluate('document.fonts.ready.then(() => true)');
        const w = textWindow(doc, textOf(doc, 'f12.caption'));
        await h.seek(w.from + 20);
        await h.page.waitFor(`(() => { const v = document.querySelector('.player-wrap video'); return v && v.readyState >= 2; })()`, {timeout: 20000, what: 'the clip under the playhead'});
        const g = await h.glyph('f12.caption');
        check(g, 'f12.caption is not on screen');
        await h.page.click(g.cx, g.cy);
        await sleep(250);
        check((await h.state()).selection?.id === 'f12.caption', 'clicking f12.caption on the video did not select it');
        const outline = await h.rect('[data-outline]');
        const {reported: scale} = await h.scale();
        const handles = await h.page.evaluate(`document.querySelectorAll('[data-handle]').length`);
        check(outline && handles === 6, `outline ${JSON.stringify(outline)}, ${handles} handles`);
        check(outline.width / scale > MIN_RUN + 40, `the outline is only ${(outline.width / scale).toFixed(0)} video px wide: too short for the scan to be a test`);
        await h.shot(`${h.size}-v6-render-outline`);
        const renderOnce = async () => {
          await h.page.evaluate(`document.querySelector('[data-render]').click(); true`);
          await h.page.waitFor(`!document.querySelector('.render.error')`, {timeout: 10000, what: 'the render line to leave the last error'});
          await h.page.waitFor(`!!document.querySelector('.render.done a, .render.error')`, {timeout: 20 * 60000, interval: 1000, what: 'the v6 render'});
          return h.text('.render.error');
        };
        let err = await renderOnce();
        // A video frame Remotion could not fetch in time is not what this scenario tests (it happens
        // here when the machine is short of memory, at v6's clip with four blur boxes, and the creator
        // can meet it too): render once more, and say so here and in the summary. Any other failure,
        // or a second one, fails the scenario.
        const retried = frameFetchTimeout(err);
        if (retried) err = await renderOnce();
        check(!err, `render failed: ${err}${retried ? ' (the second try; the first failed on a frame fetch that timed out)' : ''}`);
        if (retried) secondTries.push(`${h.size}: a frame of ${retried.file} at ${retried.time.toFixed(3)} s`);
        check(await h.rect('[data-outline]'), 'the outline was gone by the end of the render');
        const filename = await h.page.evaluate(`document.querySelector('.render.done a[download]').download`);
        check(filename && filename === path.basename(filename) && filename.endsWith('.mp4'), 'the export offers an MP4 download');
        const mp4 = path.join(v6dir, 'out', filename);
        const count = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).toString().trim().replace(/,+$/, ''));
        const frames = count(mp4);
        const total = totalFrames(doc);
        check(frames === total, `the mp4 has ${frames} frames, the edit ${total}`);
        // The scan finds the real overlay: f12.caption's outline and all six handles, in every frame.
        probe ??= renderOverlayProbe({videos: VIDEOS, project: 'diml-v6-journal', select: 'f12.caption', from: w.from + 20, frames: 30, file: path.join(out, 'overlay-probe.mp4')}).then(scanOverlay);
        const real = await probe;
        check(real.frames === 30 && caught(real) && real.handles.max === 6, `the scan missed the real overlay: ${describe(real)}`);
        // And lines of both colours and handles drawn onto this render.
        const marked = path.join(out, `${h.size}-v6-overlay-drawn.mp4`);
        drawOverlay(mp4, marked);
        const drawn = await scanOverlay(marked);
        check(drawn.frames === count(marked) && drawn.frames > 0 && caught(drawn) && drawn.magenta.maxRun >= MIN_RUN, `the scan missed the overlay drawn in: ${describe(drawn)}`);
        const r = await scanOverlay(mp4);
        check(r.frames === total, `the scan read ${r.frames} of the render's ${total} frames`);
        const crops = cropSpots(mp4, r.handles.lone.slice(0, 6), out, `${h.size}-v6`);
        check(r.clean, `overlay in the render: ${describe(r)} ${JSON.stringify(r.hits.slice(0, 3))}`);
        console.log(`      real overlay (probe): ${describe(real)}`);
        console.log(`      drawn overlay:        ${describe(drawn)}`);
        console.log(`      v6 render:            ${describe(r)}${crops.length ? `; crops: ${crops.map((f) => path.basename(f)).join(', ')}` : ''}`);
        return `${retried ? `[the first render failed: a frame fetch timed out (${retried.file} at ${retried.time.toFixed(3)} s); the second passed] ` : ''}Root registers only Vlog; remotion/ imports nothing from src/; rendered ${r.frames} frames while f12.caption was outlined (${(outline.width / scale).toFixed(0)} px wide, 6 handles): no outline (longest thin line cyan ${r.cyan.maxRun} px, magenta ${r.magenta.maxRun} px, under ${MIN_RUN}) and no handles in any frame. The same scan finds the real overlay's outline (${real.cyan.maxRun} px) and all 6 handles in ${real.handles.sets}/${real.frames} frames`;
      } finally {
        if (!keep) fs.rmSync(v6dir, {recursive: true, force: true});
      }
    },
  },
];

// ---------- run ----------
let probe; // the real overlay rendered to h264 and scanned, once per run (it doesn't depend on the Player size)
const secondTries = []; // renders that passed only on a second try (v6-render), named in the summary
const unknown = only?.filter((n) => !scenarios.some((s) => s.name === n)) ?? [];
if (unknown.length) {
  for (const d of [dir, dir2, out]) fs.rmSync(d, {recursive: true, force: true});
  console.error(`ui-check: no scenario named ${unknown.join(', ')} (there are: ${scenarios.map((s) => s.name).join(', ')})`);
  process.exit(2);
}
const results = [];
const scalesBySize = {};
let page = await launch({width: sizes[0][0], height: sizes[0][1]});
try {
  for (const [w, hgt] of sizes) {
    await page.viewport(w, hgt);
    let h = helpers(page);
    h.size = `${w}x${hgt}`;
    h.scales = scalesBySize[h.size] = [];
    for (const s of scenarios) {
      if (only && !only.includes(s.name)) continue;
      const errorsBefore = page.errors.length;
      const t0 = Date.now();
      try {
        const msg = await s.run(h);
        const errs = page.errors.slice(errorsBefore);
        check(!errs.length, `page errors: ${errs.slice(0, 3).join(' | ')}`);
        results.push({ok: true});
        console.log(`PASS  ${h.size}  ${s.name.padEnd(18)} ${msg} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      } catch (e) {
        results.push({ok: false});
        await h.shot(`${h.size}-${s.name}-FAIL`).catch(() => {});
        console.log(`FAIL  ${h.size}  ${s.name.padEnd(18)} ${e instanceof Fail || e instanceof Unanswered ? e.message : e.stack}`);
        // A page that stopped answering would fail every scenario after it: go on in a new Chrome.
        if (e instanceof Unanswered) {
          await page.close();
          page = await launch({width: w, height: hgt});
          h = Object.assign(helpers(page), {size: h.size, scales: h.scales});
        }
      }
    }
  }
} finally {
  await page.close();
  // The server snapshots each edit.json write to .studio/history 150 ms after it lands; let the last
  // ones (a save on closing the page) finish, so they can't re-create a folder being removed.
  await sleep(1000);
  if (!keep) for (const d of [dir, dir2]) fs.rmSync(d, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
// The two sizes must give the Player two different scales, or the mapping wasn't really tested.
const scaleList = Object.entries(scalesBySize).filter(([, v]) => v.length).map(([k, v]) => [k, v[0]]);
if (scaleList.length > 1) {
  const distinct = new Set(scaleList.map(([, v]) => v.toFixed(4))).size === scaleList.length;
  results.push({ok: distinct});
  console.log(`${distinct ? 'PASS' : 'FAIL'}  Player scale per size: ${scaleList.map(([k, v]) => `${k} → ${v.toFixed(4)}`).join(', ')}`);
}
const failed = results.filter((r) => !r.ok).length;
const again = secondTries.length ? `; ${secondTries.length} render${secondTries.length > 1 ? 's' : ''} passed only on a second try (${secondTries.join('; ')})` : '';
console.log(`ui-check: ${failed ? 'FAILED' : 'passed'}, ${results.length - failed}/${results.length} scenario runs at ${sizes.length} sizes${again} (screenshots in ${out})`);
process.exit(failed ? 1 : 0);
