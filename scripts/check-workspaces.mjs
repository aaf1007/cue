// End-to-end checks with generated video and the local chat fixture.
// Run against a sandbox Studio with STUDIO_CHAT_STUB=1 and STUDIO_REPO set.
// STUDIO_REPO=<sandbox> node scripts/check-workspaces.mjs --port 4318
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {checkStub, VIDEOS} from '../server/paths.ts';
import {emptyEdit} from '../shared/types.ts';
import {launch, sleep} from './cdp.mjs';

checkStub();
const portArg = process.argv.indexOf('--port');
const port = Number(portArg < 0 ? process.env.STUDIO_PORT ?? 4318 : process.argv[portArg + 1]);
assert.notEqual(port, 4317, 'Never target the live Studio.');
const url = 'http://127.0.0.1:' + port;
const stub = await fetch(url + '/api/chat/stub').then(r => r.json());
assert.equal(stub.stub, true, 'Refusing to run against a live provider');
const project = 'zz-workspaces-' + randomUUID().slice(0, 8);
const output = path.join(VIDEOS, '..', 'checks', project);
const dir = path.join(VIDEOS, project);
const file = path.join(dir, 'edit.json');
const doc = {
  ...emptyEdit(), notes: project,
  clips: [
    {id: 'coffee', src: 'raw/coffee.mp4', in: 0.5, out: 2.5, speed: 1.25},
    {id: 'rain', src: 'raw/rain.mp4', in: 0, out: 2},
  ],
  texts: [{id: 'caption', kind: 'caption', text: 'coffee first', clip: 'coffee'}],
};
const read = (editFile = file) => JSON.parse(fs.readFileSync(editFile, 'utf8'));
const copy = shot => fs.readFileSync(path.join(dir, 'raw', shot));
const report = text => console.log('ok    ' + text);
fs.mkdirSync(output, {recursive: true});
fs.mkdirSync(dir);
const page = await launch();
const evaluate = page.evaluate;
const json = JSON.stringify;
const query = selector => 'document.querySelector(' + json(selector) + ')';
const wait = (expression, what = expression) => page.waitFor(expression, {what, timeout: 14000});
const seen = selector => wait(query(selector) + '?.getBoundingClientRect().width > 0', selector + ' visible');
const shot = async name => fs.writeFileSync(path.join(output, name + '.png'), await page.screenshot());
const click = async selector => {
  await seen(selector);
  const point = await evaluate('(() => {const el=' + query(selector) + '; el.scrollIntoView({block:"nearest",inline:"nearest"});' +
    'const b=el.getBoundingClientRect(); const x=b.x+b.width/2, y=b.y+b.height/2, hit=document.elementFromPoint(x,y); return {x,y,covered:el.contains(hit)?null:hit?.outerHTML.slice(0,150)}})()');
  assert.equal(point.covered, null, selector + ' is covered by ' + point.covered);
  await page.click(point.x, point.y);
  await sleep(60);
};
const select = async (label, value) => {
  const selector = 'select[aria-label="' + label + '"]';
  await seen(selector);
  const changed = await evaluate('(() => {const el=' + query(selector) + ';if(el.disabled)return false;el.value=' + json(value) +
    ';el.dispatchEvent(new Event("change", {bubbles:true}));return el.value;})()');
  assert.equal(changed, value);
  await sleep(20);
};
const input = '.chat-input textarea';
const saved = async (editFile = file) => {
  await wait('!__studio.dirty && !__studio.saving && !__studio.holding', 'autosave');
  const current = await evaluate('window.__studio.edit');
  assert.deepEqual(current, read(editFile), 'The file must match the visible edit');
  return current;
};
const open = async () => {
  await page.goto(url);
  await wait('!!window.__studio?.player && !!window.__studio?.edit', 'project and player');
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(250);
};
const send = async msg => {
  await click(input);
  await page.type(msg);
  await page.key('Enter');
  await wait('!!document.querySelector(".agent-working")', 'turn started');
};
const finish = () => wait('!document.querySelector(".agent-working")', 'turn ended');
const focus = async id => {
  await click('[data-lane-id="' + id + '"]');
  await wait('__studio.selection?.id===' + json(id));
};
const audioVisible = () => wait(`['volume','fadeIn','fadeOut'].every(name => {
  const el = document.querySelector('[data-field="'+name+'"]');
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === el;
})`, 'audio controls in view without scrolling');
const setField = async (field, value) => {
  await click('[data-field="' + field + '"]');
  await page.key('a', 4, ['selectAll']);
  await page.type(String(value));
  await page.key('Tab');
};
const undo = async () => {
  const depth = await evaluate('__studio.undoDepth');
  await evaluate('document.activeElement?.blur();true');
  await page.key('z', 4);
  await wait('__studio.undoDepth===' + (depth - 1), 'one undo');
  return await saved();
};
const upload = async () => {
  await seen('.bin');
  const blob = copy('rain.mp4').toString('base64');
  await evaluate('(() => {const data = new DataTransfer(); const bytes=Uint8Array.from(atob(' + json(blob) + '),c=>c.charCodeAt(0));' +
    'data.items.add(new File([bytes],"coffee.MOV",{type:"video/quicktime"}));' +
    'document.querySelector(".bin").dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:data})); return true;})()');
};
const slider = async value => {
  await evaluate('(() => {const el=document.querySelector(".source-monitor input[type=range]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' + value +
    ');el.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  await wait('Math.abs(document.querySelector(".source-monitor video").currentTime-' + value + ')<0.025');
};
try {
  fs.mkdirSync(path.join(dir, 'raw'));
  for (const name of ['coffee', 'rain']) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      name === 'coffee' ? 'testsrc2=size=270x480:rate=30' : 'color=c=0x446db3:size=270x480:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-preset', 'ultrafast',
      '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', path.join(dir, 'raw', name + '.mp4')]);
  }
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  const got = await fetch(url + '/api/project/' + project).then(r => r.json());
  assert.equal(got.edit?.notes, project, 'The server and the check must use the same sandbox');
  // Observe the preview's actual audio graph without changing the audio connections.
  await page.send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
    const connect = MediaElementAudioSourceNode.prototype.connect;
    window.videoGains = new WeakMap();
    MediaElementAudioSourceNode.prototype.connect = function (node, ...args) {
      if (node instanceof GainNode) window.videoGains.set(this.mediaElement, node.gain);
      return connect.call(this, node, ...args);
    };
  })()`});
  await page.goto(url + '/api/projects');
  await evaluate('localStorage.clear(); localStorage.setItem("studio.tab","edit"); localStorage.setItem("studio.project",' + json(project) + ');true');
  await open();
  await seen(input);
  await shot('01-conversation');
  await seen('.app.ws-a .ws-switch');
  await click('.ws-switch button:last-child');
  await seen('.app.ws-c .tl-scroll');
  await shot('01-timeline');
  await select('Model', 'claude-haiku-5-5');
  await focus('caption');
  await seen('.chat-target');
  await send('Make this caption bigger');
  await finish();
  await seen('.msg.turn');
  assert.equal((await saved()).texts[0].scale, 1.25);
  assert.equal(await evaluate('__studio.undoDepth'), 1);
  await click('.msg.turn button');
  await wait('document.querySelector(".msg.turn").textContent.includes("undone")');
  assert.deepEqual(await saved(), doc);
  report('Hybrid applies one selected edit, Undo this turn restores the file');

  await select('Model', 'gpt-6-luna');
  await send('Put rain first');
  await finish();
  await seen('[data-proposal]');
  assert.deepEqual(await saved(), doc);
  await click('[data-proposal] button:not([aria-label]):not(.primary)');
  await seen('dialog[open] .review-tabs');
  await wait('Array.from(document.querySelectorAll("dialog video")).some(v=>v.readyState>=2)', 'proposed video decoded');
  await wait('document.querySelector(".review-moments button")?.textContent.includes("0.00s")', 'comparison starts at the first change');
  await wait('Array.from(document.querySelectorAll("dialog video")).some(v=>v.src.includes("rain.mp4")&&v.readyState>=2&&v.currentTime<0.25)', 'rain at the proposed opening');
  await shot('02-comparison');
  await click('dialog .review-tabs button:first-child');
  assert.equal(await evaluate('document.querySelector(".review-tabs button:first-child").ariaPressed'), 'true');
  await wait('Array.from(document.querySelectorAll("dialog video")).some(v=>v.src.includes("coffee.mp4")&&v.readyState>=2&&v.currentTime<0.8)', 'coffee at the original opening');
  assert.deepEqual(read(), doc);
  await click('dialog .review-tabs button:last-child');
  await click('dialog button.primary');
  await wait('!document.querySelector("dialog[open]")', 'proposal applied');
  const reordered = await saved();
  assert.deepEqual(reordered.clips.map(c => c.id), ['rain', 'coffee']);
  assert.equal(reordered.texts[0].clip, 'coffee');
  assert.deepEqual(await undo(), doc);
  report('Order preview is non-destructive, Apply commits one undoable change');

  await select('Edit approval', 'Review');
  await focus('caption');
  await send('Make this caption bigger');
  await finish();
  await seen('[data-proposal]');
  assert.deepEqual(read(), doc);
  await click('[aria-label="Dismiss suggestion"]');
  assert.equal(await evaluate('document.querySelectorAll("[data-proposal]").length'), 0);
  assert.deepEqual(read(), doc);
  await select('Edit approval', 'Ask');
  await send('Change my opening');
  await finish();
  assert.equal(await evaluate('document.querySelectorAll("[data-proposal]").length'), 0);
  await select('Agent role', 'Team review');
  const responses = await evaluate('document.querySelectorAll(".msg.assistant").length');
  await send('Check the captions and pacing');
  await finish();
  assert.equal(await evaluate('document.querySelectorAll(".msg.assistant").length'), responses + 2);
  assert.equal(await evaluate('document.querySelectorAll(".agent-pointer").length'), 2);
  await click('.pointer-toggle');
  assert.equal(await evaluate('document.querySelectorAll(".agent-pointer").length'), 0);
  await click('.pointer-toggle');
  await click('.agent-pointer[data-role="Type"]');
  assert.equal(await evaluate('__studio.selection.id'), 'caption');
  await shot('03-team');
  assert.deepEqual(await saved(), doc);
  report('Review and Ask stay non-destructive, two agent replies produce navigable, hideable pins');

  await select('Agent role', 'Director');
  await select('Edit approval', 'Hybrid');
  await send('Stop this request (slow)');
  await click('.chat-head button:not(.chat-new)');
  await finish();
  assert.deepEqual(await saved(), doc);
  await send('Make this caption bigger');
  await click('[data-clip-id="rain"]');
  await finish();
  await seen('[data-proposal]');
  assert.deepEqual(await saved(), doc);
  await wait('document.querySelector("[data-proposal] [role=status]")?.textContent.includes("selection changed")', 'reason for review');
  await click('[aria-label="Dismiss suggestion"]');
  report('Stop and a selection change both prevent an incoming automatic edit');

  await focus('caption');
  await send('Make this caption bigger');
  await evaluate('document.activeElement.blur();true');
  await page.key('ArrowRight', 1);
  await finish();
  await seen('[data-proposal]');
  const mine = await saved();
  assert.notDeepEqual(mine, doc);
  assert.equal(mine.texts[0].scale, undefined);
  await click('[data-proposal] .primary');
  await wait('document.querySelector("[data-proposal] [role=alert]")?.textContent.includes("changed")', 'stale proposal error');
  assert.deepEqual(await saved(), mine);
  await click('[aria-label="Dismiss suggestion"]');
  assert.equal(await evaluate('document.querySelectorAll(".msg.error").length'), 0);
  assert.deepEqual(await undo(), doc);
  report('A late result cannot overwrite a manual change, even with Apply');

  await click('[data-clip-id="coffee"]');
  fs.writeFileSync(path.join(dir,'raw','unreadable.mov'), 'invalid');
  await click('.bin-head button');
  await wait('document.querySelector(".bin-unreadable")?.textContent.includes("unreadable.mov")');
  const originalBytes = copy('coffee.mp4');
  await upload();
  await wait('document.querySelectorAll(".source-tile").length===3', 'drop finished');
  assert.deepEqual(copy('coffee.mp4'), originalBytes);
  assert.deepEqual(copy('coffee-2.MOV'), copy('rain.mp4'));
  await click('.source-tile .bin-item[title^="raw/rain.mp4"]');
  await wait('document.querySelector("dialog video")?.readyState>=2', 'source decoded');
  await slider(0.5);
  await page.key('i');
  await slider(2);
  await page.key('o');
  await shot('04-source');
  await click('dialog.source-monitor button.primary');
  await wait('__studio.edit.clips.length===3');
  const inserted = (await saved()).clips[1];
  assert.equal(inserted.src, 'raw/rain.mp4');
  assert.equal(inserted.in, 0.5);
  assert.equal(inserted.out, 2);
  assert.deepEqual(await undo(), doc);
  await click('[data-clip-id="coffee"]');
  await click('.source-tile .bin-item[title^="raw/rain.mp4"]');
  await wait('document.querySelector("dialog video")?.readyState>=2');
  await slider(0.75);
  await click('.source-points button:first-child');
  await click('.source-monitor .primary + button');
  const replaced = await saved();
  assert.deepEqual(replaced.clips[0], {...doc.clips[0], src:'raw/rain.mp4', in:0.75, out:2.75});
  assert.deepEqual(replaced.texts, doc.texts);
  assert.deepEqual(await undo(), doc);
  report('Drop import, collision handling, I/O marks, insert, replacement and undo');

  await click(input);
  await page.type('Remember this draft');
  const messages = await evaluate('document.querySelectorAll(".msg").length');
  await open();
  assert.equal(await evaluate('document.querySelector(".chat-input textarea").value'), 'Remember this draft');
  assert.equal(await evaluate('document.querySelectorAll(".msg").length'), messages);
  assert.equal(await evaluate('document.querySelector("[aria-label=Model]").value'), 'gpt-6-luna');
  assert.deepEqual(await saved(), doc);
  report('Project draft, chosen model, conversation and cut survive a reload');
  await click('.chat-new');
  assert.equal(await evaluate('document.querySelector(".chat-input textarea").value'), '');
  assert.equal(await evaluate('document.querySelectorAll(".msg").length'), 0);
  await click('.chat-recent');
  await click('.chat-history-list button');
  assert.equal(await evaluate('document.querySelector(".chat-input textarea").value'), 'Remember this draft');
  assert.equal(await evaluate('document.querySelectorAll(".msg").length'), messages);
  report('New saves the current conversation, History brings back its messages and draft');

  await click('.ws-switch button:last-child');
  await focus('caption');
  await evaluate('localStorage.setItem("studio.section.clip.Audio", "0"); true');
  await click('[data-wave-id="rain"]');
  await audioVisible();
  assert.equal(await evaluate('__studio.selection.id'), 'rain');
  assert.equal(await evaluate('__studio.frame'), 48);
  await wait('!!Array.from(document.querySelectorAll(".player-wrap video")).find(el=>el.src.includes("rain.mp4") && el.readyState>=2)', 'rain video ready');
  await evaluate('window.rainVideo=Array.from(document.querySelectorAll(".player-wrap video")).find(el=>el.src.includes("rain.mp4"));true');
  await setField('volume', 150);
  await setField('fadeIn', 0.35);
  await setField('fadeOut', 0.6);
  const mixed = await saved();
  assert.deepEqual(mixed.clips[1], {...doc.clips[1], volume: 1.5, fadeIn: 0.35, fadeOut: 0.6});
  await wait('!!document.querySelector("[data-wave-id=rain] .tm-env-line")', 'waveform fade envelope');
  assert.ok(await evaluate('rainVideo.isConnected && rainVideo.readyState>=2'), 'the picture dropped while crossing 100% volume');
  for (const frame of [54, 72, 99]) {
    // The edit samples audio at each frame's midpoint. Rain starts after 48 output frames.
    const t = (frame - 48 + 0.5) / 30;
    const gain = 1.5 * Math.min(1, t / 0.35, (2 - t) / 0.6);
    await evaluate('__studio.player.seekTo(' + frame + ');true');
    await wait('__studio.frame===' + frame + ' && Math.abs(videoGains.get(rainVideo)?.value-' + gain + ')<0.002', 'preview gain at frame ' + frame);
  }
  await click('.tp-mute');
  await wait('document.querySelector("[data-audio-lane]").classList.contains("off")', 'monitor muted');
  assert.deepEqual(read(), mixed);
  await click('.tp-mute');
  await shot('06-waveform');
  await click('.ws-switch button:first-child');
  assert.equal(await evaluate('document.querySelector(".stage-audio").textContent'), '150%');
  await click('.stage-audio');
  await audioVisible();
  await shot('07-conversation-audio');
  assert.deepEqual(await saved(), mixed);
  await undo();
  await undo();
  assert.deepEqual(await undo(), doc);
  report('Waveforms and the selected clip open audio controls, volume and fades undo across layouts');

  const kept = name => evaluate('sessionStorage.getItem("studio.recovery.' + name + '") !== null');

  // A large cut whose save is interrupted by leaving the page comes back as a recovered cut, not lost.
  // It has a project of its own, so the saved history of the cut above, which the versions step reads, stays as it is.
  const late = 'zz-recovery-' + randomUUID().slice(0, 8);
  const lateDir = path.join(VIDEOS, late);
  const lateFile = path.join(lateDir, 'edit.json');
  const large = {...doc, notes: 'ア'.repeat(25000)};
  try {
    fs.cpSync(path.join(dir, 'raw'), path.join(lateDir, 'raw'), {recursive: true});
    fs.writeFileSync(lateFile, JSON.stringify(large, null, 2) + '\n');
    await evaluate('localStorage.setItem("studio.project", ' + json(late) + '); true');
    await open();
    await page.send('Network.enable');
    await page.send('Network.setBlockedURLs', {urls: [url + '/api/project/' + late + '/edit']});
    try {
      await click('.ws-switch button:last-child');
      await seen('.app.ws-c .tl-scroll');
      await click('[data-wave-id="coffee"]');
      await wait('__studio.selection?.id==="coffee"', 'coffee selected');
      await page.key('d', 4);
      await wait('__studio.edit.clips.length===3', 'duplicated shot');
      await wait('__studio.dirty', 'unsaved cut');
      const dialogs = page.dialogs.length;
      await page.goto(url + '/api/chat/stub');
      assert.ok(page.dialogs.length > dialogs, 'leaving an unsaved large cut must ask first');
      assert.equal(page.dialogs.at(-1).type, 'beforeunload');
      assert.deepEqual(read(lateFile), large, 'the blocked save must leave the disk unchanged');
    } finally {
      await page.send('Network.setBlockedURLs', {urls: []});
    }
    await open();
    await wait('!!document.querySelector(".banner.recovered")', 'recovered cut banner');
    assert.match(await evaluate('document.querySelector(".banner.recovered").textContent'), /Recovered changes/);
    assert.equal(await evaluate('__studio.edit.clips.length'), 3);
    assert.deepEqual(read(lateFile), large, 'the disk must still hold the saved cut');
    assert.equal(await kept(late), true, 'the recovered cut must stay in the tab until the creator chooses');
    await evaluate('[...document.querySelectorAll(".banner button")].find(b => b.textContent === "Load disk version").click(); true');
    await wait('__studio.edit.clips.length===2 && !document.querySelector(".banner.recovered")', 'disk version loaded');
    assert.deepEqual(await saved(lateFile), large);
    assert.equal(await kept(late), false, 'a cut given up must not come back');
    report('A large cut left before its save finished is offered back as recovered, and Load disk version restores the file');
  } finally {
    await evaluate('localStorage.setItem("studio.project", ' + json(project) + '); true').catch(() => {});
    fs.rmSync(lateDir, {recursive: true, force: true});
  }

  // A small cut whose autosave is still in flight when the page is left comes back as recovered, not lost.
  // Its save is held in CDP Fetch until the page has left, then failed, so the disk keeps the saved cut.
  const quick = 'zz-recovery-' + randomUUID().slice(0, 8);
  const quickDir = path.join(VIDEOS, quick);
  const quickFile = path.join(quickDir, 'edit.json');
  const small = {...doc, notes: quick};
  const quickPaused = [];
  let intercepting = false;
  const stopPausing = page.on('Fetch.requestPaused', ({requestId, request}) => {
    if (request.method === 'PUT') quickPaused.push(requestId);
    else void page.send('Fetch.continueRequest', {requestId});
  });
  const stopInterception = async () => {
    if (!intercepting) return;
    intercepting = false;
    await page.send('Fetch.disable');
    stopPausing();
  };
  const until = async (condition, what) => {
    for (let i = 0; i < 700 && !condition(); i++) await sleep(20);
    assert.ok(condition(), what);
  };
  try {
    fs.cpSync(path.join(dir, 'raw'), path.join(quickDir, 'raw'), {recursive: true});
    fs.writeFileSync(quickFile, JSON.stringify(small, null, 2) + '\n');
    await evaluate('localStorage.setItem("studio.project", ' + json(quick) + '); true');
    await open();
    await wait('__studio.edit.clips.length===2 && !__studio.dirty && !__studio.saving', 'small cut loaded');
    intercepting = true;
    await page.send('Fetch.enable', {patterns: [{urlPattern: url + '/api/project/' + quick + '/edit', requestStage: 'Request'}]});
    await click('[data-clip-id=coffee]');
    await page.key('d', 4);
    await wait('__studio.edit.clips.length===3 && __studio.dirty', 'duplicated shot');
    await until(() => quickPaused.length === 1, 'the autosave PUT was held in flight');
    const candidate = await evaluate('__studio.edit');
    await page.goto(url + '/api/chat/stub');
    assert.deepEqual(read(quickFile), small, 'the held save must leave the disk unchanged');
    await page.send('Fetch.failRequest', {requestId: quickPaused[0], errorReason: 'Failed'});
    await stopInterception();
    // Studio opens on another project first: the notice names the one with work to get back.
    await evaluate('localStorage.setItem("studio.project", ' + json(project) + '); true');
    await open();
    await wait('document.querySelector("[data-unsaved-notice]")?.textContent.includes(' + json(quick) + ')', 'notice naming the project with unsaved work');
    await shot('07-unsaved-notice');
    await evaluate('localStorage.setItem("studio.project", ' + json(quick) + '); true');
    await open();
    await wait('!!document.querySelector(".banner.recovered")', 'recovered small cut banner');
    assert.equal(await evaluate('!!document.querySelector("[data-unsaved-notice]")'), false, 'the open project must leave the notice');
    assert.match(await evaluate('document.querySelector(".banner.recovered").textContent'), /Recovered changes/);
    assert.equal(await evaluate('__studio.edit.clips.length'), 3, 'the unsaved duplicate must be present');
    assert.deepEqual(read(quickFile), small, 'the disk must still hold the saved cut');
    await evaluate('[...document.querySelectorAll(".banner button")].find(b => b.textContent === "Keep recovered work").click(); true');
    await wait('!document.querySelector(".banner.recovered") && !__studio.holding', 'recovered work kept');
    assert.deepEqual(await saved(quickFile), candidate);
    assert.equal(await kept(quick), false, 'a saved cut must not come back');
    report('A small cut whose autosave was in flight when the page was left is offered back as recovered, and Keep recovered work saves it');
  } finally {
    await stopInterception().catch(() => {});
    await evaluate('localStorage.setItem("studio.project", ' + json(project) + '); true').catch(() => {});
    fs.rmSync(quickDir, {recursive: true, force: true});
  }

  // Back returns to a page as it was left, while a later page in the tab may have kept a cut of its own, or dealt
  // with the one the first page left unsaved.
  const twice = 'zz-recovery-' + randomUUID().slice(0, 8);
  const twiceDir = path.join(VIDEOS, twice);
  const twiceFile = path.join(twiceDir, 'edit.json');
  const first = {...doc, notes: twice + 'ア'.repeat(25000)}; // too large for the save sent as the page goes
  const saves = blocked => page.send('Network.setBlockedURLs', {urls: blocked ? [url + '/api/project/' + twice + '/edit'] : []});
  const answer = label => evaluate('[...document.querySelectorAll(".banner button")].find(b => b.textContent === ' + json(label) + ').click(); true');
  const openAgain = async (query = '') => {
    await page.goto(url + '/' + query);
    await wait('!!window.__studio?.edit', 'editor with the cut loaded');
  };
  const start = async () => {
    fs.writeFileSync(twiceFile, JSON.stringify(first, null, 2) + '\n');
    await saves(false);
    await openAgain();
    await wait('__studio.edit.clips.length===2 && !__studio.dirty', 'saved cut loaded');
    await evaluate('window.cached = null; addEventListener("pageshow", ev => { window.cached = ev.persisted; }); true');
  };
  const duplicate = async () => {
    const count = await evaluate('__studio.edit.clips.length');
    await click('[data-clip-id=coffee]');
    await page.key('d', 4);
    await wait('__studio.edit.clips.length===' + (count + 1) + ' && __studio.dirty', 'duplicated shot');
  };
  const back = async () => {
    await evaluate('history.back(); true').catch(() => {});
    await sleep(300);
    await wait('window.cached===true', 'first page back from the back/forward cache');
  };
  try {
    fs.cpSync(path.join(dir, 'raw'), path.join(twiceDir, 'raw'), {recursive: true});
    fs.writeFileSync(twiceFile, JSON.stringify(first, null, 2) + '\n');
    await evaluate('localStorage.setItem("studio.project", ' + json(twice) + '); true');
    await page.send('Network.enable');

    await start();
    await openAgain('?later');
    await saves(true);
    await duplicate();
    await back();
    await saves(false);
    await wait('!!document.querySelector(".banner.recovered") && __studio.edit.clips.length===3', 'cut the later page kept');
    assert.equal(await kept(twice), true);
    await answer('Keep recovered work');
    await wait('!document.querySelector(".banner") && !__studio.dirty', 'later cut saved');
    assert.equal(read(twiceFile).clips.length, 3);
    assert.equal(await kept(twice), false);

    await start();
    await saves(true);
    await duplicate();
    await openAgain('?later');
    await saves(false);
    await wait('!!document.querySelector(".banner.recovered")', 'cut offered on the later page');
    await answer('Load disk version');
    await wait('!document.querySelector(".banner") && __studio.edit.clips.length===2', 'cut given up');
    await back();
    await wait('!!document.querySelector(".banner.recovered") && __studio.edit.clips.length===3', 'cut given up elsewhere asked about');
    await sleep(900); // past the autosave
    assert.deepEqual(read(twiceFile), first, 'a cut given up on a later page must not be saved unasked');
    await answer('Load disk version');
    await wait('!document.querySelector(".banner") && __studio.edit.clips.length===2 && !__studio.dirty', 'disk version loaded');

    await start();
    await saves(true);
    await duplicate();
    await openAgain('?later');
    await saves(false);
    await wait('!!document.querySelector(".banner.recovered")', 'cut offered on the later page');
    await answer('Keep recovered work');
    await wait('!document.querySelector(".banner") && !__studio.dirty', 'cut saved on the later page');
    await back();
    await wait('!__studio.dirty && !document.querySelector(".banner")', 'cut saved elsewhere, nothing to ask');
    assert.equal(read(twiceFile).clips.length, 3);
    report('Back to an earlier page offers a cut the later page kept, and never saves one it gave up');
  } finally {
    await saves(false).catch(() => {});
    await evaluate('localStorage.setItem("studio.project", ' + json(project) + '); true').catch(() => {});
    fs.rmSync(twiceDir, {recursive: true, force: true});
  }
  await open();
  assert.deepEqual(await saved(), doc);
  assert.equal(await evaluate('__studio.undoDepth'), 0);
  const versions = async () => {
    await click('.version-trigger');
    await wait('document.querySelector("dialog.versions button.primary")?.disabled === false', 'earlier version available');
  };
  await versions();
  await wait('document.querySelector(".versions video")?.readyState >= 2', 'saved version decoded');
  assert.match(await evaluate('document.querySelector(".version-list").textContent'), /150% volume/);
  await shot('08-versions');
  await click('.versions .review-tabs button:first-child');
  assert.equal(await evaluate('document.querySelector(".versions button.primary").disabled'), true);
  await click('.versions .review-tabs button:last-child');
  assert.deepEqual(read(), doc, 'comparing versions changed the cut');
  await click('.versions button.primary');
  await wait('!document.querySelector("dialog[open]") && __studio.undoDepth===1', 'restored as one edit');
  const restored = await saved();
  assert.equal(restored.clips[1].volume, 1.5);
  assert.deepEqual(await undo(), doc);
  await versions();
  const external = {...doc, notes: 'New note from another window'};
  fs.writeFileSync(file, JSON.stringify(external, null, 2) + '\n');
  await wait('document.querySelector(".versions [role=alert]")?.textContent.includes("changed")', 'guard against stale restore');
  assert.equal(await evaluate('document.querySelector(".versions button.primary").disabled'), true);
  await click('[aria-label="Close versions"]');
  assert.deepEqual(await saved(), external);
  assert.deepEqual(await undo(), doc);
  report('Compare and restore after a reload, undo in one step, preserve an edit from another window');
  assert.deepEqual(page.errors, []);
  console.log('Workspace checks passed. Screenshots in ' + output);
} catch (err) {
  await shot('failed').catch(() => {});
  console.error('Last messages', await evaluate('Array.from(document.querySelectorAll(".chat-list > *")).slice(-4).map(e=>e.textContent.slice(0,160))').catch(() => []));
  console.error('Browser errors', page.errors.slice(-3), 'Screenshots in', output);
  throw err;
} finally {
  await page.close();
  if (!process.argv.includes('--keep')) fs.rmSync(dir, {recursive: true, force: true});
}
