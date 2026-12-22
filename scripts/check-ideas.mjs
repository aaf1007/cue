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
  await page.goto(origin);
  await wait('!!document.querySelector(".ideas-conflict")');
  assert.equal(written().ideas[0].title,'disk edit','recovered work is not saved before a choice');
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
} finally {
  await page.close();
  const last = await get();
  if (last.doc.ideas.length && last.doc.ideas.every(i=>i.id===marker || i.title==='A day in the rain')) {
    assert.ok((await save(initial.doc, last.hash)).ok);
  }
}
