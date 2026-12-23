// Requires a sandbox Studio with stub chat and an empty Ideas board.
// STUDIO_REPO=<empty sandbox> STUDIO_PORT=4318 node scripts/check-ideas.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {checkStub, HOST, PORT, IDEAS} from '../server/paths.ts';
import {launch, sleep} from './cdp.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const origin = 'http://' + HOST + ':' + PORT;
const url = origin + '/api/ideas';
const get = () => fetch(url).then(r => r.json());
const save = (doc, base) => fetch(url, {
  method: 'PUT', headers: {'Content-Type':'application/json','X-Base-Hash':base}, body: JSON.stringify(doc),
});
assert.equal((await fetch(origin+'/api/chat/stub').then(r=>r.json())).stub, true);
const initial = await get();
assert.deepEqual(initial.doc, {version:1, ideas:[]}, 'Use an empty sandbox');
assert.deepEqual(JSON.parse(fs.readFileSync(IDEAS,'utf8')), initial.doc);
const marker = 'zz-board-' + randomUUID();
const make = title => ({version:1, ideas:[{
  id:marker, title, hook:'Coffee', pillar:'vlog', template:'', script:'', shots:[], status:'idea',
  project:null, created:'2026-12-01',
}]});
const page = await launch();
const wait = (expression) => page.waitFor(expression, {timeout:10000});
const click = selector => page.evaluate('document.querySelector('+JSON.stringify(selector)+').click(); true');
// No save from this page gets through, however long it takes to leave it.
const noSaves = () => page.evaluate('window.realFetch = fetch; window.fetch = (at, init) => init?.method === "PUT" ? Promise.reject(new TypeError("off")) : realFetch(at, init); true');
const input = async text => {
  await page.evaluate('(() => { const field = document.querySelector(".title-input"); field.focus(); field.select(); })()');
  await page.type(text);
};
const written = () => JSON.parse(fs.readFileSync(IDEAS, 'utf8'));
try {
  const writers = await Promise.all(['from A','from B'].map(title => save(make(title),initial.hash)));
  assert.deepEqual(writers.map(r=>r.status).sort(), [200,409]);
  const first = await get();
  assert.equal(written().ideas[0]?.id, marker);
  assert.equal((await save(first.doc, initial.hash)).status, 200);
  console.log('ok    Concurrent writes are serialized. Stale changes get a conflict, exact repeats are harmless.');
  await page.goto(origin + '/api/ideas');
  await page.evaluate('localStorage.clear();localStorage.setItem("studio.tab","ideas");true');
  await page.goto(origin);
  await wait('!!document.querySelector(".card")');
  await click('.card');
  await wait('!!document.querySelector(".title-input")');
  await input('mine');
  assert.equal((await save(make('remote'),first.hash)).status, 200);
  await wait('!!document.querySelector(".ideas-conflict")');
  assert.equal(written().ideas[0].title,'remote');
  assert.equal(await page.evaluate('document.querySelector(".title-input").value'),'mine');
  await click('.ideas-conflict button:first-of-type');
  await wait('!document.querySelector(".ideas-conflict") && document.querySelector(".title-input").value==="remote"');
  const last = await get();
  await input('preferred');
  assert.equal((await save(make('other writer'),last.hash)).status,200);
  await wait('!!document.querySelector(".ideas-conflict")');
  await click('.ideas-conflict button:last-of-type');
  await wait('!document.querySelector(".ideas-conflict")');
  assert.equal(written().ideas[0].title,'preferred');
  console.log('ok    Both conflict choices work, no text is lost before a choice');
  // Unsaved work survives leaving the page as a recovered draft. It waits for a choice, and Keep recovered work
  // never overwrites a board that changed on disk.
  await input('lost draft');
  const leaves = page.dialogs.length;
  await page.goto(origin + '/api/chat/stub'); // leaves before autosave: the leave warning is accepted, pagehide keeps the copy
  assert.ok(page.dialogs.length > leaves, 'leaving with unsaved work asks first');
  const base = await get();
  assert.equal(base.doc.ideas[0].title,'preferred');
  assert.equal((await save(make('disk edit'), base.hash)).status,200);
  // Studio opens on the Edit tab first: the notice names the board until it is opened.
  await page.evaluate('localStorage.setItem("studio.tab","edit");true');
  await page.goto(origin);
  await wait('document.querySelector("[data-unsaved-notice]")?.textContent.includes("the Ideas board")');
  await page.evaluate('localStorage.setItem("studio.tab","ideas");true');
  await page.goto(origin);
  await wait('!!document.querySelector(".ideas-conflict")');
  assert.equal(written().ideas[0].title,'disk edit','recovered work is not saved before a choice');
  assert.equal(await page.evaluate('!!document.querySelector("[data-unsaved-notice]")'),false,'the open board leaves the notice');
  await click('.card');
  await wait('!!document.querySelector(".title-input")');
  assert.equal(await page.evaluate('document.querySelector(".title-input").value'),'lost draft');
  await click('.ideas-conflict button:last-of-type');
  await wait('document.querySelector(".ideas-conflict")?.textContent.includes("changed in another window")');
  assert.equal(written().ideas[0].title,'disk edit','a changed board is not overwritten unasked');
  await click('.ideas-conflict button:first-of-type');
  await wait('!document.querySelector(".ideas-conflict") && document.querySelector(".title-input").value==="disk edit"');
  const restore = await get();
  assert.equal((await save(make('preferred'), restore.hash)).status,200);
  await wait('document.querySelector(".title-input").value==="preferred"');
  assert.equal(written().ideas[0].title,'preferred');
  console.log('ok    Recovered work waits for a choice, a changed board gets a conflict, Load disk version returns to the baseline');
  // Back shows a board as it was left, while a later page in the tab may have kept a change of its own, or dealt with
  // the one this board left unsaved. So the page loads again.
  const title = 'document.querySelector(".title-input")?.value';
  const board = async query => {
    await page.goto(origin + '/' + query);
    await wait('!!document.querySelector(".card")');
    await click('.card');
    await wait('!!document.querySelector(".title-input")');
  };
  const start = async () => {
    await board('');
    await page.evaluate('window.stale = true; sessionStorage.removeItem("cached"); addEventListener("pageshow", ev => { if (ev.persisted) sessionStorage.setItem("cached", "yes"); }); true');
  };
  const back = async () => {
    await page.evaluate('history.back(); true').catch(() => {});
    await wait('location.search==="" && !window.stale && !!document.querySelector(".card")');
    assert.equal(await page.evaluate('sessionStorage.getItem("cached")'),'yes','Back did not return to the page as it was left');
  };
  await start();
  await board('?later');
  await noSaves();
  await input('kept by the later page');
  await back();
  await wait('!!document.querySelector(".ideas-conflict") && document.querySelector(".card-title").textContent==="kept by the later page"');
  assert.equal(written().ideas[0].title,'preferred');
  await click('.ideas-conflict button:last-of-type');
  await wait('!document.querySelector(".ideas-conflict")');
  assert.equal(written().ideas[0].title,'kept by the later page');
  await start();
  await noSaves();
  await input('given up');
  await board('?later');
  await wait('!!document.querySelector(".ideas-conflict")');
  await click('.ideas-conflict button:first-of-type');
  await wait('!document.querySelector(".ideas-conflict")');
  await back();
  await sleep(900); // past the autosave
  assert.equal(await page.evaluate('!document.querySelector(".ideas-conflict") && document.querySelector(".card-title").textContent'),'kept by the later page','a change given up on a later page is not asked about');
  assert.equal(written().ideas[0].title,'kept by the later page','nor saved');
  await start();
  await noSaves();
  await input('saved later');
  await board('?later');
  await wait('!!document.querySelector(".ideas-conflict")');
  await click('.ideas-conflict button:last-of-type');
  await wait('!document.querySelector(".ideas-conflict")');
  await back();
  await wait('!document.querySelector(".ideas-conflict") && document.querySelector(".card-title").textContent==="saved later"');
  assert.equal(written().ideas[0].title,'saved later');
  // A tab that can't keep the change still has it on the page itself, which then saves it.
  await start();
  await page.evaluate('window.realSet = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key.startsWith("studio.")) throw new Error("off"); realSet.call(this, key, value); }; true');
  await noSaves();
  await input('only on the page');
  await board('?later');
  assert.equal(await page.evaluate('document.querySelector(".card-title").textContent'),'saved later');
  await page.evaluate('history.back(); true').catch(() => {});
  await wait('location.search==="" && window.stale && ' + title + '==="only on the page"');
  await page.evaluate('window.fetch = realFetch; Storage.prototype.setItem = realSet; true');
  for (let i = 0; i < 120 && written().ideas[0].title !== 'only on the page'; i++) await sleep(50);
  assert.equal(written().ideas[0].title,'only on the page');
  console.log('ok    Back to an earlier board loads it again: a change the later page kept is offered, one it gave up is never saved');
  await click('.card');
  await wait('!!document.querySelector(".title-input")');
  await input('new brief');
  await click('.ideas-bar button:nth-of-type(2)');
  await wait('!!document.querySelector(".idea-suggestion")');
  assert.equal(written().ideas[0].title,'new brief','latest brief saved before the request');
  assert.equal(written().ideas.length,1);
  await click('.idea-suggestion button');
  await wait('document.querySelectorAll(".card").length===2');
  await sleep(800);
  assert.equal(written().ideas[0].title,'A day in the rain');
  assert.equal(written().ideas.length,2);
  assert.deepEqual(page.errors,[]);
  console.log('ok    Suggestions wait for review, the board saves the latest brief before chat and the accepted card after');
  // A 360 px phone: the open idea's shot list adds, checks, filters and reorders, fits with Chat visible, and ends empty.
  await page.evaluate('localStorage.setItem("studio.tab","ideas");true');
  assert.equal((await save(make('shots'), (await get()).hash)).status, 200);
  const shotTexts = () => written().ideas[0].shots.map(s => s.text);
  const settle = async (check, what) => {
    for (let i = 0; i < 50 && !check(); i++) await sleep(200);
    assert.ok(check(), what);
  };
  await page.viewport(360, 740);
  await page.goto(origin);
  await wait('!!document.querySelector(".card")');
  await click('.card');
  await wait('!!document.querySelector(".shots-add")');
  for (const [i, text] of ['Wide', 'Close', 'Cutaway'].entries()) {
    await click('.shots-add');
    await page.evaluate('document.querySelector(' + JSON.stringify('[data-shot="' + i + '"] .shot-text') + ').focus(); true');
    await page.type(text);
  }
  await settle(() => shotTexts().join() === 'Wide,Close,Cutaway', 'three typed shots are saved');
  await click('[data-shot="0"] .shot-done');
  await wait('!!document.querySelector(".shots-filter")');
  await click('.shots-filter');
  await wait('document.querySelectorAll(".shot").length===2');
  await click('.shots-filter');
  await wait('document.querySelectorAll(".shot").length===3');
  await click('[data-shot="2"] .shot-up');
  await settle(() => shotTexts().join() === 'Wide,Cutaway,Close', 'reordered shots are saved');
  const fit = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.shot')].map(r => r.getBoundingClientRect().right);
    const chat = document.querySelector('.chat')?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollWidth - innerWidth,
      drawer: [...document.querySelectorAll('.ideas, .idea-detail')].map(e => e.scrollWidth - e.clientWidth),
      rowsRight: Math.max(...rows) - innerWidth,
      chat: chat ? [chat.width, chat.height, chat.right - innerWidth] : null,
    };
  })()`);
  assert.ok(fit.page <= 0, 'no horizontal page overflow at 360 px: ' + JSON.stringify(fit));
  assert.ok(fit.drawer.every(d => d <= 0), 'no drawer overflow: ' + JSON.stringify(fit));
  assert.ok(fit.rowsRight <= 0, 'shot rows fit the width: ' + JSON.stringify(fit));
  assert.ok(fit.chat && fit.chat[0] > 0 && fit.chat[1] > 0 && fit.chat[2] <= 0, 'Chat is visible at 360 px: ' + JSON.stringify(fit));
  assert.deepEqual(page.errors, []);
  // Restore the empty shot list and the desktop viewport for the checks after this one.
  assert.equal((await save(make('shots'), (await get()).hash)).status, 200);
  await settle(() => shotTexts().length === 0, 'the shot list is empty again');
  await page.viewport(1440, 900);
  console.log('ok    At 360 px the shot list adds, checks, filters and reorders with no overflow and Chat visible');
} finally {
  await page.close();
  const last = await get();
  if (last.doc.ideas.length && last.doc.ideas.every(i=>i.id===marker || i.title==='A day in the rain')) {
    assert.ok((await save(initial.doc, last.hash)).ok);
  }
}
