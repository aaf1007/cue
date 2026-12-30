// node scripts/check-settings.mjs [--screenshots] — local file, throwaway Chrome profile, no Cue server.
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'vite';
import {launch} from './cdp.mjs';
import {MODELS} from '../shared/assistant.ts';

const entry = path.resolve('settings-test.tsx');
const source = `
  import React, {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import {useTheme} from './src/theme.ts';
  import {Settings} from './src/desktop/Settings.tsx';
  import {readPreferences, writePreferences} from './src/desktop/preferences.ts';
  import './src/styles.css';
  import './src/assistant.css';
  import './src/source.css';

  const storage = {location: '/Fixture/' + 'A'.repeat(150), previewBytes: 28000000, version: '0.9.8'};
  window.calls = [];
  window.events = [];
  window.providers = {Claude: 'signed-out', Codex: 'missing'};
  window.fetch = async (url, {method, signal, body}) => {
    calls.push({method,url,body});
    if (url === '/api/agents' && method === 'GET') {
      if (window.pauseCheck) return new Promise((_, reject) => signal.addEventListener('abort', () => {
        events.push('aborted');
        reject(signal.reason);
      }));
      return Response.json(providers);
    }
    if (method === 'GET' && url === '/api/desktop/storage') return Response.json(window.badStorage ? {...storage,previewBytes:-1} : storage);
    if (method === 'DELETE' && url === '/api/desktop/storage/previews') {
      if (window.busy) return Response.json({error: 'Export in progress'}, {status:409});
      storage.previewBytes = 0;
      return Response.json(storage);
    }
    console.error('Unexpected request', url);
    throw new Error('Not a fixture route');
  };
  const styles = [{id:'s-1', title:'A'.repeat(200), style:'clean'}, {id:'s-2', title:'Morning', style:'clean'}];
  window.saved = readPreferences;
  if (!localStorage.getItem('studio.theme')) localStorage.setItem('studio.theme', 'light');
  function Fixture() {
    const [prefs, update] = useState(readPreferences);
    const [theme, onTheme] = useTheme();
    const [collapsed, collapse] = useState(false);
    const onChange = patch => {
      const next = {...prefs,...patch};
      writePreferences(next);
      update(next);
    };
    return <div className="cue-desktop" data-view="settings" data-collapsed={collapsed}
        data-accent={prefs.accent} data-reduce-motion={prefs.reduceMotion}>
      <Settings {...{prefs, onChange, theme, onTheme, styles, collapsed}}
        onReplay={() => events.push('replay')}
        onToggle={() => collapse(!collapsed)} onBack={() => events.push('done')} onImport={() => events.push('import')} />
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
`;
const {output} = await build({
  configFile: false, publicDir: false, envDir: false, logLevel: 'error',
  plugins: [{name: 'test-settings', resolveId: id => id === entry ? entry : null, load: id => id === entry ? source : null}],
  build: {write: false, assetsInlineLimit: Infinity, rollupOptions: {input: entry, output: {format:'iife'}}},
});
const dir = await mkdtemp(path.join(tmpdir(), 'cue-settings-'));
const html = path.join(dir, 'fixture.html');
await writeFile(html, `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><div id="root"></div>`);
const page = await launch({width:1440, height:855});
const {evaluate, waitFor, key} = page;
const screenshots = process.argv.includes('--screenshots');
const mount = async () => {
  await page.goto(pathToFileURL(html).href);
  for (const file of output) {
    if (file.fileName.endsWith('.css')) await evaluate('document.head.appendChild(document.createElement("style")).textContent=' + JSON.stringify(file.source) + ';void 0');
    if (file.type === 'chunk') await evaluate(file.code);
  }
  await waitFor('!!document.querySelector("main")');
  await evaluate(`window.findUI = label => [...document.querySelectorAll('button,select,input,[role=switch]')].find(el =>
    el.checkVisibility() && (el.getAttribute('aria-label') || el.textContent.trim()) === label);
    document.fonts.ready.then(() => true)`);
};
const shot = async name => {
  if (screenshots) await writeFile(path.join(dir, name + '.png'), await page.screenshot());
};
const ui = label => 'findUI(' + JSON.stringify(label) + ')';
const click = async label => {
  const node = ui(label);
  await waitFor('!!' + node);
  const {x,y,width,height} = await evaluate(`${node}.scrollIntoView({block:'nearest'}); ${node}.getBoundingClientRect().toJSON()`);
  await page.click(x+width/2, y+height/2);
};
const set = async (label, value) => {
  await evaluate(`${ui(label)}.value=${JSON.stringify(value)}; ${ui(label)}.dispatchEvent(new Event('change',{bubbles:true}))`);
};
const enterPixels = async (label, digits) => {
  await click(label + ' in pixels');
  await key('a', 4, ['selectAll']);
  // Type one digit at a time so a valid prefix can precede an invalid value.
  for (const digit of digits) await page.type(digit);
};
const noOverflow = async () => assert.deepEqual(await evaluate(`[...document.querySelectorAll('main,nav,.cue-bar,.cue-settings-scroll,.cue-setting')]
  .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)`), []);
const deletionCount = () => evaluate('calls.filter(call => call.method === "DELETE").length');
const codex = MODELS.filter(m => m.provider === 'Codex').at(-1);

try {
  await mount();
  const panel = await evaluate('document.querySelector("main").getBoundingClientRect().toJSON()');
  assert.deepEqual([panel.x,panel.y,panel.right,panel.bottom],[288,56,1440,855]);
  await noOverflow();
  const system = value => page.send('Emulation.setEmulatedMedia', {features: [{name:'prefers-color-scheme', value}]});
  const appearance = async (choice, resolved) => {
    await waitFor(`localStorage.getItem("studio.theme") === "${choice}" && document.documentElement.dataset.theme === "${resolved}"`);
    const surface = await evaluate('getComputedStyle(document.querySelector("main")).backgroundColor');
    assert.equal(surface, resolved === 'dark' ? 'rgb(20, 20, 20)' : 'rgb(255, 255, 255)');
  };
  await system('dark');
  await appearance('light', 'light');
  await shot('general');
  await click('System');
  await appearance('system', 'dark');
  await system('light');
  await appearance('system', 'light');
  await click('Light');
  await appearance('light', 'light');
  await click('Purple');
  await click('Reduce motion');
  await click('Full editor');
  await set('On launch', 'library');
  await click('Show recent videos');
  await waitFor(`saved().accent === 'purple' && saved().reduceMotion && saved().view === 'timeline' &&
    saved().startup === 'library' && !saved().showRecents`);
  await click('Dark');
  await appearance('dark', 'dark');
  const highlight = 'getComputedStyle(findUI("Dark").querySelector(".pref-art-frame")).boxShadow';
  const hovered = await evaluate(highlight);
  await page.mouse('mouseMoved', 0, 0);
  assert.equal(hovered, await evaluate(highlight), 'hover keeps the selection ring');
  await shot('dark');
  await click('Hide sidebar');
  await waitFor('!document.querySelector("nav")');
  await key('f', 4);
  await waitFor('document.activeElement === findUI("Search settings")');
  await page.type('no matches here');
  await waitFor('document.body.innerText.includes("No matching settings")');
  await key('Escape');
  await page.type('transcript');
  await key('Enter');
  await waitFor('document.body.innerText.includes("Sign in") && document.body.innerText.includes("Install")');
  assert.equal(await evaluate('document.activeElement.tagName'), 'MAIN');
  assert.equal(await evaluate('findUI("Model").value'), MODELS[0].id);
  assert.ok(await evaluate(`['Allow frame sharing','Allow transcript sharing'].every(label =>
    document.getElementById(findUI(label).getAttribute('aria-describedby'))?.textContent.includes('Each message starts with both off'))`));
  await shot('agent');
  await click('Codex');
  await set('Model', codex.id);
  assert.equal(await evaluate('!!findUI("Advice only") || document.body.innerText.includes("Edit permissions")'), false);
  await click('Allow frame sharing');
  await evaluate('findUI("Allow transcript sharing").focus()');
  await key(' ');
  await waitFor('!("policy" in saved()) && saved().allowFrames && saved().allowTranscript');
  await evaluate('providers = {Claude:"ready",Codex:"signed-out"}');
  await click('Check again');
  await waitFor('findUI("Codex").innerText.includes("Sign in with “codex login”") && !findUI("Check again").disabled');
  assert.equal(await evaluate('saved().model'), codex.id);
  await evaluate('window.pauseCheck = true');
  await click('Check again');
  await waitFor('calls.filter(call => call.url === "/api/agents").length === 3');
  await click('New videos');
  await waitFor('events.includes("aborted")');
  await set('Default canvas', 'custom');
  await enterPixels('Width', '1280');
  await enterPixels('Height', '720');
  await click('Playback');
  const size = {width: 1280, height: 720};
  assert.deepEqual(await evaluate('saved().defaultFormat'), size);
  await click('New videos');
  for (const exit of ['Escape', 'Done', 'Playback']) {
    await enterPixels('Width', '854');
    await enterPixels('Height', '8194');
    assert.ok(await evaluate('!!document.querySelector(".frame-pixels [role=alert]")'));
    assert.deepEqual(await evaluate('saved().defaultFormat'), size);
    if (exit === 'Escape') {
      await key('Escape');
      assert.deepEqual(await evaluate('[findUI("Width in pixels").value, findUI("Height in pixels").value]'), ['1280', '720']);
    } else await click(exit);
    assert.deepEqual(await evaluate('saved().defaultFormat'), size);
    if (exit === 'Playback') await click('New videos');
  }
  await enterPixels('Width', '1920');
  await key('Enter');
  assert.deepEqual(await evaluate('saved().defaultFormat'), {width: 1920, height: 720});
  await enterPixels('Width', '854');
  await enterPixels('Height', '480');
  await click('Done');
  assert.deepEqual(await evaluate('saved().defaultFormat'), {width: 854, height: 480});
  await set('Saved look','s-1');
  await click('Playback');
  await set('Playback speed','1.5');
  await click('Start muted');
  await click('Notifications');
  await click('Notify when an export finishes');
  await click('Export');
  await set('Video quality','high');
  await set('File format','mov');
  await click('Include music in exports');
  await waitFor('saved().notifications && saved().exportFormat === "mov" && saved().quality === "high" && !saved().music && saved().muted && saved().playbackRate === 1.5 && saved().defaultStyleId === "s-1"');
  await click('Shortcuts');
  await waitFor('document.body.innerText.includes("Split at the playhead")');
  await evaluate('window.badStorage = true');
  await click('Storage');
  await waitFor('!!document.querySelector("main [role=alert]")');
  assert.equal(await evaluate('!!findUI("Clear previews")'), false);
  await evaluate('window.badStorage = false');
  await click('Check again');
  await waitFor('document.body.innerText.includes("28.0 MB")');
  await click('Import a copy');
  await waitFor('events.includes("import")');
  await click('Clear previews');
  await key('Escape');
  await waitFor('!document.querySelector("dialog[open]")');
  assert.equal(await deletionCount(), 0);
  assert.equal(await evaluate('document.activeElement === findUI("Clear previews")'), true);
  await evaluate('window.busy = true');
  await click('Clear previews');
  await click('Clear now');
  await waitFor('document.body.innerText.includes("Export in progress")');
  await evaluate('window.busy = false');
  await click('Clear previews');
  await click('Clear now');
  await waitFor('document.body.innerText.includes("0 bytes") && !findUI("Clear previews")');
  assert.equal(await evaluate('document.activeElement.textContent'), '0 bytes', 'keyboard stays at the updated cache size');
  assert.equal(await deletionCount(), 2);
  assert.ok(await evaluate('calls.every(call => call.body === undefined)'));
  await click('About Cue');
  await waitFor('document.body.innerText.includes("0.9.8")');
  const before = await evaluate('saved()');
  await mount();
  assert.deepEqual(await evaluate('saved()'), before);
  await appearance('dark', 'dark');
  for (const section of ['Agent','Export']) {
    await key('f', 4);
    await page.type(section);
    await key('Enter');
    assert.equal(await evaluate('document.querySelector("h1").textContent'), section);
    if (section === 'Agent') {
      assert.equal(await evaluate('findUI("Model").value'), codex.id);
      assert.equal(await evaluate('!!findUI("Advice only")'), false);
    }
  }
  await click('General');
  await click('Replay welcome tour');
  await waitFor('events.includes("replay")');
  await page.viewport(390,640);
  await waitFor('!!findUI("Show sidebar")');
  await noOverflow();
  await shot('narrow');
  await click('Show sidebar');
  await waitFor('!!document.querySelector("dialog:modal nav")');
  await key('Escape');
  await waitFor('document.activeElement === findUI("Show sidebar")');
  await key('f', 4);
  await waitFor('document.activeElement === findUI("Search settings")');
  await page.type('playback speed');
  await key('Enter');
  await waitFor('!!findUI("Playback speed") && document.activeElement.tagName === "MAIN"');
  await key('Tab');
  assert.ok(await evaluate('document.activeElement === findUI("Playback speed")'));
  for (const section of ['Agent','New videos','Storage','Shortcuts']) {
    await click('Show sidebar');
    await click(section);
    await waitFor('!document.querySelector("dialog[open]")');
    await noOverflow();
    await shot('narrow-' + section.toLowerCase().replaceAll(' ','-'));
  }
  await click('Done');
  await waitFor('events.includes("done")');
  assert.deepEqual(page.errors, []);
  console.log('Settings fixture passed.', screenshots ? dir : '');
} finally {
  await page.close();
  if (!screenshots) await rm(dir, {recursive:true, force:true});
}
