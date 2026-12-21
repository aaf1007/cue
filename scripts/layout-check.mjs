// Test the actual Conversation and Timeline layouts at phone, laptop and desktop sizes.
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
const chosen = (layout) => p.waitFor('!!document.querySelector(".app.ws-' + layout + '")');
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
const a = '.ws-switch button:first-child';
const c = '.ws-switch button:last-child';
const chat = '.studio-chat';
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

try {
  await p.goto(origin + '/api/projects');
  await p.evaluate('localStorage.clear();localStorage.setItem("studio.project",' + JSON.stringify(project) + ');true');
  await p.goto(origin);
  await p.waitFor('!!window.__studio?.player', {timeout: 30000});
  await p.evaluate('document.fonts.ready.then(()=>true)');
  await chosen('a');
  await p.waitFor('document.querySelector(".studio-chat").offsetWidth > 0');
  assert.equal(await p.evaluate('document.querySelector(".app").classList.contains("strip-compact")'), true);
  assert.ok(await at(chat, 'right') <= await at('.stage', 'left') + 1);
  await click('[data-clip-id]');
  await p.evaluate('window.initialPlayer=__studio.player;window.initialChat=document.querySelector(".studio-chat textarea");__studio.player.seekTo(22);true');
  await p.waitFor('__studio.frame===22');
  await click(prompt);
  await p.type('Hold this draft');
  await click('.ws-guides-btn');
  await p.waitFor('!!document.querySelector("[data-safe-guides]")');
  const guides = await box('[data-safe-guides]');
  const frame = await box('[data-overlay]');
  assert.ok(frame && Math.abs(guides.width / frame.width - 0.79) < 0.02 && Math.abs(guides.height / frame.height - 0.68) < 0.02,
    'safe guides should align to the 9:16 video frame ' + JSON.stringify({guides, frame}));
  await click('.ws-guides-btn');
  const width = await at(chat, 'width');
  const handle = await box('.chat-resize');
  assert.ok(handle?.height > 20 && handle.width > 0);
  const x = handle.left + handle.width / 2, y = handle.top + handle.height / 2;
  await p.drag(x, y, x + 65, y);
  await sleep(150);
  const resized = await at(chat, 'width');
  assert.ok(resized > width + 25, 'chat did not expand ' + width + '→' + resized);
  assert.equal(await p.evaluate('document.querySelector(".app").classList.contains("dock-closed")'), true);
  await click('.ws-fold');
  assert.equal(await p.evaluate('document.querySelector(".app").classList.contains("dock-closed")'), false);
  await click('.ws-fold');
  await sameCut();
  await shot('conversation');
  await click(c);
  await chosen('c');
  assert.equal(await p.evaluate('document.querySelector(".app").classList.contains("strip-compact")'), false);
  await sameCut();
  assert.ok(await at(chat, 'left') >= await at('.stage', 'right') - 1);
  assert.ok(await at('.assets', 'left') < await at('.stage', 'left'));
  await shot('timeline');
  await click('.claude-toggle');
  assert.equal(await at(chat, 'width'), 0);
  await click(a);
  assert.ok(Math.abs(await at(chat, 'width') - resized) < 2, 'conversation width preference lost');
  await click('[aria-label="Expand timeline"]');
  await p.waitFor('!!document.querySelector("[data-audio-lane]")?.offsetHeight');
  await click('[aria-label="Compact timeline"]');
  await sameCut();
  console.log('ok    Chat resize, fold, hide, safe guides, layout, selection, draft and frame');
  for (const [w,h] of [[1920,1080],[1440,900],[1280,720],[1024,700],[850,640],[620,620],[425,850],[390,844],[360,740]]) {
    await p.viewport(w, h);
    for (const [mode, button] of [['a',a],['c',c]]) {
      await click(button);
      await chosen(mode);
      if (!await p.evaluate(q(chat) + '.checkVisibility({visibilityProperty:true})')) await click('.ws-tab-chat');
      for (const selector of [a,c,'.pp-trigger','[data-render]','.claude-toggle',prompt,'.chat-send','.tp-play','.tl-size','.tl-scroll','.version-trigger','.ws-guides-btn','.stage-audio']) await checkInside(selector,w,h);
      assert.equal(await p.evaluate('document.body.scrollWidth<=innerWidth'),true,'horizontal overflow at ' + w);
      const stage = await box('.stage'), panel = await box(chat);
      assert.ok(stage.right <= panel.left+1 || panel.right <= stage.left+1 || stage.bottom <= panel.top+1 || panel.bottom <= stage.top+1, 'overlapping stage and chat at ' + w);
      await sameCut();
      if (w <= 1024) await shot(mode + '-' + w);
      if (w < 900) {
        await click('.ws-tab-media');
        await checkInside('.bin-import', w, h);
        await click('.ws-tab-chat');
        await sameCut();
      }
    }
    console.log('ok    ' + w + '×' + h + ' both layouts');
  }
  await p.viewport(1440, 900);
  await click(c);
  await p.goto(origin);
  await p.waitFor('!!window.__studio?.player');
  await chosen('c');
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
