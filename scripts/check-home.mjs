// Home, in the real app: a video started from dropped recordings, what goes wrong on the way, and finding a project.
// Run it against a sandbox server with STUDIO_CHAT_STUB=1 (verify:editor does). It adds projects of its own.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOST, PORT, VIDEOS, checkStub} from '../server/paths.ts';
import {launch, sleep} from './cdp.mjs';

checkStub();
assert.notEqual(PORT, 4317);
const origin = 'http://' + HOST + ':' + PORT;
assert.equal((await fetch(origin + '/api/chat/stub').then(r => r.json())).stub, true);
const id = 'home-' + randomUUID().slice(0, 8);
const output = path.join(VIDEOS, '..', 'checks', id);
fs.mkdirSync(output, {recursive: true});
const recording = (name, colour) => {
  const file = path.join(output, name);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:size=270x480:rate=30`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', file]);
  return file;
};
const [red, blue] = [recording('Morning walk.mp4', 'red'), recording('coffee.mp4', 'blue')];
const broken = path.join(output, 'broken.mov');
fs.writeFileSync(broken, 'not a video');
const note = path.join(output, 'notes.txt');
fs.writeFileSync(note, 'x');
// Large enough to be stopped on its way in: bytes after the video are ignored by a player.
const large = path.join(output, 'large.mp4');
fs.copyFileSync(red, large);
fs.truncateSync(large, 400e6);
// A project whose name is taken, with a recording that must stay the only one in it.
const make = name => fetch(origin + '/api/projects', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name})});
await make(id);
const raw = name => fs.readdirSync(path.join(VIDEOS, name, 'raw')).filter(f => !f.startsWith('.')).sort();
const read = name => JSON.parse(fs.readFileSync(path.join(VIDEOS, name, 'edit.json'), 'utf8'));

async function scenario(name, fn) {
  const page = await launch({width: 1319, height: 902});
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = async selector => {
    await page.waitFor(q(selector) + '?.offsetWidth > 0', {what: selector});
    const {x, y, covered} = await page.evaluate(`(() => {
      const el = ${q(selector)};
      el.scrollIntoView({block: 'nearest'});
      const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      return {x, y, covered: !el.contains(document.elementFromPoint(x, y))};
    })()`);
    assert.ok(!covered, selector + ' is covered');
    await page.click(x, y);
    await sleep(60);
  };
  const drop = async files => {
    const {x, y} = await page.evaluate(`(() => {const r = ${q('.home-main')}.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + 30};})()`);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await page.send('Input.dispatchDragEvent', {type, x, y, data: {items: [], files, dragOperationsMask: 1}});
      await sleep(50);
    }
  };
  const retype = async (selector, text) => {
    await click(selector);
    await page.evaluate(q(selector) + '.select()');
    await page.type(text);
  };
  const text = selector => page.evaluate(q(selector) + '?.innerText ?? null');
  const count = selector => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const home = async () => {
    await page.goto(origin + '/api/chat/stub');
    await page.evaluate(`localStorage.setItem('studio.tab', 'home')`);
    await page.goto(origin);
    await page.waitFor('!!document.querySelector(".home .start-drop") && !!document.querySelector(".home-grid .pp-cover")', {what: 'Home'});
    // What each message to Chat carried.
    await page.evaluate(`(() => {
      const real = window.fetch;
      window.asked = [];
      window.fetch = (url, init) => {
        if (String(url) === '/api/chat') window.asked.push(JSON.parse(init.body));
        return real(url, init);
      };
    })()`);
  };
  try {
    await home();
    await fn({page, q, click, drop, retype, text, count});
    assert.deepEqual(page.errors, []);
    console.log('ok    ' + name);
  } catch (error) {
    fs.writeFileSync(path.join(output, name.replace(/\W+/g, '-') + '.png'), await page.screenshot());
    console.error('FAIL  ' + name + ' (screenshot in ' + output + ')');
    throw error;
  } finally {
    await page.close();
  }
}

const results = await Promise.allSettled([
  scenario('Dropped recordings become a new project, and its first cut lands on the timeline with an undo', async ({page, q, click, drop, retype, text, count}) => {
    await drop([red, broken, blue, note]);
    await page.waitFor('document.querySelectorAll(".start-clips li").length === 3');
    assert.match(await text('.start-note'), /Left out notes\.txt\. /);
    await drop([red]);
    await page.waitFor('!document.querySelector(".start-note")');
    assert.equal(await count('.start-clips li'), 3, 'the same recording came in twice');
    await click('.start-well textarea');
    await page.type('make it cosy (slow)');
    await retype('.start-name input', id.toUpperCase());
    await click('.start-go.primary');
    await page.waitFor('!!document.querySelector(".start-note.error") && !!document.querySelector(".start-name input")', {what: 'the broken recording to be named'});
    assert.match(await text('.start-note.error'), /^broken\.mov: /);
    const name = await page.evaluate(q('.start-name input') + '.value');
    assert.equal(name, id + '-2', 'a taken name must get a number');
    assert.deepEqual(raw(id), [], 'recordings went into a project that was there before');
    // The good ones are in already: trying the broken one again doesn't send them twice.
    await click('.start-go:not(.primary)');
    await page.waitFor('!!document.querySelector(".start-name input") && !!document.querySelector(".start-note.error")');
    assert.deepEqual(raw(name), ['Morning walk.mp4', 'coffee.mp4']);
    await click('.start-go.primary');
    await page.waitFor('!!window.__studio?.edit && window.asked.length === 1', {what: 'the editor, and the request in Chat'});
    const [asked] = await page.evaluate('window.asked');
    assert.equal(asked.project, name);
    assert.equal(asked.frames, true, 'the first request must carry stills');
    assert.match(asked.message, /first cut .*make it cosy/);
    // Home while the assistant works: it goes on, and what it made waits in the project.
    await click('[aria-label="Home"]');
    await page.waitFor('!!document.querySelector(".home .start-drop")', {what: 'Home with an empty card'});
    await page.waitFor(`[...document.querySelectorAll('.home-name')].some(el => el.innerText === ${JSON.stringify(name)})`);
    await page.evaluate(`[...document.querySelectorAll('.home-card')].find(el => el.querySelector('.home-name').innerText === ${JSON.stringify(name)}).querySelector('button').click()`);
    await page.waitFor('window.__studio?.edit?.clips.length === 2 && !__studio.dirty && !__studio.saving', {timeout: 40000, what: 'the first cut on the timeline'});
    assert.deepEqual(read(name).clips.map(c => c.src).sort(), ['raw/Morning walk.mp4', 'raw/coffee.mp4']);
    await click('.msg.turn button');
    await page.waitFor('window.__studio.edit.clips.length === 0 && !__studio.dirty && !__studio.saving', {what: 'Undo to empty the timeline'});
    await page.goto(origin);
    await page.waitFor(`window.__studio?.edit && localStorage.getItem('studio.project') === ${JSON.stringify(name)}`, {what: 'a reload to come back to the project'});
  }),
  scenario('A stopped copy carries on in the same project, and nothing arrives twice', async ({page, click, drop, retype, text}) => {
    const name = id + '-stopped';
    await drop([blue, large]);
    await retype('.start-name input', name);
    await click('.start-frames');
    await click('.start-go.primary');
    await page.waitFor('/^Copying 2 of 2/.test(document.querySelector(".start-says")?.innerText)', {what: 'the second recording to be on its way'});
    assert.ok(await page.evaluate('document.querySelector(".home-nav").inert && document.querySelector(".home-recent").inert'), 'the rest of Home must wait while recordings are copied');
    await click('.start-go');
    await page.waitFor('!document.querySelector(".start-says")');
    assert.equal(await text('.start-note.error'), null, 'stopping is not an error');
    assert.deepEqual(raw(name), ['coffee.mp4']);
    await click('.start-go.primary');
    await page.waitFor('window.asked.length === 1', {timeout: 40000, what: 'the request in Chat'});
    assert.equal(await page.evaluate('window.asked[0].frames'), false, 'stills were turned off');
    assert.deepEqual(raw(name), ['coffee.mp4', 'large.mp4']);
  }),
  scenario('Projects are found by name, and a blank one opens with nothing asked', async ({page, q, click, drop, text, count}) => {
    await page.key('k', 4);
    await page.waitFor('!!document.activeElement?.closest(".home-search")', {what: 'the search field to have the keyboard'});
    await page.type(id);
    await page.waitFor(`[...document.querySelectorAll('.home-card .home-name')].slice(1).every(el => el.innerText.startsWith(${JSON.stringify(id)}))`);
    await page.type('zzz');
    await page.waitFor('!!document.querySelector(".home-none")');
    await click('.home-none button');
    await page.waitFor('!document.querySelector(".home-none")');
    await click('.home-look button:nth-child(2)');
    assert.ok(await count('button.home-row') >= 1);
    // Dropped on this page, recordings still go to the card, and what was typed there stays between pages.
    await drop([red]);
    await page.waitFor('document.querySelectorAll(".start-clips li").length === 1');
    await click('.start-well textarea');
    await page.type('keep me');
    await click('.home-item[aria-label="All projects"]');
    await click('.home-item[aria-label="Home"]');
    assert.equal(await page.evaluate(q('.start-well textarea') + '.value'), 'keep me');
    await click('.home-new');
    await page.waitFor('!!document.querySelector("dialog[open]")');
    await page.type(id);
    await page.waitFor('/taken/.test(document.querySelector("dialog p").innerText)');
    await page.key('Escape');
    await page.waitFor('!document.querySelector("dialog")');
    await click('.home-new');
    await page.type(id + ' Blank!');
    await page.key('Enter');
    await page.waitFor(`!!window.__studio?.edit && localStorage.getItem('studio.project') === ${JSON.stringify(id + '-blank')}`, {what: 'the blank project in the editor'});
    assert.deepEqual(await page.evaluate('[window.asked.length, __studio.edit.clips.length]'), [0, 0]);
  }),
]);
fs.rmSync(large, {force: true});
const failed = results.filter(r => r.status === 'rejected');
for (const {reason} of failed) console.error(reason);
process.exitCode = failed.length ? 1 : 0;
