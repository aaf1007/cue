import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {build} from 'esbuild';
import {macUpdate} from '../desktop/releases.ts';

function release(version: string, preview = false) {
  const name = `Cue-${version}-arm64.zip`;
  return {
    draft: false, prerelease: preview, tag_name: 'v' + version,
    assets: [{
      name, state: 'uploaded', size: 12345, digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: `https://github.com/aaf1007/cue/releases/download/v${version}/${name}`,
    }],
  };
}

test('the update feed only includes the highest eligible release and its GitHub digest', () => {
  const releases = [release('0.2.0', true), release('0.1.10'), release('0.1.9'), release('0.1.11', true)];
  const update = macUpdate(releases, {current: '0.1.8', channel: 'stable'});
  assert.deepEqual(update, {
    version: '0.1.10', name: 'Cue 0.1.10', size: 12345, sha256: 'a'.repeat(64),
    url: 'https://github.com/aaf1007/cue/releases/download/v0.1.10/Cue-0.1.10-arm64.zip',
  });
  assert.equal(macUpdate(releases, {current: '0.1.8', channel: 'preview'})?.version, '0.2.0');
  assert.equal(macUpdate([...releases, release('1.0.0')], {current: '0.2.0', channel: 'preview'})?.version, '1.0.0');
});

const next = release('0.1.11');
const asset = next.assets[0];
for (const [reason, candidate] of Object.entries({
  same: release('0.1.10'), rollback: release('0.1.9'), draft: {...next, draft: true},
  preview: release('0.2.0', true), malformed: release('0.2.0/x'), ambiguous: release('0.02.0'),
  missing: {...next, assets: []}, incomplete: {...next, assets: [{...asset, state: 'new'}]},
  unsignedBuild: {...next, assets: [{...asset, name: 'Cue-0.1.11-arm64-local.zip'}]},
  foreign: {...next, assets: [{...asset, browser_download_url: 'https://example.org/update.zip'}]},
  digest: {...next, assets: [{...asset, digest: 'sha256:invalid'}]},
  empty: {...next, assets: [{...asset, size: 0}]},
})) {
  test(`Mac updates skip ${reason} releases`, () => {
    assert.equal(macUpdate([candidate], {current: '0.1.10', channel: 'stable'}), undefined);
  });
}

test('a failed release lookup is different from no update', () => {
  assert.throws(() => macUpdate({message: 'rate limited'}, {current: '0.1.0', channel: 'stable'}));
});

// Use real Mac menus and Squirrel, but keep the feed, invalid ZIP and preferences local.
test('Mac update checks respect opt-out, reject a damaged download and wait for a normal quit', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64' || process.env.CUE_TEST_ELECTRON !== '1',
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cue-updates-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 3}));
  await build({entryPoints: ['desktop/updates.ts'], platform: 'node', format: 'cjs', bundle: true,
    external: ['electron'], outfile: path.join(root, 'updates.cjs')});
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'cue-updates-test', version: '0.1.10', main: 'test.cjs', cueUpdates: 'stable',
  }));
  await writeFile(path.join(root, 'test.cjs'), `
    const {app, autoUpdater, dialog, Menu, Notification, systemPreferences} = require('electron');
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const {pathToFileURL, fileURLToPath} = require('node:url');
    const {installMacUpdates} = require('./updates.cjs');
    app.setPath('userData', __dirname);
    app.whenReady().then(async () => {
      const menu = Menu.getApplicationMenu().items[0].submenu;
      const before = menu.items.length;
      installMacUpdates();
      assert.equal(menu.items.length, before);
      Object.defineProperty(app, 'isPackaged', {value: true});
      app.isInApplicationsFolder = () => true;
      let optedIn = true, checks = 0, quits = 0, answer = 0, scheduled;
      const dialogs = [];
      systemPreferences.getUserDefault = () => optedIn;
      systemPreferences.setUserDefault = (_, type, value) => { optedIn = value; };
      Notification.isSupported = () => false;
      dialog.showMessageBoxSync = options => { dialogs.push(options); return answer; };
      app.quit = () => { quits++; };
      const timeout = global.setTimeout;
      global.setTimeout = (fn, ms, ...args) => {
        if (ms !== 30000) return timeout(fn, ms, ...args);
        scheduled = fn;
        return {unref() {}};
      };
      process.env.CUE_TEST_ROOT = __dirname;
      installMacUpdates();
      assert.equal(menu.items.length, before);
      delete process.env.CUE_TEST_ROOT;
      installMacUpdates();
      global.setTimeout = timeout;
      const [, action, automatic] = menu.items;
      assert.equal(action.label, 'Check for Updates…');
      const release = ${JSON.stringify(next)};
      const file = __dirname + '/damaged.zip';
      fs.writeFileSync(file, Buffer.alloc(release.assets[0].size));
      global.fetch = async url => {
        assert.equal(url, 'https://api.github.com/repos/aaf1007/cue/releases');
        checks++;
        return Response.json([release]);
      };
      automatic.click();
      assert.equal(optedIn, false);
      scheduled();
      assert.equal(checks, 0);

      const setFeed = autoUpdater.setFeedURL.bind(autoUpdater);
      let feed, error;
      autoUpdater.setFeedURL = options => {
        feed = fileURLToPath(options.url);
        const json = JSON.parse(fs.readFileSync(feed));
        const target = json.releases[0].updateTo;
        assert.equal(target.url, release.assets[0].browser_download_url);
        target.url = pathToFileURL(file).href;
        fs.writeFileSync(feed, JSON.stringify(json));
        setFeed(options);
      };
      autoUpdater.once('error', err => { error = err; });
      action.click();
      scheduled();
      assert.equal(action.enabled, false);
      while (!action.enabled) await new Promise(done => timeout(done, 15));
      assert.match(String(error), /digest/i);
      assert.equal(dialogs.pop().type, 'warning');
      assert.equal(fs.existsSync(feed), false);
      assert.equal(checks, 1);

      automatic.click();
      autoUpdater.checkForUpdates = () => autoUpdater.emit('update-downloaded');
      scheduled();
      scheduled();
      while (!action.enabled) await new Promise(done => timeout(done, 15));
      assert.match(action.label, /0.1.11.*Ready/);
      assert.equal(dialogs.length, 0);
      assert.equal(quits, 0);
      action.click();
      assert.equal(dialogs.pop().buttons[0], 'Later');
      assert.equal(quits, 0);
      answer = 1;
      action.click();
      assert.equal(quits, 1);
      assert.equal(checks, 2);
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const electron = path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  await promisify(execFile)(electron, [root], {cwd: root, timeout: 30000, killSignal: 'SIGKILL',
    env: {PATH: '/usr/bin:/bin', TMPDIR: root, HOME: root}});
});
