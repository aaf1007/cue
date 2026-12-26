// Test the editor's panels in the actual app at phone, laptop and desktop sizes: what each one shows, that it fits, and
// that going from one to another keeps the draft, the selection, the playhead, undo, scroll and the file.
// STUDIO_REPO=<sandbox> node scripts/layout-check.mjs --port 4318 [--base name]
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {checkStub, VIDEOS} from '../server/paths.ts';
import {launch, sleep} from './cdp.mjs';

checkStub();
const opt = (key, fallback) => process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : fallback;
const port = Number(opt('--port', process.env.STUDIO_PORT ?? 4318));
assert.notEqual(port, 4317);
const origin = 'http://127.0.0.1:' + port;
const sandbox = await fetch(origin + '/api/chat/stub').then(r => r.json());
assert.equal(sandbox.stub, true);
const project = opt('--base', 'parity-black-clean');
const output = path.join(VIDEOS, '..', 'checks', 'layouts-' + randomUUID().slice(0, 8));
fs.mkdirSync(output, {recursive: true});
const file = path.join(VIDEOS, project, 'edit.json');
const original = fs.readFileSync(file, 'utf8');
const p = await launch();
const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const at = (s, key) => p.evaluate(q(s) + '.getBoundingClientRect().' + key);
const box = s => p.evaluate('(' + q(s) + ')?.getBoundingClientRect().toJSON()');
const shows = s => p.evaluate(q(s) + '?.checkVisibility({visibilityProperty:true}) === true');
const shot = async name => fs.writeFileSync(path.join(output, name + '.png'), await p.screenshot());
async function click(s) {
  const b = await box(s);
  assert.ok(b?.width && b.height, s + ' not visible');
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  const covered = await p.evaluate(q(s) + '.contains(document.elementFromPoint(' + x + ',' + y + '))');
  assert.ok(covered, s + ' behind another control');
  await p.click(x, y);
  await sleep(80);
}
async function checkInside(s, w, h) {
  const b = await box(s);
  assert.ok(b?.width && b.height && b.top >= -1 && b.bottom <= h + 1 && b.left >= -1 && b.right <= w + 1,
    s + ' outside ' + w + 'x' + h + ' ' + JSON.stringify(b));
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  assert.ok(await p.evaluate(q(s) + '.contains(document.elementFromPoint(' + x + ',' + y + '))'), s + ' covered at ' + w + 'x' + h);
}
const strip = name => '.strip-btn[aria-label="' + name + '"]';
const chat = '.studio-chat';
const side = '.edit > .inspector';
const prompt = chat + ' textarea';
const sameCut = async () => {
  assert.equal(await p.evaluate('window.initialPlayer === window.__studio.player'), true, 'player remounted');
  assert.equal(await p.evaluate('window.initialChat === document.querySelector(".studio-chat textarea")'), true, 'composer remounted');
  assert.equal(await p.evaluate(q(prompt) + '.value'), 'Hold this draft');
  assert.equal(await p.evaluate('__studio.frame'), 22);
  assert.equal(await p.evaluate('__studio.selection.id'), await p.evaluate('__studio.edit.clips[0].id'));
  assert.equal(await p.evaluate('__studio.undoDepth'), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
};
// One panel in the place right of the video, and only that one.
const inFront = async (panel, name) => {
  await p.waitFor(q(panel) + '?.checkVisibility({visibilityProperty:true}) === true', {what: name});
  for (const other of [chat, side, '.versions'].filter(s => s !== panel)) assert.equal(await shows(other), false, other + ' is in front of ' + name);
  await sameCut();
};

try {
  await p.goto(origin + '/api/projects');
  await p.evaluate('localStorage.clear();localStorage.setItem("studio.tab","edit");localStorage.setItem("studio.project",' + JSON.stringify(project) + ');true');
  await p.goto(origin);
  await p.waitFor('!!window.__studio?.player', {timeout: 30000});
  await p.evaluate('document.fonts.ready.then(()=>true)');
  assert.equal(await shows(chat), true, 'the editor opens on Chat');
  assert.ok(await at('.assets', 'right') <= await at('.stage', 'left') + 1 && await at('.stage', 'right') <= await at(chat, 'left') + 1, 'library, video, panel from left to right');
  assert.ok(await at('.timeline', 'top') >= await at('.stage', 'bottom') - 1 && await at('.timeline', 'right') <= await at(chat, 'left') + 1, 'the timeline under the video, beside the panel');
  await click('[data-clip-id]');
  await p.evaluate('window.initialPlayer=__studio.player;window.initialChat=document.querySelector(".studio-chat textarea");__studio.player.seekTo(22);true');
  await p.waitFor('__studio.frame===22');
  await click('.strip-back');
  await click(prompt);
  await p.type('Hold this draft');
  await inFront(chat, 'Chat');
  await click('.tb-frame');
  await click('.ws-guides-btn');
  await p.waitFor('!!document.querySelector("[data-safe-guides]")');
  const guides = await box('[data-safe-guides]');
  const frame = await box('[data-overlay]');
  assert.ok(frame && Math.abs(guides.width / frame.width - 0.79) < 0.02 && Math.abs(guides.height / frame.height - 0.68) < 0.02,
    'safe guides should align to the 9:16 video frame ' + JSON.stringify({guides, frame}));
  await click('.ws-guides-btn');
  await p.waitFor('!document.querySelector("[data-safe-guides]")');
  await p.key('Escape');
  await p.waitFor('!document.querySelector(".card")', {what: 'the frame menu to close'});
  const width = await at(chat, 'width');
  const handle = await box('.chat-resize');
  assert.ok(handle?.height > 20 && handle.width > 0);
  const x = handle.left + handle.width / 2, y = handle.top + handle.height / 2;
  await p.drag(x, y, x - 65, y);
  await sleep(150);
  const resized = await at(chat, 'width');
  assert.ok(resized > width + 25, 'chat did not expand ' + width + '→' + resized);
  await click('[aria-label="Hide timeline"]');
  assert.equal(await shows('.tl-scroll'), false);
  await click('[aria-label="Show timeline"]');
  assert.equal(await shows('.tl-scroll'), true);
  await inFront(chat, 'Chat');
  await shot('chat');
  // Every panel in turn. The tracks, zoomed in until they scroll, keep their place meanwhile.
  const tracks = expression => p.evaluate('(t => ' + expression + ')(document.querySelector(".tl-scroll"))');
  for (let i = 0; i < 12 && await tracks('t.scrollWidth - t.clientWidth') < 20; i++) await click('.tl-zoom [aria-label="Zoom in"]');
  assert.equal(await tracks('(t.scrollLeft = 20, t.scrollLeft)'), 20, 'setup: the tracks do not scroll');
  await click(strip('Video'));
  await inFront(side, 'the video’s own properties');
  assert.equal(await shows('[data-panel="video"]'), true);
  await click('.version-trigger');
  await inFront('.versions', 'the saved versions');
  await click('[aria-label="Close versions"]');
  await inFront(side, 'the video’s own properties again');
  await click(strip('Chat'));
  await inFront(chat, 'Chat again');
  for (const name of ['Sounds', 'Captions', 'Text', 'Transitions', 'Styles', 'Media']) {
    await p.evaluate('[...document.querySelectorAll(".asset-tab")].find(b => b.textContent === ' + JSON.stringify(name) + ').click(); true');
    assert.equal(await p.evaluate('document.querySelector(".asset-tab.on").textContent'), name);
    await inFront(chat, 'Chat beside ' + name);
  }
  assert.equal(await tracks('t.scrollLeft'), 20, 'the tracks lost their scroll');
  const stageWidth = await at('.stage', 'width');
  await click(strip('Hide panel'));
  assert.equal(await shows(chat), false);
  const room = await tracks('t.scrollWidth - t.clientWidth'); // a short cut fits a timeline this wide: nothing to scroll
  assert.ok(await at('.stage', 'width') > stageWidth + resized / 2, 'the video did not take the hidden panel’s room');
  await sameCut();
  await click(strip('Show panel'));
  await inFront(chat, 'Chat, shown again');
  assert.ok(Math.abs(await at(chat, 'width') - resized) < 2, 'the panel’s width was lost');
  assert.equal(await tracks('t.scrollLeft'), Math.min(20, room), 'the tracks lost their scroll with the panel');
  // The clip's own properties, one of them at a time.
  await click('[data-clip-id]');
  await p.evaluate('__studio.player.seekTo(22);true');
  await p.waitFor('__studio.frame===22');
  for (const name of ['Video', 'Transform', 'Speed', 'Audio', 'Blur boxes', 'Words on this clip']) {
    await click(strip(name));
    assert.equal(await p.evaluate(q(strip(name)) + '.ariaPressed'), 'true');
    await inFront(side, name);
    assert.equal(await shows('[data-panel="clip"]'), true);
  }
  await click('.strip-back');
  await inFront(chat, 'Chat, with the clip still selected');
  console.log('ok    Panel resize, fold, hide, safe guides, every panel, selection, draft, scroll and frame');
  for (const [w,h] of [[1920,1080],[1440,900],[1280,720],[1024,700],[850,640],[620,620],[425,850],[390,844],[360,740]]) {
    await p.viewport(w, h);
    await sleep(80);
    const narrow = w < 900;
    for (const selector of ['.tb-logo','.pp-trigger','.tb-frame','[aria-label="Undo"]','.version-trigger','[data-render]','.export-more','.tb-settings',
      strip('Chat'),'.find-open',strip('Video'),...(narrow ? ['.ws-tab-chat','.ws-tab-props','.ws-tab-media'] : ['.strip-hide','.bin-import']),
      '.chat-recent','.chat-new','.chat-target',prompt,'.chat-add','.chat-send','.policy-picker','.chat-model',
      '.tp-play','.tp-input','[aria-label="Split"]','[aria-label="Delete"]','.tl-snap','.tp-mute','.tp-full','.tl-size','.tl-scroll']) await checkInside(selector,w,h);
    assert.equal(await p.evaluate('document.documentElement.scrollWidth<=innerWidth&&document.body.scrollWidth<=innerWidth'),true,'horizontal overflow at ' + w);
    const apart = (s, t) => s.right <= t.left+1 || t.right <= s.left+1 || s.bottom <= t.top+1 || t.bottom <= s.top+1;
    const stage = await box('.stage'), timeline = await box('.timeline'), panel = await box(chat);
    assert.ok(apart(stage, panel) && apart(stage, timeline) && apart(timeline, panel), 'the video, the timeline and Chat overlap at ' + w);
    await inFront(chat, 'Chat at ' + w);
    if (w <= 1024) await shot(String(w));
    if (narrow) {
      await click('.ws-tab-props');
      await inFront(side, 'the clip’s properties at ' + w);
      await checkInside('[data-panel="clip"]', w, h);
      await click('.ws-tab-media');
      await checkInside('.bin-import', w, h);
      await sameCut();
      await click('.ws-tab-chat');
      await inFront(chat, 'Chat back at ' + w);
    }
    console.log('ok    ' + w + '×' + h);
  }
  // What was open comes back with the page.
  await p.viewport(1440, 900);
  await click('.asset-tab:nth-child(4)');
  await click(strip('Video'));
  await p.goto(origin);
  await p.waitFor('!!window.__studio?.player');
  assert.equal(await p.evaluate('document.querySelector(".asset-tab.on").textContent'), 'Text');
  assert.equal(await shows('[data-panel="video"]'), true);
  assert.equal(await shows(chat), false);
  assert.ok(Math.abs(await at('.inspector', 'width') - resized) < 2, 'the panel’s width was lost by a reload');
  await click(strip('Chat'));
  assert.equal(await p.evaluate(q(prompt) + '.value'), 'Hold this draft');
  assert.deepEqual(p.errors, []);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  console.log('Layout checks passed. Screenshots in ' + output);
} catch (error) {
  await shot('failed').catch(()=>{});
  console.error('Screenshots in',output, 'browser errors',p.errors.slice(-4));
  throw error;
} finally {
  await p.close();
}
