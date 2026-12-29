// node scripts/check-desktop-agent.mjs [--packaged] [--screenshots] [--export-cuts] [--diml-only]
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {exportDesktopCut} from './desktop-motion.mjs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sleep} from './cdp.mjs';
import {desktopSample, inspectRequestImages, makeCueRoot, startCue} from './desktop-test.mjs';

const root = await makeCueRoot();
const staged = !process.argv.includes('--packaged');
const bin = path.join(root, '.local/bin');
const message = '[aria-label="Message Cue"]';
const model = '.cue-composer button[aria-label="Model"]';
const policy = '.cue-composer select[aria-label="Edit approval"]';
const draft = 'What would make a strong opening?';
const title = 'Private interview';
const clean = '!__studio.dirty && !__studio.saving';
const ready = '!!window.__studio?.edit && !!document.querySelector(".cue-workspace .edit:not(.edit-loading)") && ' + clean;
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const has = (selector, text) => q(selector) + '?.innerText.includes(' + JSON.stringify(text) + ')';
let page;

async function launch() {
  page = await startCue({root, staged});
  await page.viewport(1440, 855);
}

async function button(scope, name) {
  const {x, y} = await page.waitFor(`(() => {
    const item = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})]
      .find(b => b.offsetWidth && !b.disabled && b.innerText.trim() === ${JSON.stringify(name)});
    if (!item) return;
    item.scrollIntoView({block:'nearest'});
    const r = item.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
    if (item.contains(document.elementFromPoint(x,y))) return {x, y};
  })()`, {what:scope + ' · ' + name});
  await page.click(x, y);
}

async function fill(selector, text) {
  await page.press(selector);
  await page.key('a', 4, ['selectAll']);
  await page.type(text);
  await page.waitFor(q(selector) + '.value === ' + JSON.stringify(text));
}

async function select(selector, value) {
  if (selector === model) {
    await page.press(model);
    await page.press('.cue-model-menu:popover-open button[value="' + value + '"]');
    return;
  }
  await page.evaluate(`{
    const field = ${q(selector)};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('change', {bubbles:true}));
  }`);
  await page.waitFor(q(selector) + '.value === ' + JSON.stringify(value));
}

const library = () => page.evaluate('fetch("/api/desktop/library").then(r => r.json())');
const saved = async video => JSON.parse(await readFile(path.join(root, 'videos', video.id, 'edit.json'), 'utf8'));

const log = path.join(root, 'calls.jsonl');
const sendButton = 'button[aria-label="Send message"]';
const answer = '.cue-chat-answer:last-of-type';
const prompt = '.cue-message-context .cue-outgoing pre';
const option = id => '.cue-composer [role="group"][aria-label="' + (id.startsWith('claude') ? 'Claude Code' : 'Codex') + '"] [role="status"]';
const codex = 'gpt-6-luna';
const claude = 'claude-opus-5-5';
const expired = provider => path.join(root, provider + '.expired');
let sent = 0;

async function install(provider) {
  const cli = await readFile(new URL('./desktop-agent-cli.mjs', import.meta.url), 'utf8');
  await writeFile(path.join(bin, provider), '#!' + process.execPath + '\n' + cli, {mode:0o700, flag:'wx'});
}

async function requests() {
  const calls = (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  for (const call of calls.filter(call => call.status)) {
    assert.deepEqual(call.args, [call.provider === 'claude' ? 'auth' : 'login', 'status']);
    assert.equal(call.input, '');
    assert.deepEqual(call.files, []);
  }
  return calls.filter(call => !call.status);
}

async function setup() {
  await mkdir(bin, {recursive:true});
  await writeFile(log, '');
  const source = desktopSample(root);
  await launch();
  await page.choose('.nv-add', source);
  await page.waitFor(has('.nv-page', path.basename(source)));
  await fill('[aria-label="Video title"]', title);
  await fill('[aria-label="Describe your video"]', draft);
  await page.press('.nv-create');
  await page.waitFor(ready);
  const {videos:[origin]} = await library();
  assert.equal(origin.mediaIds.length, 1);
  await page.waitFor(has('.cue-agent-setup', 'brew install --cask claude-code'));
  assert.equal(await page.evaluate('!!' + q(policy)), false);
  assert.equal(await page.evaluate(q(message) + '.value'), draft);
  assert.ok(await page.evaluate(q(sendButton) + '.disabled'));
  await writeFile(expired('claude'), '');
  await install('claude');
  await button('.cue-agent-setup', 'Check again');
  await page.waitFor(has('.cue-agent-setup', 'Sign in to Claude Code'));
  await rm(expired('claude'));
  await button('.cue-agent-setup', 'Check again');
  await page.waitFor(has(option(claude), 'Signed in'));
  assert.ok(await page.evaluate(has(option(codex), 'Not installed')));
  assert.equal(await page.evaluate(q(message) + '.value'), draft);
  await rm(path.join(bin, 'claude'));
  await install('codex');
  await page.press('.cue-nav-footer .cue-nav-link');
  await button('.cue-settings-nav', 'Agent');
  await page.waitFor(has('.pref-providers [aria-label="Claude Code"]', 'brew install'));
  assert.ok(await page.evaluate(has('.pref-providers [aria-label="Codex"]', 'Signed in')));
  await install('claude');
  await button('.cue-settings-scroll', 'Check again');
  for (const provider of ['Claude Code', 'Codex']) {
    await page.waitFor(has('.pref-providers [aria-label="' + provider + '"]', 'Signed in'));
  }
  await page.press('.pref-providers [aria-label="Codex"]');
  await page.waitFor(q('.pref-providers [aria-label="Codex"]') + '.ariaPressed === "true"');
  await button('.cue-bar', 'Done');
  await page.waitFor(q(model) + '.value === ' + JSON.stringify(codex));
  await page.waitFor(q(message) + '?.offsetWidth > 0');
  assert.deepEqual(page.errors, []);
  await page.close();
  await launch();
  await page.waitFor(ready);
  await page.waitFor(has(option(codex), 'Signed in'));
  assert.ok(await page.evaluate(has(option(claude), 'Signed in')));
  assert.equal(await page.evaluate(q(model) + '.value'), codex);
  assert.equal(await page.evaluate(q(message) + '.value'), draft);
  assert.deepEqual(await requests(), []);
  console.log('ok    Check again detects local sign-in and the chosen default and draft survive relaunch');
  return origin;
}

const first = {
  text:'Try this eight-second opening.', title:'Start with the middle take',
  operations:[
    {op:'addClip', id:'opening', src:'source1', in:5, out:13},
    {op:'addText', id:'line', set:{kind:'caption', text:'Hold the spark', clip:'opening'}},
  ],
};

async function preview({text, provider = 'Codex', details, frames = false}) {
  if (await page.evaluate(q(message) + '.value') !== text) await fill(message, text);
  await page.press('[aria-label="Message context"]');
  await page.waitFor('!!' + q(prompt));
  assert.equal(await page.evaluate('!!' + q('dialog[open]')),false);
  assert.equal(await page.evaluate(q(message) + '.value'),text);
  const firstCut = await page.evaluate('__studio.edit.clips.length === 0');
  const recent = await page.evaluate('!!' + q('.cue-choices [aria-label="Recent chat"]'));
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".cue-choices input:checked")].map(el => el.ariaLabel)'),
    [firstCut ? 'Clip list' : 'Timeline', ...(recent ? ['Recent chat'] : [])]);
  const outgoing = () => page.evaluate(q(prompt) + '.textContent');
  const context = content => JSON.parse(content.trimEnd().split('\n').at(-1));
  if (firstCut) {
    assert.equal(context(await outgoing()).edit.sources.length, 1);
    assert.ok(await page.evaluate(has('.cue-request-content', '1 clip included')));
  } else assert.ok(context(await outgoing()).edit.clips.length);
  const toggleDetails = !details && (firstCut ? 'Clip list' : 'Timeline');
  for (const choice of [toggleDetails, frames && 'Still frames'].filter(Boolean)) {
    const previous = await outgoing();
    await page.press('.cue-choices [aria-label="' + choice + '"]');
    await page.waitFor('!!' + q(prompt) + ' && ' + q(prompt) + '.textContent !== ' + JSON.stringify(previous),
      {what:'updated consent preview for ' + choice});
  }
  const input = await outgoing();
  const data = context(input);
  if (firstCut && !details) {
    assert.match(input, /do not assume.*import/i);
    assert.ok(await page.evaluate(has('.cue-request-content', 'Clip list off')));
  }
  assert.ok(!input.includes(root));
  const images = await page.evaluate('[...document.querySelectorAll(".cue-request-frames img")].map(i => i.src)');
  assert.equal(images.length, frames ? 1 : 0);
  assert.equal(data.request, text);
  assert.deepEqual(Object.keys(data).sort(), [
    'request', ...(details ? ['edit'] : []), ...(details === 'Timeline' && await page.evaluate('!!__studio.selection') ? ['selection'] : []),
    ...(frames ? ['attachedFrames'] : []), ...(details && !frames && recent ? ['history'] : []),
  ].sort());
  if (details) {
    const [{suggestedAt, ...source}] = data.edit.sources;
    assert.deepEqual(source, {src:'source1',duration:17});
    if (suggestedAt !== undefined) assert.ok(firstCut && !frames && suggestedAt > 0 && suggestedAt < 17);
    assert.deepEqual(data.edit.sounds, []);
    assert.doesNotMatch(input, /Hold the spark|Numbered source|Private interview|fingerprint/);
    if (details === 'Clip list') {
      assert.deepEqual(data.edit.clips, []);
      assert.deepEqual(data.edit.texts, []);
    }
  }
  assert.equal((await requests()).length, sent, 'Preview dispatched without confirmation');
  return {provider, input, data, images, modelId:await page.evaluate(q(model) + '.value')};
}

async function send(plan, reply, gate) {
  if (gate) await writeFile(path.join(root, gate), '');
  await writeFile(path.join(root, 'reply.json'), JSON.stringify({reply, gate}));
  if (plan.create) await page.press('.nv-create');
  else if (plan.enter) await page.key('Enter');
  else await page.press(sendButton);
  sent++;
  const deadline = Date.now() + (plan.create ? 60000 : 10000);
  while ((await requests()).length < sent && Date.now() < deadline) await sleep(40);
  const calls = await requests();
  assert.equal(calls.length, sent, 'Expected exactly one dispatch');
  const call = calls.at(-1);
  assert.ok(call.args.includes('--model'));
  assert.equal(call.provider, plan.provider === 'Codex' ? 'codex' : 'claude');
  assert.equal(call.args[call.args.indexOf('--model') + 1], plan.modelId);
  assert.equal(await page.evaluate('!!' + q('dialog[open], .cue-message-context')), false);
  if (plan.input) assert.equal(call.input, plan.input, 'CLI stdin differs from the inspected message');
  else assert.equal(JSON.parse(call.input.trim().split('\n').at(-1)).request, plan.text);
  // Directory listings sort 10.jpg before 2.jpg. Check dispatch order using
  // the actual --image arguments and bytes below.
  assert.deepEqual(call.files, plan.images.map((_, index) => index + '.jpg').sort());
  assert.deepEqual(call.images.map(data => 'data:image/jpeg;base64,' + data), plan.images);
  if (!gate) await page.waitFor(has(answer, reply.text));
  return call.input;
}

async function snapshot(video) {
  await page.waitFor(ready);
  const state = await page.evaluate('({edit:__studio.edit, selection:__studio.selection, depth:__studio.undoDepth, hash:__studio.savedHash})');
  assert.deepEqual(state.edit, await saved(video));
  return state;
}

async function advice(origin) {
  const before = await snapshot(origin);
  const options = {text:draft};
  await preview(options);
  await writeFile(expired('codex'), '');
  await page.press(sendButton);
  await page.waitFor(has('.cue-agent-setup', 'Sign in to Codex'));
  assert.equal(await page.evaluate(q(message) + '.value'), draft);
  await rm(expired('codex'));
  await button('.cue-agent-setup', 'Check again');
  await page.waitFor(has(option(codex), 'Signed in'));
  assert.deepEqual(await requests(), []);
  assert.equal(await page.evaluate(q(message) + '.value'), draft);
  // Even a provider ignoring the advice-only instruction cannot change the edit.
  await send(await preview({...options, details:'Clip list'}), {...first, text:'Open with the reaction.'});
  assert.equal(await page.evaluate('!!' + q(answer + ' button')), false);
  assert.deepEqual(await snapshot(origin), before);
  console.log('ok    Expired sign-in preserves the draft, explicit retry sends only to Codex and advice ignores edits');
}

async function compare({reply, current, proposed}) {
  await button(answer, 'Watch change');
  await page.waitFor(has('.cut-review .cue-dialog-title', reply.title));
  await page.waitFor(has('.review-meta', proposed));
  await page.waitFor(q('.review-player video') + '?.readyState >= 2');
  await button('.review-tabs', 'Current');
  await page.waitFor(has('.review-meta', current));
  if (current.startsWith('0 ')) assert.ok(await page.evaluate(has('.review-player', 'Empty cut')));
  await button('.review-tabs', 'Proposed');
  await page.waitFor(has('.review-meta', proposed));
}

async function apply(video, before) {
  assert.deepEqual(await snapshot(video), before);
  await button('.review-meta', 'Apply');
  await page.waitFor(has(answer, 'Applied'));
  const after = await snapshot(video);
  assert.equal(after.depth, before.depth + 1);
  assert.notEqual(after.hash, before.hash);
  return after;
}

async function firstCut(origin) {
  const before = await snapshot(origin);
  await select(model, claude);
  const options = {text:'Can u make me a diml video', provider:'Claude Code', details:'Clip list'};
  await fill(message, options.text);
  await send({...options, enter:true, images:[], modelId:claude}, first);
  await page.waitFor(has(answer, 'Applied'));
  const applied = await snapshot(origin);
  assert.equal(applied.depth, before.depth + 1);
  assert.equal(await page.evaluate('!!' + q('dialog[open]')), false);
  await button(answer, 'Undo');
  await page.waitFor(has(answer, 'Undone'));
  assert.deepEqual((await snapshot(origin)).edit, before.edit);
  await send(await preview(options), first);
  await page.waitFor(has(answer, 'Applied'));
  const {edit} = await snapshot(origin);
  assert.equal(edit.clips.length, 1);
  const [clip] = edit.clips;
  assert.deepEqual([clip.in, clip.out], [5, 13]);
  assert.equal(edit.texts.length, 1);
  const [caption] = edit.texts;
  assert.deepEqual([caption.kind, caption.clip, caption.text], ['caption', clip.id, 'Hold the spark']);
  await button(answer, 'Watch change');
  await page.waitFor(has('.cue-chat-target', 'Selected text'));
  assert.deepEqual(await page.evaluate('__studio.selection'), {kind:'text', id:caption.id});
  console.log('ok    A DIML request creates a playable cut, Undo returns to an empty timeline and Watch finds the linked caption');
  if (process.argv.includes('--screenshots')) {
    const folder = await mkdtemp(path.join(tmpdir(), 'cue-conversation-'));
    await writeFile(path.join(folder, 'conversation.png'), await page.screenshot());
    console.log(folder);
  }
}

const design = {
  version:1, timing:{relativeTo:'caption', offset:0, duration:1.5},
  layers:[{
    color:'#28F9D8', width:8,
    path:[['M', -0.04, 0.9], ['Q', 0.3, 1.35, 1.02, 1.05], ['L', 0.92, 0.87]],
    keys:[{at:0, draw:0}, {at:0.65, draw:1}, {at:1, draw:1}],
  }],
};
const refinement = {...design, timing:{...design.timing, duration:1}, layers:[{...design.layers[0], color:'#FF854B'}]};
const words = {first:2, count:1};
const stroke = color => '[data-caption-motion] path[stroke="' + color + '"]';

async function motion(origin) {
  await select(model, codex);
  const base = await snapshot(origin);
  let original;
  for (const [index, drawing] of [design, refinement].entries()) {
    const adjusting = index === 1;
    const before = await snapshot(origin);
    const plan = await preview({
      text:adjusting ? 'Make the stroke orange and finish in one second.' : 'Draw a sweeping underline with a hook under the third word.',
      details:'Timeline', frames:!adjusting,
    });
    assert.deepEqual(plan.data.selection, {kind:'text', id:'text1'});
    assert.deepEqual(plan.data.edit.clips, [{id:'clip1', src:'source1', in:5, out:13, frames:240, fromFrame:0, muted:false}]);
    const [caption] = plan.data.edit.texts;
    assert.deepEqual([caption.id, caption.clip, caption.kind, caption.wordCount], ['text1', 'clip1', 'caption', 3]);
    assert.equal(caption.text, undefined);
    assert.deepEqual(caption.originalMotion, adjusting ? {design, anchor:words} : undefined);
    if (!adjusting) assert.deepEqual(plan.data.attachedFrames, ['source1 at 9.00s in source']);
    const reply = {
      text:adjusting ? 'The hook now finishes sooner in orange.' : 'The line curls back up at the end.',
      title:adjusting ? 'Shorter orange hook' : 'Sweeping underline',
      operations:[{op:'draw', id:'text1', ...words, design:drawing}],
    };
    await send(plan, reply);
    assert.deepEqual(await snapshot(origin), before);
    const color = drawing.layers[0].color;
    await button(answer, 'Watch change');
    await page.waitFor(has('.cut-review .cue-dialog-title', reply.title));
    await page.waitFor('!!' + q('.review-player ' + stroke(color)));
    assert.ok(await page.evaluate(q('.review-meta input[type="checkbox"]') + '.checked'));
    assert.ok(await page.evaluate(has('.review-meta', 'spark')));
    await button('.review-tabs', 'Current');
    await page.waitFor(q('.review-tabs button') + '.ariaPressed === "true"');
    await page.waitFor(q('.review-player video') + '?.readyState >= 2');
    assert.equal(await page.evaluate('!!' + q('.review-player ' + stroke(color))), false);
    if (adjusting) await page.waitFor('!!' + q('.review-player ' + stroke(design.layers[0].color)));
    await button('.review-tabs', 'Proposed');
    await page.waitFor('!!' + q('.review-player ' + stroke(color)));
    const after = await apply(origin, before);
    const {originalMotion, ...rest} = after.edit.texts[0];
    assert.deepEqual({...after.edit, texts:[rest]}, base.edit);
    assert.deepEqual(originalMotion.design, drawing);
    assert.deepEqual([originalMotion.anchor.first, originalMotion.anchor.count], [2, 1]);
    assert.deepEqual(after.selection, base.selection);
    await button(answer, 'Watch change');
    await page.waitFor('!!' + q('.player-wrap ' + stroke(color)));
    if (!adjusting) original = after.edit;
  }
  await button(answer, 'Undo');
  await page.waitFor(has(answer, 'Undone'));
  const restored = await snapshot(origin);
  assert.deepEqual(restored.edit, original);
  assert.deepEqual(restored.selection, base.selection);
  console.log('ok    Exact consented JPEG and prompt, caption drawing, loop review, refinement and Undo');
}

const mute = {text:'I muted the selected shot.', title:'Mute the shot', operations:[{op:'clip', id:'clip1', set:{muted:true}}]};
const timeline = '.cue-video-bar [aria-label="Show tracks"]';
const agent = '[aria-label="Back to Agent"]';

async function smallEdits(origin) {
  await page.press(timeline);
  await page.press('.timeline [data-clip-id]');
  await page.press(agent);
  await page.waitFor(has('.cue-chat-target', 'Selected clip'));
  const before = await snapshot(origin);
  assert.deepEqual(before.selection, {kind:'clip', id:before.edit.clips[0].id});
  const options = {text:'Mute this shot.', details:'Timeline'};
  const plan = await preview(options);
  assert.deepEqual(plan.data.selection, {kind:'clip', id:'clip1'});
  await send(plan, mute);
  await page.waitFor(has(answer, 'Applied'));
  const muted = await snapshot(origin);
  assert.deepEqual(muted.edit, {...before.edit, clips:[{...before.edit.clips[0], muted:true}]});
  assert.deepEqual(muted.selection, before.selection);
  assert.equal(muted.depth, before.depth + 1);
  await button(answer, 'Undo');
  await page.waitFor(has(answer, 'Undone'));
  assert.deepEqual((await snapshot(origin)).edit, before.edit);
  console.log('ok    A follow-up mutes only the selected clip and Undo restores its source audio');

  const text = 'Mute this clip for the ending.';
  const waiting = await preview({...options, text});
  assert.equal(waiting.data.edit.clips[0].out, 13);
  await send(waiting, {...mute, text:'Here is the old mute.'}, 'trim');
  await page.press(timeline);
  await fill('.inspector input[data-field="out"]', '12');
  await page.key('Tab');
  await page.waitFor('__studio.edit.clips[0].out === 12 && ' + clean);
  await page.press(agent);
  const trimmed = await snapshot(origin);
  assert.deepEqual(trimmed.edit, {...before.edit, clips:[{...before.edit.clips[0], out:12}]});
  assert.deepEqual(trimmed.selection, before.selection);
  await rm(path.join(root, 'trim'));
  await page.waitFor(has(answer, 'Regenerate'));
  assert.ok(await page.evaluate(has(answer, 'Here is the old mute.')));
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll("' + answer + ' button")].map(b => b.innerText)'), ['Ask again']);
  await button(answer, 'Ask again');
  await page.waitFor(q(message) + '.value === ' + JSON.stringify(text));
  assert.deepEqual(await snapshot(origin), trimmed);
  assert.equal((await requests()).length, sent);
  const fresh = await preview({...options, text});
  assert.equal(fresh.data.edit.clips[0].out, 12);
  await button('.cue-message-context', 'Reset');
  assert.equal((await requests()).length, sent);
  assert.equal(await page.evaluate(q(message) + '.value'), text);
  console.log('ok    A manual trim invalidates a pending edit and Ask again previews the new cut without resending');
}

async function stopRequest(origin) {
  const before = await snapshot(origin);
  const text = 'Which part would you trim next?';
  const plan = await preview({text});
  await send(plan, {text:'This cancelled reply should never appear.'}, 'cancel');
  await page.press('button[aria-label="Stop request"]');
  // A Stop click must not also submit the restored draft for another review.
  await page.waitFor('!!' + q('dialog[open]') + ' || (' + has('.cue-chat-error', 'Request stopped') +
    ' && ' + q(sendButton) + '?.disabled === false)', {what:'cancellation to settle'});
  await rm(path.join(root, 'cancel'));
  assert.equal(await page.evaluate(q(message) + '.value'), text);
  assert.deepEqual(await snapshot(origin), before);
  assert.equal((await requests()).length, sent);
  assert.equal(await page.evaluate('!!' + q('dialog[open]')), false, 'Stop request reopened the consent dialog');
  assert.ok(await page.evaluate(has('.cue-chat-error', 'Request stopped')));
  console.log('ok    Stop request restores the draft without reopening consent');
}

const chat = video => 'JSON.parse(localStorage.getItem(' + JSON.stringify('cue.chats.' + encodeURIComponent(video.id)) + '))?.[0]';
const otherDraft = 'Save the other take for later.';
const recent = suffix => '.cue-recent button[aria-label$="' + suffix + '"]';

async function lateReply(origin) {
  await button('.cue-nav-list', 'Library');
  await page.press('.cl-still');
  await button('.cue-page', 'New video');
  await fill('[aria-label="Video title"]', title);
  await fill('[aria-label="Describe your video"]', otherDraft);
  await send({provider:'Codex', modelId:codex, text:otherDraft, create:true, images:[]}, {text:'Do not show this reply.'}, 'brief');
  await page.press('[aria-label="Stop request"]');
  await page.waitFor(q(message) + '.value === ' + JSON.stringify(otherDraft));
  await rm(path.join(root,'brief'));
  await page.waitFor(ready + ' && __studio.edit.clips.length === 0');
  const {videos} = await library();
  assert.equal(videos.length, 2);
  const sibling = videos.find(video => video.id !== origin.id);
  assert.equal(sibling.title, origin.title);
  assert.equal(sibling.projectId, origin.projectId);
  assert.deepEqual(sibling.mediaIds, origin.mediaIds);
  const empty = await saved(sibling);
  const otherChat = await page.evaluate(chat(sibling));
  await page.press(recent('00:07'));
  await page.waitFor(ready + ' && __studio.edit.clips[0]?.out === 12');
  const before = await snapshot(origin);
  assert.equal(before.selection, null);
  const late = {text:'Leave a beat off the end.', title:'Shorten the last shot', operations:[{op:'clip', id:'clip1', set:{out:11}}]};
  const plan = await preview({text:'Trim the ending by one second.', details:'Timeline'});
  await send(plan, late, 'sibling');
  await page.press(recent('Draft'));
  await page.waitFor(ready + ' && __studio.edit.clips.length === 0');
  const active = await snapshot(sibling);
  assert.equal(await page.evaluate(q(message) + '.value'), otherDraft);
  await rm(path.join(root, 'sibling'));
  // Wait for the originating chat to persist before checking the untouched, still-open sibling.
  await page.waitFor(chat(origin) + '?.turns.at(-1)?.answer === ' + JSON.stringify(late.text));
  assert.deepEqual(await page.evaluate(chat(sibling)), otherChat);
  assert.deepEqual(await snapshot(sibling), active);
  assert.deepEqual(active.edit, empty);
  assert.equal(await page.evaluate(q(message) + '.value'), otherDraft);
  assert.equal(await page.evaluate('!!' + q('.cue-chat-answer')), false);
  assert.deepEqual(await saved(origin), before.edit);
  await page.press(recent('00:07'));
  await page.waitFor(ready + ' && __studio.edit.clips[0]?.out === 12');
  await page.waitFor(has(answer, late.text));
  const current = await snapshot(origin);
  assert.deepEqual(current.edit, before.edit);
  await compare({reply:late, current:'1 clip · 7.00 s', proposed:'1 clip · 6.00 s'});
  const applied = await apply(origin, current);
  assert.deepEqual(applied.edit, {...before.edit, clips:[{...before.edit.clips[0], out:11}]});
  assert.deepEqual(await saved(sibling), empty);
  assert.deepEqual(await page.evaluate(chat(sibling)), otherChat);
  console.log('ok    Late reply stays reviewable only on the originating video and leaves its same-title sibling untouched');
}

// Save only the drawing, leave its original words and edit behind, and use it
// on a different phrase after relaunch. Both videos have the same display name.
async function reuseDrawing(origin, {exportCuts}) {
  const {videos} = await library();
  const sibling = videos.find(video => video.id !== origin.id);
  const original = await saved(origin);
  const source = original.texts[0];
  assert.deepEqual(source.originalMotion.design, design);
  const firstChat = await page.evaluate(chat(origin));
  const styleName = 'Hook on a phrase';
  const stored = 'localStorage.getItem("cue.desktop.styles.v1")';
  const render = async video => {
    const file = await exportDesktopCut(page, '/api/project/' + video.id, path.join(root, 'videos', video.id));
    // The bar under the words is turquoise. Neither the red nor green
    // recording, its counter, nor the caption has that color.
    const pixels = execFileSync('node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg',
      ['-nostdin', '-v', 'error', '-ss', '0.9', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
      {maxBuffer:8 * 1024 ** 2});
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 3) {
      if (pixels[i] < 120 && pixels[i+1] > 185 && pixels[i+2] > 155) ink++;
    }
    assert.ok(ink > 100, 'Exported drawing was missing from ' + video.id + ' (' + ink + ' pixels)');
    return file;
  };
  const firstFile = exportCuts && await render(origin);
  await button('.cue-nav-list', 'Saved looks');
  await page.press('[aria-label="Customize Bold"]');
  const drawing = '[aria-label="Drawing from caption"]';
  await page.waitFor('!!' + q(drawing));
  await page.evaluate(`(() => {
    const input=${q(drawing)};
    input.value=${JSON.stringify(source.id)};
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await page.waitFor('!!' + q('[aria-label="Saved timing"]'));
  await fill('[aria-label="Look name"]', styleName);
  await button('.style-bar', 'Save look');
  await page.waitFor('!!' + stored);
  const raw = await page.evaluate(stored);
  const [style] = JSON.parse(raw);
  assert.equal(style.title, styleName);
  assert.deepEqual(style.design, design);
  assert.doesNotMatch(raw, /Hold the spark|Private interview|Numbered source|fingerprint|anchor/);
  await page.close();
  await launch();
  await page.press(recent('Draft'));
  await page.waitFor(ready + ' && __studio.edit.clips.length === 0');
  assert.equal(await page.evaluate(stored), raw);
  assert.equal(await page.evaluate(q(message) + '.value'), otherDraft);
  const before = await snapshot(sibling);
  const reply = {
    text:'Try this four-second opening.', title:'Start a different story',
    operations:[
      {op:'addClip',id:'opening',src:'source1',in:0,out:4},
      {op:'addText',id:'line',set:{kind:'caption',text:'New words here',clip:'opening'}},
    ],
  };
  const plan = await preview({text:'Preview the first four seconds.', details:'Clip list'});
  await send(plan,reply);
  await compare({reply,current:'0 clips',proposed:'1 clip · 4.00 s'});
  const plain = await apply(sibling,before);
  await button('.cue-nav-list', 'Saved looks');
  await page.press('[aria-label="Customize ' + styleName + '"]');
  await page.waitFor('!!' + q('[aria-label="Target caption"]'));
  await select('[aria-label="Target caption"]',plain.edit.texts[0].id);
  await button('.style-words','New');
  await button('.style-words','words');
  await button('.style-bar','Apply look');
  await page.waitFor(ready + ' && __studio.edit.preset?.title === ' + JSON.stringify(styleName));
  const changed = await snapshot(sibling);
  const [caption] = changed.edit.texts;
  assert.equal(changed.depth,plain.depth + 1);
  assert.equal(caption.text,'New words here');
  assert.deepEqual(caption.originalMotion.design, design);
  assert.deepEqual([caption.originalMotion.anchor.first,caption.originalMotion.anchor.count],[0,2]);
  await page.key('z',4);
  await page.waitFor(ready + ' && !__studio.edit.preset');
  assert.deepEqual((await snapshot(sibling)).edit, plain.edit);
  await page.key('z',12);
  await page.waitFor(ready + ' && !!__studio.edit.preset');
  assert.deepEqual((await snapshot(sibling)).edit, changed.edit);
  if (exportCuts) assert.notEqual(await render(sibling),firstFile);
  await page.close();
  await launch();
  await page.waitFor(ready + ' && __studio.edit.preset?.title === ' + JSON.stringify(styleName));
  assert.deepEqual((await snapshot(sibling)).edit, changed.edit);
  assert.deepEqual(await page.evaluate(chat(origin)),firstChat);
  assert.deepEqual(await saved(origin),original);
  if (firstFile) assert.ok((await readFile(firstFile)).length > 0);
  console.log('ok    Reused the proposed drawing on different words after relaunch, undid and redid it, and kept the first edit and chat intact');
  if (exportCuts) console.log('ok    Both independent MP4s contain the drawing');

  const start = await snapshot(sibling);
  const match = await preview({text:'Use the text styling from my other cut.', details:'Timeline'});
  await page.press('fieldset .cue-request-more summary');
  const picker = '[aria-label="Reference video"]';
  await page.waitFor(q(picker) + '?.options.length >= 2 && !' + q(picker) + '.disabled');
  await select(picker, origin.id);
  await page.waitFor(q(prompt) + '?.textContent.includes(\'"reference":\')');
  match.input = await page.evaluate(q(prompt) + '.textContent');
  assert.doesNotMatch(match.input, /Hold the spark|Private interview|Numbered source|Hook on a phrase|New words here/);
  assert.ok(!match.input.includes(origin.id));
  const {reference} = JSON.parse(match.input.trim().split('\n').at(-1));
  assert.equal(reference.shots[0].frames, 180);
  assert.equal(reference.texts.length, 1);
  assert.equal(reference.texts[0].originalMotion, undefined);
  const copied = {text:'Matched the caption look.', title:'Match caption styling', operations:[{op:'matchReference',parts:['text']}]};
  await send(match, copied);
  await compare({reply:copied,current:'1 clip · 4.00 s',proposed:'1 clip · 4.00 s'});
  const matched = await apply(sibling, start);
  assert.equal(matched.edit.style ?? 'clean', original.style ?? 'clean');
  assert.equal(matched.edit.texts[0].font, source.font);
  assert.equal(matched.edit.texts[0].text, caption.text);
  assert.deepEqual(matched.edit.texts[0].originalMotion, caption.originalMotion);
  assert.deepEqual(matched.edit.clips, changed.edit.clips);
  await button(answer, 'Undo');
  await page.waitFor(has(answer, 'Undone'));
  assert.deepEqual((await snapshot(sibling)).edit, start.edit);
  assert.deepEqual(await saved(origin), original);
  console.log('ok    Matched a separate edit through the reference picker, compared, applied and undid with both cuts intact');

  const file = path.join(root, 'Secret example.mp4');
  const ffmpeg = 'node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg';
  execFileSync(ffmpeg, ['-nostdin','-v','error','-f','lavfi','-i',
    'testsrc2=size=576x864:rate=1:duration=1,drawgrid=w=82:h=75:t=4:c=white@0.7,' +
    'zoompan=z=1.16:x=(iw-iw/zoom)*on/59:y=ih/2-ih/zoom/2:d=60:s=360x640:fps=30,setsar=1,hue=s=0,eq=brightness=-0.17[a];' +
    'color=0x986433:s=360x640:d=0.5:r=30[b];color=0x4466bb:s=360x640:d=1:r=30[c];[a][b][c]concat=n=3:v=1:a=0,' +
    'drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:text=Private example:fontsize=20:fontcolor=white:x=(w-text_w)/2:y=360:shadowcolor=black:shadowx=1:shadowy=1',
    '-c:v','libx264','-pix_fmt','yuv420p',file]);
  const prior = await snapshot(sibling);
  const request = await preview({text:'Match the captions, color, camera moves and pace of my example.', details:'Timeline'});
  await page.press('fieldset .cue-request-more summary');
  await page.choose('.cue-reference button', file);
  await page.waitFor(has('.cue-reference-summary', '3 estimated shots'));
  assert.ok(await page.evaluate(has('.cue-reference-summary', '1 s median shot')));
  assert.ok(await page.evaluate(has('.cue-reference-summary', 'Centered captions')));
  assert.ok(await page.evaluate(has('.cue-reference-summary', 'Pan right')));
  const local = JSON.parse((await page.evaluate(q(prompt) + '.textContent')).trim().split('\n').at(-1));
  assert.ok(Math.abs(local.reference.caption.y - .5625) < .012);
  assert.ok(local.reference.caption.height > .02 && local.reference.caption.height < .04);
  assert.doesNotMatch(JSON.stringify(local), /Private example|Secret example/);
  assert.equal(await page.evaluate('document.querySelectorAll(".cue-request-frames img").length'), 0);
  await page.press('[aria-label="Reference stills"]');
  await page.waitFor('document.querySelectorAll(".cue-request-frames img").length === 6');
  request.images = await page.evaluate('[...document.querySelectorAll(".cue-request-frames img")].map(i => i.src)');
  request.input = await page.evaluate(q(prompt) + '.textContent');
  assert.doesNotMatch(request.input,/Private example|Secret example|\.mp4|New words here|Numbered source/);
  const context = JSON.parse(request.input.trim().split('\n').at(-1));
  assert.deepEqual(context.edit.sources, [{src:'source1',duration:17}]);
  assert.deepEqual(context.reference.shots.map(s => s.frames),[60,15,30]);
  assert.deepEqual(context.reference.shots[0].effects.move,{type:'pan-right',amount:1});
  assert.ok(context.attachedFrames.every(description => description.startsWith('Style reference at ')));
  const detail = '.cue-reference-detail button:last-child';
  const sheets = '.cue-request-frames figure[data-sheet] img';
  await page.press(detail);
  await page.waitFor(has('.cue-outgoing', '105 reference stills in 12 sheets'));
  assert.equal(await page.evaluate('document.querySelectorAll("'+sheets+'").length'), 12);
  await inspectRequestImages(page, '.cue-request-frames');
  await page.press('[aria-label="Reference stills"]');
  await page.waitFor(has('.cue-outgoing', '0 stills'));
  assert.equal(await page.evaluate('document.querySelectorAll(".cue-request-frames img").length'), 0);
  await page.press('[aria-label="Reference stills"]');
  await page.waitFor(has('.cue-outgoing', '6 stills'));
  await page.press(detail);
  await page.waitFor(has('.cue-outgoing', '105 reference stills in 12 sheets'));
  if (process.argv.includes('--screenshots')) {
    const folder = await mkdtemp(path.join(tmpdir(), 'cue-reference-'));
    for (const [name, selector] of [['choices',detail],['sheets',sheets]]) {
      await page.evaluate(q(selector)+'.scrollIntoView({block:"center"})');
      await writeFile(path.join(folder, name+'.png'), await page.screenshot());
    }
    console.log(folder);
  }
  request.images = await page.evaluate('[...document.querySelectorAll(".cue-request-frames img")].map(i => i.src)');
  request.input = await page.evaluate(q(prompt) + '.textContent');
  assert.match(request.input, /Sheet 12 · shot 3/);
  assert.doesNotMatch(request.input, /Private example|Secret example|\.mp4|New words here|Numbered source/);
  const graded = {text:'Estimated the grade, movement, captions and pacing.', title:'Match finished video',
    operations:[{op:'matchReference',parts:['shots','motion','text','pacing']}]};
  await send(request, graded);
  await compare({reply:graded,current:'1 clip · 4.00 s',proposed:'1 clip · 4.00 s'});
  const final = await apply(sibling, prior);
  // With the cut locked, the pacing request should emphasize the middle
  // reference shot without trimming, splitting or retiming the narration.
  assert.deepEqual(final.edit.clips,[{...prior.edit.clips[0],
    visuals:[{kind:'punch',from:60,frames:15,auto:true}],
    effects:{...prior.edit.clips[0].effects,look:{type:'mono'},move:{type:'pan-right',amount:1}}}]);
  const [line] = final.edit.texts;
  assert.deepEqual(line.originalMotion, prior.edit.texts[0].originalMotion);
  assert.equal(line.text,prior.edit.texts[0].text);
  assert.equal(line.font,prior.edit.texts[0].font);
  assert.equal(line.y, local.reference.caption.y);
  assert.equal(line.color, local.reference.caption.color);
  assert.ok(line.scale > 1.2 && line.scale < 1.9);
  assert.deepEqual((await library()).videos.find(video => video.id === sibling.id).mediaIds, sibling.mediaIds);
  if (exportCuts) {
    const rendered = await render(sibling);
    const rgb = execFileSync(ffmpeg,['-v','error','-i',rendered,'-vf','crop=100:100:10:10,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(rgb.length,120 * 3);
    for (let i=0; i<rgb.length; i+=3) {
      const channels = rgb.subarray(i,i+3);
      assert.ok(Math.min(...channels) > 25 && Math.max(...channels) - Math.min(...channels) < 8, 'Missing monochrome grade');
    }
    const crop = execFileSync(ffmpeg,['-v','error','-ss','0.9','-i',rendered,'-frames:v','1','-vf','crop=1080:280:0:970','-pix_fmt','rgb24','-f','rawvideo','-']);
    let firstRow = Infinity;
    for (let i=0;i<crop.length;i+=3) {
      if (crop[i]>220 && crop[i+1]>220 && crop[i+2]>220) firstRow = Math.min(firstRow,970+Math.floor(i/(1080*3)));
    }
    assert.ok(Math.abs(firstRow/1920 - .5625) < .02, 'Caption top at row ' + firstRow);
    console.log('ok    All 120 frames have the expected grade, the colored drawing survives and caption ink starts at row ' + firstRow + ' (reference 1080)');
  }
  await button(answer, 'Undo');
  await page.waitFor(has(answer, 'Undone'));
  assert.deepEqual((await snapshot(sibling)).edit, prior.edit);
  assert.deepEqual(await saved(origin), original);
  console.log('ok    Switched between six and 105 stills, verified the sent sheets, preserved timing and undid the grade');
}

// The original report had 23 recordings, a three-minute take and an empty cut.
// Exercise real imports, one provider dispatch, saving, playback and undo.
async function dayInMyLife() {
  const ffmpeg = 'node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg';
  const files = Array.from({length:23}, (_, i) => {
    const file = path.join(root, 'Recording-' + String(i+1).padStart(2, '0') + '.mp4');
    const seconds = i === 10 ? 180 : 20;
    execFileSync(ffmpeg, ['-nostdin','-v','error','-f','lavfi','-i',
      'testsrc2=s=96x160:r=6:d=' + seconds + ',hue=h=' + i*15, '-f','lavfi','-i',
      'sine=frequency=' + (400 + i*20) + ':sample_rate=24000:duration=' + seconds,
      '-c:v','libx264','-preset','ultrafast','-g','12','-c:a','aac',file]);
    return file;
  });
  const text = 'Can u make me a diml video';
  await page.press('.cue-nav-list button[aria-keyshortcuts]');
  await page.choose('.nv-add',files);
  await page.waitFor(has('.nv-page',path.basename(files.at(-1))));
  await fill('[aria-label="Describe your video"]',text);
  const modelId = await page.evaluate(q('.nv-options button[aria-label="Model"]') + '.value');
  const provider = modelId.startsWith('claude') ? 'Claude Code' : 'Codex';
  const input = await send({provider, modelId, text, create:true, images:[]},
    {text:'Try selecting a few moments and making a montage.',operations:[]},'diml');
  assert.equal(await page.evaluate('!!' + q('dialog[open],.cue-message-context')),false);
  const data = JSON.parse(input.trim().split('\n').at(-1));
  assert.equal(data.request,text);
  assert.equal(data.edit.sources.length,23);
  assert.equal(data.edit.sources[10].duration,180);
  const suggestions = data.edit.sources.filter(source => source.suggestedAt !== undefined);
  console.log('ok    Local clip list prepared with ' + suggestions.length + ' suggested shot times');
  assert.doesNotMatch(input,/Recording-|\.mp4/);
  assert.equal(await page.evaluate('document.querySelectorAll(".cue-request-frames img").length'),0);
  assert.equal((await requests()).length,sent);
  const video = (await library()).videos.find(v => v.mediaIds.length === 23);
  const before = await snapshot(video);
  if (process.argv.includes('--screenshots')) {
    const folder = await mkdtemp(path.join(tmpdir(), 'cue-diml-request-'));
    await writeFile(path.join(folder, 'request.png'),await page.screenshot());
    console.log(folder);
  }
  assert.deepEqual(before.edit.clips,[]);
  await rm(path.join(root,'diml'));
  await page.waitFor(has(answer,'rough cut'));
  await page.waitFor(has(answer,'Applied'));
  await page.waitFor(q('.player-wrap video') + '?.readyState >= 2');
  const {edit,depth} = await snapshot(video);
  assert.equal(depth,before.depth + 1);
  assert.deepEqual(edit.clips.map(c => path.basename(c.src)),files.map(file=>path.basename(file)));
  for (const [i,clip] of edit.clips.entries()) {
    const {suggestedAt} = data.edit.sources[i];
    if (suggestedAt !== undefined) assert.ok(clip.in <= suggestedAt && suggestedAt <= clip.out);
  }
  assert.ok(edit.clips.every(c => !c.muted && c.out > c.in && c.out - c.in < 5));
  const seconds = edit.clips.reduce((sum,c) => sum + Math.round((c.out - c.in)*edit.fps),0) / edit.fps;
  assert.ok(seconds > 40 && seconds < 90);
  if (process.argv.includes('--screenshots')) {
    const folder = await mkdtemp(path.join(tmpdir(), 'cue-diml-'));
    await writeFile(path.join(folder, 'cut.png'),await page.screenshot());
    console.log(folder);
  }
  if (process.argv.includes('--export-cuts')) {
    const file = await exportDesktopCut(page, '/api/project/' + video.id, path.join(root,'videos',video.id));
    const streams = JSON.parse(execFileSync('node_modules/@seankit/ffprobe-darwin-arm64/bin/ffprobe',
      ['-v','error','-of','json','-show_streams',file])).streams;
    assert.ok(streams.some(s => s.codec_name === 'h264' && s.width === 1080 && s.height === 1920 && Math.abs(s.duration-seconds)<0.05));
    assert.ok(streams.some(s => s.codec_name === 'aac' && Math.abs(s.duration-seconds)<0.1));
    console.log('ok    Rendered the 23-shot cut with camera audio');
  }
  await button(answer,'Undo');
  await page.waitFor(has(answer,'Undone'));
  assert.deepEqual((await snapshot(video)).edit,before.edit);
  console.log('ok    A single DIML request produced a playable ' + seconds.toFixed(1) + 's cut from 23 recordings despite a tips-only reply. Undo restored the draft');
  const follow = 'What did I ask you to make?';
  await fill(message,follow);
  const followInput = await send({provider, modelId, text:follow, enter:true, images:[]},
    {text:'You asked for a day-in-my-life video.',operations:[{op:'addClip',id:'wrong',src:'source1',in:0,out:1}]});
  const followData = JSON.parse(followInput.trim().split('\n').at(-1));
  assert.deepEqual(followData.history.map(item => item.role),['user','assistant']);
  assert.equal(followData.history[0].text,text);
  assert.match(followData.history[1].text,/rough cut/);
  assert.deepEqual((await snapshot(video)).edit,before.edit);
  console.log('ok    Enter continued the same conversation without attaching footage, opening a prompt or editing in response to a question');
}

try {
  if (process.argv.includes('--diml-only')) {
    await mkdir(bin, {recursive:true});
    await writeFile(log,'');
    await install('claude');
    await launch();
  } else {
    const origin = await setup();
    await advice(origin);
    await firstCut(origin);
    await motion(origin);
    await smallEdits(origin);
    await lateReply(origin);
    await stopRequest(origin);
    assert.equal((await requests()).length, sent);
    assert.doesNotMatch(await page.evaluate('document.querySelector(".cue-chat-thread").innerText'), /This cancelled reply/);
    assert.deepEqual(page.errors, []);
    await reuseDrawing(origin,{exportCuts:process.argv.includes('--export-cuts')});
    assert.equal((await requests()).length, sent);
    assert.deepEqual(page.errors, []);
  }
  await dayInMyLife();
  assert.equal((await requests()).length, sent);
  assert.deepEqual(page.errors, []);
} catch (error) {
  const evidence = await mkdtemp(path.join(tmpdir(), 'cue-agent-failure-'));
  const ui = await page?.evaluate(`[document.querySelector('dialog[open]')?.ariaLabel,
    document.querySelector('.cue-chat')?.innerText ?? document.body.innerText].join('\\n').slice(-2000)`).catch(() => '');
  console.error(ui, page?.errors, evidence);
  await writeFile(path.join(evidence, 'failure.txt'), [error.stack, ui, ...(page?.errors ?? [])].join('\n'));
  if (page) await page.screenshot().then(image => writeFile(path.join(evidence, 'failure.png'), image)).catch(() => {});
  throw error;
} finally {
  try { await page?.close(); } finally { await rm(root, {recursive:true, force:true, maxRetries:3}); }
}
