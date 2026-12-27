import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {app, autoUpdater, dialog, Menu, MenuItem, Notification, systemPreferences} from 'electron';
import {macUpdate, type MacUpdate, type UpdateChannel} from './releases.ts';

const preference = 'CueAutomaticUpdates';
const checkLabel = 'Check for Updates…';

// Give Squirrel a private, single-release feed. Only the validated ZIP URL, size
// and digest cross into the native downloader, which also checks the app signature.
async function download(update: MacUpdate): Promise<void> {
  const folder = mkdtempSync(path.join(app.getPath('temp'), 'cue-update-'));
  const file = path.join(folder, 'releases.json');
  const cleanup = (): void => {
    try { rmSync(folder, {force: true, recursive: true}); } catch { /* Temporary metadata only. */ }
  };
  app.once('quit', cleanup);
  let unsubscribe: (() => void) | undefined;
  try {
    writeFileSync(file, JSON.stringify({
      currentRelease: update.version, releases: [{version: update.version, updateTo: update}],
    }));
    await new Promise<void>((resolve, reject) => {
      const downloaded = (): void => resolve();
      const unavailable = (): void => reject(new Error('The selected release is unavailable.'));
      autoUpdater.on('error', reject);
      autoUpdater.once('update-downloaded', downloaded);
      autoUpdater.once('update-not-available', unavailable);
      unsubscribe = () => {
        autoUpdater.off('error', reject);
        autoUpdater.off('update-downloaded', downloaded);
        autoUpdater.off('update-not-available', unavailable);
      };
      autoUpdater.setFeedURL({url: pathToFileURL(file).href, serverType: 'json'});
      autoUpdater.checkForUpdates();
    });
  } finally {
    unsubscribe?.();
    app.off('quit', cleanup);
    cleanup();
  }
}

export function installMacUpdates(): void {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !app.isPackaged ||
      process.env.CUE_TEST_ROOT !== undefined || process.env.DISABLE_UPDATE_CHECK !== undefined) return;
  const {cueUpdates} = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
  // Only the Developer ID release step opts a bundle into an update channel.
  if (cueUpdates !== 'stable' && cueUpdates !== 'preview') return;
  addUpdateMenu(cueUpdates);
}

function addUpdateMenu(channel: UpdateChannel): void {
  const menu = Menu.getApplicationMenu();
  const cue = menu?.items[0]?.submenu;
  if (!menu || !cue) return;

  const installed = app.isInApplicationsFolder();
  const current = app.getVersion();
  let ready: MacUpdate | undefined;
  systemPreferences.registerDefaults({[preference]: true});
  const automatic = new MenuItem({
    type: 'checkbox', label: 'Automatically Download Updates', enabled: installed,
    checked: installed && systemPreferences.getUserDefault(preference, 'boolean'),
    click: item => systemPreferences.setUserDefault(preference, 'boolean', item.checked),
  });
  const action = new MenuItem({label: checkLabel, click: () => void check('manual')});
  cue.insert(1, action);
  cue.insert(2, automatic);
  Menu.setApplicationMenu(menu);

  function showReady(update: MacUpdate): void {
    const choice = dialog.showMessageBoxSync({
      message: update.name + ' is ready to install.',
      detail: 'The update installs when you quit Cue. Reopen Cue to use the new version.',
      buttons: ['Later', 'Quit Cue'], defaultId: 0, cancelId: 0,
    });
    // Take the normal quit path so imports, exports and unsaved edits can veto it.
    if (choice === 1) app.quit();
  }

  async function check(trigger: 'manual' | 'automatic'): Promise<void> {
    const manual = trigger === 'manual';
    if (!action.enabled || (!manual && (!automatic.checked || ready))) return;
    if (!installed) {
      dialog.showMessageBoxSync({message: 'Move Cue to Applications and reopen it to receive updates.'});
      return;
    }
    if (ready) return showReady(ready);
    action.enabled = false;
    action.label = 'Checking for Updates…';
    try {
      const response = await fetch('https://api.github.com/repos/aaf1007/cue/releases', {
        headers: {'User-Agent': 'Cue-Mac', Accept: 'application/vnd.github+json'},
        redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Could not load Cue releases.');
      const update = macUpdate(await response.json(), {current, channel});
      if (!manual && !automatic.checked) return;
      if (!update) {
        if (manual) dialog.showMessageBoxSync({message: 'No updates available.', detail: 'You’re using Cue ' + current + '.'});
        return;
      }
      action.label = 'Downloading ' + update.name + '…';
      await download(update);
      ready = update;
    } catch {
      if (manual) dialog.showMessageBoxSync({
        type: 'warning', message: 'Cue couldn’t check for or download an update.',
        detail: 'Check your connection and try again later. You can keep editing.',
      });
    } finally {
      action.enabled = true;
      action.label = ready ? ready.name + ' Ready to Install…' : checkLabel;
    }
    if (!ready) return;
    if (manual) showReady(ready);
    else if (Notification.isSupported()) {
      new Notification({title: ready.name + ' downloaded', body: 'The update installs when you quit Cue.', silent: true}).show();
    }
  }

  setTimeout(() => void check('automatic'), 30000).unref();
  setInterval(() => void check('automatic'), 6 * 60 * 60 * 1000).unref();
}
