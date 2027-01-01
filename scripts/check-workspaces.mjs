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
const shows = selector => query(selector) + '?.checkVisibility({visibilityProperty: true}) === true';
const seen = selector => wait(shows(selector) + ' && ' + query(selector) + '.getBoundingClientRect().width > 0', selector + ' visible');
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
const strip = name => '.strip-btn[aria-label="' + name + '"]';
// Chat in front, with whatever is selected still selected: a clip's or text's properties take its place when picked.
const chat = async () => {
  if (await evaluate(shows(input))) return;
  await click(await evaluate('!!' + query('.strip-back')) ? '.strip-back' : strip('Chat'));
};
// A card is closed by Escape, which must not reach the editor.
const closeCard = async () => {
  await page.key('Escape');
  await wait('!document.querySelector(".card")', 'the menu closed');
};
// The model and the role are in the menu at the composer's right.
const choose = async (label, value) => {
  await chat();
  await click('.chat-model');
  await select(label, value);
  await closeCard();
};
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
  await chat();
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
  await shot('01-chat');
  // Typed jump and arrow navigation on the playhead. Only the playhead moves: no edit, no undo step, same selection.
  const jumpField = '.tp-input';
  const blurAll = () => evaluate('document.activeElement?.blur();true');
  const jump = async text => {
    await blurAll();
    await click(jumpField);
    await page.key('a', 4, ['selectAll']);
    await page.type(text);
    await page.key('Enter');
    await sleep(40);
  };
  // Home and End are not in the cdp key table, so they are sent as raw key events.
  const arrow = async (key, frame) => {
    await blurAll();
    const raw = {Home: [36], End: [35]}[key];
    if (raw) {
      await page.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: raw[0]});
      await page.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code: key, windowsVirtualKeyCode: raw[0]});
    } else await page.key(key);
    await wait('__studio.frame===' + frame, key + ' to frame ' + frame);
  };
  const jumpBefore = await evaluate('({frame: __studio.frame, selection: __studio.selection?.id ?? null, depth: __studio.undoDepth, time: document.querySelector(".tp-input").value})');
  // Frames: coffee (sped 1.25) is 0–47, rain is 48–107.
  await jump('00:00:00:24');
  await wait('__studio.frame===24', 'typed timecode to frame 24');
  assert.equal(await evaluate('document.querySelector(".tp-input").value'), '00:00:00:24');
  await jump('0.8');
  await wait('__studio.frame===24', 'typed seconds to the same frame 24 on the sped shot');
  await jump('1:75');
  await wait('document.querySelector(".tp-input")?.getAttribute("aria-invalid")==="true" && document.querySelector(".tp-error")?.textContent.includes("Not a valid time")', 'invalid entry message');
  assert.equal(await evaluate('__studio.frame'), 24, 'an invalid entry must not move the playhead');
  await page.key('Escape');
  await wait('document.activeElement?.className!=="tp-input" && document.querySelector(".tp-input").value==="00:00:00:24" && document.querySelector(".tp-input").getAttribute("aria-invalid")==="false"', 'Escape drops the draft');
  assert.equal(await evaluate('__studio.frame'), 24);
  await arrow('ArrowDown', 48);
  await arrow('ArrowDown', 107);
  await arrow('ArrowUp', 48);
  await arrow('ArrowUp', 0);
  await arrow('End', 107);
  await arrow('Home', 0);
  assert.deepEqual(await saved(), doc, 'navigation must not change the cut');
  assert.equal(await evaluate('__studio.undoDepth'), jumpBefore.depth, 'navigation must not add undo steps');
  assert.equal(await evaluate('__studio.selection?.id ?? null'), jumpBefore.selection, 'navigation must not change the selection');
  // Narrow panel: the hint must stay inside a 360 px screen.
  await page.viewport(360, 740);
  await blurAll();
  await click(jumpField);
  await seen('.tp-hint');
  const hint = await evaluate('(() => {const r=document.querySelector(".tp-hint").getBoundingClientRect(); return {left:r.left, right:r.right, width:innerWidth}})()');
  assert.ok(hint.left >= 0 && hint.right <= hint.width + 0.5, 'the jump hint must fit a 360 px screen: ' + JSON.stringify(hint));
  await shot('01c-jump-hint-360');
  await page.key('Escape');
  await page.viewport(1440, 900);
  await sleep(100);
  if (await evaluate('__studio.frame') !== jumpBefore.frame) await jump(jumpBefore.time);
  assert.equal(await evaluate('__studio.frame'), jumpBefore.frame, 'the playhead returns to where it was');
  assert.deepEqual(await saved(), doc);
  assert.equal(await evaluate('__studio.undoDepth'), jumpBefore.depth);
  report('Typed jump, invalid entry and Escape, arrows and Home/End move the playhead, not the cut, the undo history or the selection');
  await choose('Model', 'claude-haiku-5-5');
  await focus('caption');
  await seen('.inspector[data-panel="text"]');
  await chat();
  assert.equal(await evaluate('__studio.selection?.id'), 'caption', 'going back to Chat must keep the selection');
  await seen('.chat-target');
  await send('Make this caption bigger');
  await finish();
  await seen('.msg.turn');
  assert.equal((await saved()).texts[0].scale, 1.25);
  assert.equal(await evaluate('__studio.undoDepth'), 1);
  await click('.msg.turn button');
  await wait('document.querySelector(".msg.turn").textContent.includes("undone")');
  assert.deepEqual(await saved(), doc);
  report('Chat applies one selected edit, Undo this turn restores the file');

  // A reviewed literal replacement changes only the text it matched; one Undo restores the original cut.
  await click('.find-open');
  await wait('document.querySelector("dialog.find-dialog")?.open', 'find dialog open');
  await click('.find-dialog .find-fields label:first-child input');
  await page.type('coffee');
  await wait('document.querySelectorAll(".find-dialog .find-hit").length===1', 'one match');
  await click('.find-dialog .find-fields label:nth-child(2) input');
  await page.type('$& + tea');
  await click('.find-dialog .find-foot > button');
  await wait('document.querySelector(".find-dialog .find-foot .primary")?.textContent.startsWith("Replace 1 match")', 'review before replacing');
  await click('.find-dialog .find-foot .primary');
  await wait('document.querySelector(".find-dialog .find-foot [role=status]")?.textContent.includes("One Undo")', 'replacement applied');
  assert.deepEqual(await saved(), {...doc, texts: [{...doc.texts[0], text: '$& + tea first'}]});
  await click('.find-dialog [aria-label="Close find and replace"]');
  await wait('!document.querySelector("dialog.find-dialog[open]")', 'find closed');
  assert.deepEqual(await undo(), doc);
  report('Find and replace applies a reviewed literal replacement, one Undo restores the cut');

  await choose('Model', 'gpt-6-luna');
  await send('Preview the rain shot first');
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

  // A focused guides switch takes Enter and Space itself, and the editor's keys stay off it; ? opens the keyboard guide.
  await focus('caption');
  const cut = await saved();
  const pressed = () => evaluate('document.querySelector(".ws-guides-btn").getAttribute("aria-checked")');
  const press = (key, code, keyCode, text = '') => {
    const type = text ? 'keyDown' : 'rawKeyDown';
    return page.send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode: keyCode, text, ...(key === '?' ? {modifiers: 8} : {})})
      .then(() => page.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode}));
  };
  const untouched = async () => {
    assert.equal(await evaluate('__studio.typing'), null, 'typing opened');
    assert.equal(await evaluate('__studio.player.isPlaying()'), false, 'video played');
    assert.equal(await evaluate('__studio.selection?.id'), 'caption', 'selection changed');
    assert.deepEqual(await saved(), cut, 'the cut changed');
  };
  await click('.tb-frame');
  const before = await pressed();
  const flipped = before === 'true' ? 'false' : 'true';
  await evaluate('document.querySelector(".ws-guides-btn").focus();true');
  await press('Enter', 'Enter', 13, '\r');
  await wait('document.querySelector(".ws-guides-btn").getAttribute("aria-checked") === ' + json(flipped), 'Enter toggles the guides switch');
  assert.equal(await evaluate('!!document.querySelector("[data-safe-guides]")'), flipped === 'true', 'the guides over the video follow the switch');
  await untouched();
  await press(' ', 'Space', 32, ' ');
  await wait('document.querySelector(".ws-guides-btn").getAttribute("aria-checked") === ' + json(before), 'Space toggles the guides switch back');
  await untouched();
  await closeCard();
  await untouched();
  await press('?', 'Slash', 191, '?');
  await wait('!!document.querySelector("dialog.keys-guide[open]")', 'keyboard guide opened by ?');
  await press('Escape', 'Escape', 27);
  await wait('!document.querySelector("dialog[open]")', 'keyboard guide closed by Escape');
  await evaluate('document.activeElement?.blur();true');
  await click('.tb-frame');
  assert.equal(await pressed(), before, 'the guides switch changed after the guide closed');
  await closeCard();
  await untouched();
  report('A focused guides switch toggles on Enter and Space, ? opens the keyboard guide and Escape closes it, the cut stays');

  await chat();
  assert.equal(await evaluate('!!document.querySelector(".policy-picker")'), false);
  await focus('caption');
  await send('Preview a bigger caption');
  await finish();
  await seen('[data-proposal]');
  assert.deepEqual(read(), doc);
  await click('[aria-label="Dismiss suggestion"]');
  assert.equal(await evaluate('document.querySelectorAll("[data-proposal]").length'), 0);
  assert.deepEqual(read(), doc);
  await send('What would improve my opening?');
  await finish();
  assert.equal(await evaluate('document.querySelectorAll("[data-proposal]").length'), 0);
  await choose('Agent role', 'Team review');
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
  report('Previews and questions leave the timeline alone, two agent replies produce navigable, hideable pins');

  await choose('Agent role', 'Director');
  await send('Stop this request (slow)');
  await click('.chat-stop');
  await finish();
  assert.deepEqual(await saved(), doc);
  await send('Make this caption bigger');
  await click('[data-clip-id="rain"]');
  await finish();
  await chat();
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

  // Add multiple: pick coffee then rain, move rain earlier, insert after the selected coffee shot, undo once.
  await click('[data-clip-id="coffee"]');
  await click('.batch-open');
  await seen('dialog.batch');
  await click('.batch-grid [aria-label^="coffee,"]');
  await click('.batch-grid [aria-label^="rain,"]');
  await click('.batch-order [aria-label="Move rain earlier"]');
  await wait('Array.from(document.querySelectorAll(".batch-order li .name")).map(n => n.textContent).join()==="rain,coffee"', 'picked order rain, coffee');
  await click('dialog.batch button[type=submit]');
  await wait('__studio.edit.clips.length===4', 'batch inserted');
  const batched = await saved();
  assert.deepEqual(batched.clips.map(c => c.src), ['raw/coffee.mp4', 'raw/rain.mp4', 'raw/coffee.mp4', 'raw/rain.mp4']);
  assert.deepEqual(batched.clips.map(c => [c.in, c.out]), [[0.5, 2.5], [0, 2.5], [0, 2.5], [0, 2]]);
  assert.deepEqual(batched.clips[0], doc.clips[0]);
  assert.deepEqual(batched.clips[3], doc.clips[1]);
  assert.deepEqual(await undo(), doc);
  report('Add multiple inserts two picked recordings in play order after the selected shot, one undo');

  await click('[data-clip-id="coffee"]');
  fs.writeFileSync(path.join(dir,'raw','unreadable.mov'), 'invalid');
  await click('.bin-filter');
  await click('.bin-rescan');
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

  // Typed In/Out times are exact, each commit is one local undo step, Escape drops typing, and Reset range is undone
  // locally. None of it touches the project's undo history, and closing without Insert leaves the cut unchanged.
  const depthBefore = await evaluate('__studio.undoDepth');
  await click('[data-clip-id="coffee"]');
  await click('.source-tile .bin-item[title^="raw/rain.mp4"]');
  await wait('document.querySelector("dialog video")?.readyState>=2', 'source decoded');
  const timeIn = '.source-range > label:nth-child(1) input';
  const timeOut = '.source-range > label:nth-child(2) input';
  const fieldValue = selector => evaluate('document.querySelector(' + json(selector) + ').value');
  const rangeIs = (inValue, outValue, what) => wait('document.querySelector(' + json(timeIn) + ').value===' + json(inValue) +
    '&& document.querySelector(' + json(timeOut) + ').value===' + json(outValue), what);
  const typeTime = async (selector, text) => {
    await click(selector);
    await page.key('a', 4, ['selectAll']);
    await page.type(text);
    await page.key('Enter');
  };
  const fullOut = await fieldValue(timeOut);
  assert.equal(await fieldValue(timeIn), '0');
  await typeTime(timeIn, '0.875');
  await rangeIs('0.875', fullOut, 'typed In');
  await typeTime(timeOut, '1.3');
  await rangeIs('0.875', '1.3', 'typed Out');
  assert.equal(await evaluate('document.querySelector(".source-points button:nth-child(4)").textContent.includes("1.30 s")'), true);
  assert.equal(await evaluate('__studio.undoDepth'), depthBefore);
  await page.key('z', 4);
  await rangeIs('0.875', fullOut, 'local undo of typed Out');
  await page.key('z', 4);
  await rangeIs('0', fullOut, 'local undo of typed In');
  await page.key('z', 12);
  await rangeIs('0.875', fullOut, 'local redo');
  await click(timeIn);
  await page.key('a', 4, ['selectAll']);
  await page.type('2');
  await page.key('Escape');
  await rangeIs('0.875', fullOut, 'Escape drops typed In');
  assert.equal(await evaluate('document.querySelector("dialog.source-monitor").open'), true);
  await click('.source-range > button');
  await rangeIs('0', fullOut, 'Reset range');
  await page.key('z', 4);
  await rangeIs('0.875', fullOut, 'local undo of Reset range');
  assert.equal(await evaluate('__studio.undoDepth'), depthBefore);
  await click('[aria-label="Close source"]');
  await wait('!document.querySelector("dialog.source-monitor")', 'monitor closed');
  assert.equal(await evaluate('__studio.undoDepth'), depthBefore);
  assert.deepEqual(await saved(), doc);
  report('Typed In/Out values, Escape, Reset range and local undo leave the project untouched');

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

  // The bin's search and Used/Unused filter narrow the visible footage, and quick-add undoes in one step.
  const binNames = () => evaluate('Array.from(document.querySelectorAll(".bin-grid .name")).map(e => e.textContent)');
  const binCount = () => evaluate('document.querySelector(".bin-count").textContent');
  const searchBox = 'input[aria-label="Search footage by filename"]';
  // All, Used or Unused, in the menu beside the search.
  const filter = async index => {
    await click('.bin-filter');
    await click('.card .seg button:nth-child(' + index + ')');
    await closeCard();
  };
  await seen(searchBox);
  assert.equal(await binCount(), '3 clips');
  const noMatch = () => evaluate('document.querySelector(".bin-no-match p")?.textContent ?? null');
  const retype = async text => {
    await click(searchBox);
    await page.key('a', 4, ['selectAll']);
    await page.type(text);
  };
  await click(searchBox);
  await page.type('COFFEE');
  await wait('document.querySelector(".bin-count").textContent === "2 of 3 clips"', 'search narrows the bin');
  assert.deepEqual(await binNames(), ['coffee-2', 'coffee']);
  await retype('COFFEE zzz');
  await wait('document.querySelector(".bin-no-match p")?.textContent === "No clips match “COFFEE zzz”."', 'search empty state');
  await click('.bin-no-match button');
  assert.equal(await evaluate(`document.querySelector(${json(searchBox)}).value`), '');
  assert.equal(await noMatch(), null);
  assert.equal(await binCount(), '3 clips');
  await filter(3);
  assert.deepEqual(await binNames(), ['coffee-2']);
  assert.equal(await binCount(), '1 of 3 clips');
  await filter(2);
  assert.deepEqual(await binNames(), ['coffee', 'rain']);
  await retype('rain');
  assert.deepEqual(await binNames(), ['rain']);
  await filter(3);
  assert.equal(await noMatch(), 'No unused clips match “rain”.');
  await filter(1);
  await click(searchBox);
  await page.key('Escape');
  await wait(`document.querySelector(${json(searchBox)}).value === "" && document.querySelector(".bin-count").textContent === "3 clips"`, 'Escape clears the search');
  await filter(3);
  await click('button[aria-label="Quick add raw/coffee-2.MOV"]');
  await wait('__studio.edit.clips.length === 3', 'quick add');
  const added = await saved();
  assert.equal(added.clips.filter(clip => clip.src === 'raw/coffee-2.MOV').length, 1);
  assert.equal(await noMatch(), 'Every clip is already used in this cut.');
  await click('.bin-no-match button');
  assert.equal(await binCount(), '3 clips');
  assert.deepEqual(await undo(), doc);
  assert.equal(await noMatch(), null);
  report('Search, Used and Unused filters, quick-add with undo, and empty states');

  await chat();
  await click(input);
  await page.type('Remember this draft');
  const messages = await evaluate('document.querySelectorAll(".msg").length');
  await open();
  assert.equal(await evaluate('document.querySelector(".chat-input textarea").value'), 'Remember this draft');
  assert.equal(await evaluate('document.querySelectorAll(".msg").length'), messages);
  await click('.chat-model');
  assert.equal(await evaluate('document.querySelector("[aria-label=Model]").value'), 'gpt-6-luna');
  await closeCard();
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

  // With a caption selected, Tab reaches a shot: Enter and Space select it, and Shift+Arrow moves it as one undo step.
  const base = await evaluate('__studio.undoDepth');
  const playhead = await evaluate('__studio.frame');
  for (const k of ['Enter', ' ']) {
    await focus('caption');
    await evaluate('document.querySelector("[data-clip-id=coffee]").focus();true');
    await page.key('Tab');
    assert.equal(await evaluate('document.activeElement?.dataset.clipId'), 'rain');
    await page.key(k);
    await sleep(175);
    assert.deepEqual(await evaluate('({current: __studio.selection?.id, typing: !!__studio.holding || !!document.activeElement?.isContentEditable, playing: __studio.player.isPlaying(), depth: __studio.undoDepth})'),
      {current: 'rain', typing: false, playing: false, depth: base});
  }
  await evaluate('document.querySelector("[data-clip-id=rain]").focus();true');
  await page.key('ArrowDown', 8);
  await sleep(100);
  assert.equal(await evaluate('__studio.undoDepth'), base);
  await page.key('ArrowUp', 8);
  await wait('__studio.undoDepth===' + (base + 1) + ' && window.__studio.edit.clips[0].id==="rain"', 'shot moved earlier');
  await page.key('ArrowUp', 8);
  await sleep(100);
  assert.equal(await evaluate('__studio.undoDepth'), base + 1);
  assert.deepEqual((await saved()).clips.map(c => c.id), ['rain', 'coffee']);
  assert.deepEqual(await undo(), doc);
  await evaluate('__studio.player.seekTo(' + playhead + ');true');
  await focus('caption');
  await saved();
  report('Enter and Space select a Tab-reached shot, Shift+Arrow moves it as one undo step');

  // Blur timing at the playhead: Start here and End here blur frame 20 of coffee, an inverted start is refused.
  const blurDepth = await evaluate('__studio.undoDepth');
  await click('[data-clip-id="coffee"]');
  await seen('.inspector[data-panel="clip"]');
  await click(strip('Blur boxes'));
  await click('.add-chip.wide');
  await evaluate('__studio.player.seekTo(20);true');
  await wait('__studio.frame===20', 'playhead on frame 20');
  await evaluate('document.querySelector(".blur-time").scrollIntoView({block:"center"});true');
  await click('.blur-time .insp-btns button:first-child');
  await click('.blur-time .insp-btns button:nth-child(2)');
  const blurred = await saved();
  const box = blurred.clips[0].blur[0];
  // At 1.25x from 0.5 s, frames 19 to 21 fall at source frames 38.75, 40 and 41.25. All between them is hidden too, for
  // another trim or speed, and so are the frames next to 39 and 41.
  assert.deepEqual([box.from, box.to].map(seconds => Number((seconds * 30).toFixed(6))), [39, 42], 'Start and End must bracket frame 20');
  for (const [frame, state] of [[18, 'off'], [19, 'on'], [20, 'on'], [21, 'on'], [22, 'off']]) {
    await evaluate('__studio.player.seekTo(' + frame + ');true');
    await wait('__studio.frame===' + frame + ' && !!document.querySelector(".blur-time .blur-' + state + '")', 'blur ' + state + ' on frame ' + frame);
  }
  const refusedDepth = await evaluate('__studio.undoDepth');
  await click('.blur-time label:first-child input');
  await page.key('a', 4, ['selectAll']);
  await page.type('2.2');
  await page.key('Enter');
  await wait('document.querySelector(".blur-problem")?.textContent.includes("Start must be before the end")', 'inverted start refused');
  assert.equal(await evaluate('__studio.undoDepth'), refusedDepth);
  assert.deepEqual(await saved(), blurred);
  await page.key('Escape');
  await wait('!document.querySelector(".blur-problem")', 'refusal dismissed');
  while (await evaluate('__studio.undoDepth') > blurDepth) await undo();
  assert.deepEqual(await saved(), doc);
  await focus('caption');
  report('Blur Start here and End here cover one playhead frame, an inverted start is refused');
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
  await wait('document.querySelector(".track").classList.contains("off")', 'monitor muted');
  assert.deepEqual(read(), mixed);
  await click('.tp-mute');
  await shot('06-waveform');
  // The same controls by their button beside the video, showing the clip's level.
  await evaluate('localStorage.setItem("studio.section.clip.Audio", "1"); true');
  await click(strip('Video'));
  await wait('!document.querySelector("[data-field=volume]")', 'another part of the clip in view');
  await click(strip('Audio'));
  await audioVisible();
  assert.equal(await evaluate('document.querySelector("[data-field=volume]").value'), '150');
  await shot('07-audio');
  assert.deepEqual(await saved(), mixed);
  await undo();
  await undo();
  assert.deepEqual(await undo(), doc);
  report('Waveforms and the button beside the video open the audio controls, volume and fades undo');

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
    // Navigation can cancel the autosave and start a keepalive retry. Fail every pending PUT
    // before disabling interception, which would otherwise release the retry to the server.
    for (const requestId of quickPaused) {
      try {
        await page.send('Fetch.failRequest', {requestId, errorReason: 'Failed'});
      } catch (error) {
        if (!/^Fetch\.failRequest: Invalid InterceptionId\.?$/.test(error.message)) throw error;
      }
    }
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
    fs.rmSync(quickDir, {recursive: true, force: true, maxRetries: 3});
  }

  // Back shows a page as it was left, while a later page in the tab may have kept a cut of its own, or dealt with the
  // one the first page left unsaved. So the page loads again, on what the disk and this tab hold now.
  // The bundled headless shell disables the back/forward cache. Full Chrome must still exercise it.
  const uncached = process.argv.includes('--uncached-history');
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
    await evaluate('window.stale = true; sessionStorage.removeItem("cached"); addEventListener("pageshow", ev => { if (ev.persisted) sessionStorage.setItem("cached", "yes"); }); true');
  };
  const duplicate = async () => {
    const count = await evaluate('__studio.edit.clips.length');
    await click('[data-clip-id=coffee]');
    await page.key('d', 4);
    await wait('__studio.edit.clips.length===' + (count + 1) + ' && __studio.dirty', 'duplicated shot');
  };
  const loaded = 'location.search==="" && !window.stale && !!window.__studio?.edit';
  const back = async () => {
    await evaluate('history.back(); true').catch(() => {});
    await wait(loaded, 'first page loaded again');
    if (uncached) {
      assert.equal(await evaluate('performance.getEntriesByType("navigation")[0].type'), 'back_forward');
      assert.equal(await evaluate('sessionStorage.getItem("cached")'), null);
    } else {
      assert.equal(await evaluate('sessionStorage.getItem("cached")'), 'yes', 'Back did not return to the page as it was left');
    }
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
    // Something else may load the page again first, as Vite's client does once the server has restarted.
    for (const early of uncached ? [false] : [false, true]) {
      if (early) {
        await start();
        await saves(true);
        await evaluate('addEventListener("pageshow", ev => { if (ev.persisted) setTimeout(() => location.reload(), 10); }); true');
        await duplicate();
        await openAgain('?later');
        await saves(false);
        await wait('!!document.querySelector(".banner.recovered")', 'cut offered on the later page');
        await answer('Load disk version');
        await wait('!document.querySelector(".banner") && __studio.edit.clips.length===2', 'cut given up');
      }
      await back();
      await wait('__studio.edit.clips.length===2 && !__studio.dirty && !document.querySelector(".banner")', 'disk version, nothing to ask');
      await sleep(900); // past the autosave
      assert.deepEqual(read(twiceFile), first, 'a cut given up on a later page must not be saved');
    }

    // The undo history stays with the cut: on the later page, with what is added there, and back on the first.
    await start();
    const had = await evaluate('__studio.undoDepth'); // the page before showed the same cut
    await duplicate();
    await duplicate();
    await page.key('z', 4);
    await wait('__studio.edit.clips.length===3 && __studio.undoDepth===' + (had + 1) + ' && !__studio.dirty', 'one of two shots undone and saved');
    await openAgain('?later');
    assert.equal(await evaluate('__studio.undoDepth'), had + 1);
    await duplicate();
    await page.key('z', 4);
    await page.key('z', 4);
    await wait('__studio.edit.clips.length===2 && __studio.undoDepth===' + had + ' && !__studio.dirty', 'both undone on the later page');
    await back();
    await page.key('Z', 4 | 8);
    await page.key('Z', 4 | 8);
    await wait('__studio.edit.clips.length===4 && __studio.undoDepth===' + (had + 2) + ' && !__studio.dirty', 'both redone on the first page');
    await page.key('z', 4);
    await wait('__studio.edit.clips.length===3', 'undone again');
    // Not when the file changed meanwhile: an undo would write over that.
    await wait('!__studio.dirty', 'saved');
    await openAgain('?later');
    fs.writeFileSync(twiceFile, JSON.stringify(first, null, 2) + '\n');
    await wait('__studio.edit.clips.length===2 && __studio.undoDepth===' + (had + 2), 'the change on disk, itself a step');
    await page.goto('about:blank');
    fs.writeFileSync(twiceFile, JSON.stringify({...first, notes: twice}, null, 2) + '\n');
    await openAgain();
    assert.deepEqual(await evaluate('[__studio.undoDepth, __studio.edit.notes]'), [0, twice]);

    if (!uncached) {
      // Studio stopped meanwhile: the page waits for it, and what the later page kept is offered then.
      await start();
      await click('[data-clip-id=coffee]'); // so that ⌘D below would add a shot
      await openAgain('?later');
      await saves(true);
      await duplicate();
      await page.send('Network.setBlockedURLs', {urls: [url + '/api/*']});
      await evaluate('history.back(); true').catch(() => {});
      await wait('/answering/.test(document.querySelector(".starting-over")?.textContent)', 'note that Studio is not answering');
      await page.key('d', 4); // reaches nothing
      assert.equal(await evaluate('__studio.edit.clips.length'), 2);
      await saves(false);
      await wait(loaded + ' && !!document.querySelector(".banner.recovered") && __studio.edit.clips.length===3', 'cut the later page kept');
      await answer('Load disk version');
      await wait('!document.querySelector(".banner") && __studio.edit.clips.length===2 && !__studio.dirty', 'disk version loaded');
      assert.deepEqual(read(twiceFile), first);
    }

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
    report('Back to an earlier page loads it again: a cut the later page kept is offered, one it gave up is never saved');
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
    await wait('document.querySelector(".versions button.primary")?.disabled === false', 'earlier version available');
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
  await wait('!document.querySelector(".versions") && __studio.undoDepth===1', 'restored as one edit');
  const restored = await saved();
  assert.equal(restored.clips[1].volume, 1.5);
  assert.deepEqual(await undo(), doc);
  await versions();
  await click('.keep-cut > button');
  await evaluate('document.querySelector(".keep-cut input").focus();true');
  await page.type('Kept review');
  await click('.keep-cut form button[type=submit]');
  await wait('[...document.querySelectorAll(".version-list b")].some(b => b.textContent === "Kept review")', 'named cut listed');
  await click('.version-list button');
  await wait('document.querySelector(".versions button.primary")?.textContent === "Same as current cut"', 'named cut is the current cut');
  await click('[aria-label="Close versions"]');
  await wait('!document.querySelector(".versions")', 'versions closed');
  await versions();
  await click('.version-list button');
  const depth = await evaluate('__studio.undoDepth');
  await seen('.remove-cut:enabled');
  await evaluate('document.querySelector(".remove-cut").focus();true');
  await page.key('Enter');
  await wait('![...document.querySelectorAll(".version-list b")].some(b => b.textContent === "Kept review")', 'named cut removed');
  assert.match(page.dialogs.at(-1)?.message ?? '', /Kept review/);
  await wait('document.querySelector(".version-list [aria-pressed=true]") && !document.querySelector(".version-list [aria-pressed=true] b")', 'automatic entry selected');
  assert.deepEqual(await saved(), doc);
  assert.equal(await evaluate('__studio.undoDepth'), depth);
  await click('[aria-label="Close versions"]');
  await wait('!document.querySelector(".versions")', 'versions closed');
  await versions();
  const external = {...doc, notes: 'New note from another window'};
  fs.writeFileSync(file, JSON.stringify(external, null, 2) + '\n');
  await wait('document.querySelector(".versions [role=alert]")?.textContent.includes("changed")', 'guard against stale restore');
  assert.equal(await evaluate('document.querySelector(".versions button.primary").disabled'), true);
  await click('[aria-label="Close versions"]');
  assert.deepEqual(await saved(), external);
  assert.deepEqual(await undo(), doc);
  report('Compare and restore after a reload, undo in one step, preserve an edit from another window');
  // Last, so the panel state left by earlier checks does not matter: at 390 px the bin's controls must fit.
  await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: false});
  await sleep(300);
  const mediaTab = '[...document.querySelectorAll("button.ws-tab")].find(el => el.textContent.trim() === "Media" && el.getBoundingClientRect().width > 0)';
  await wait(`(() => {const b=${mediaTab}; if (!b) return false; if (b.getAttribute("aria-pressed") !== "true") b.click(); return true;})()`, 'narrow Media tab');
  await seen('.bin-tools');
  assert.ok(await evaluate('(() => {const el=document.querySelector(".bin-tools"); return el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth;})()'), 'bin controls fit at 390 px');
  await shot('bin-narrow-390');
  await page.send('Emulation.clearDeviceMetricsOverride');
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
