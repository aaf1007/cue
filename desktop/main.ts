import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {app, BrowserWindow, dialog, protocol, session, shell, utilityProcess, type UtilityProcess} from 'electron';
import {allowPermission, desktopStorage, serverEnvironment, setupGuide} from './host.ts';
import {chooseBrowserProject, isChooserRequest, saveCopyOptions} from './import.ts';
import {editorURL, isExportURL, proxyRequest, type Backend} from './proxy.ts';
import {installMacUpdates} from './updates.ts';

function selectStorage(): ReturnType<typeof desktopStorage> {
  try {
    return desktopStorage({
      movies: app.getPath('videos'), userData: app.getPath('userData'), testRoot: process.env.CUE_TEST_ROOT,
    });
  } catch (error) {
    if (process.env.CUE_TEST_ROOT === undefined) throw error;
    console.error(error);
    process.exit(1);
  }
}

const storage = selectStorage();
mkdirSync(storage.userData, {recursive: true});
app.setPath('userData', storage.userData);
app.setPath('sessionData', storage.userData);

app.enableSandbox();
protocol.registerSchemesAsPrivileged([{
  scheme: 'cue', privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true},
}]);

let editor: BrowserWindow | undefined;
let worker: UtilityProcess | undefined;
let backend: Backend | undefined;
let activeExports = 0;
let importing = false;
let quitting = false;
let stopping = false;

function reportError(message: string): void {
  if (process.env.CUE_TEST_ROOT) console.error(message);
  else dialog.showErrorBox('Cue', message);
}

function allowClose(window: BrowserWindow): boolean {
  if (importing) {
    return dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: ['Keep importing', 'Leave anyway'], defaultId: 0, cancelId: 0,
      message: activeExports ? 'An import and exports are still running.' : 'A project import is still running.',
      detail: 'Quitting stops unfinished work. The original project is safe. Keep Cue open to finish the copy.',
    }) === 1;
  }
  if (!activeExports) return true;
  return dialog.showMessageBoxSync(window, {
    type: 'warning', buttons: ['Keep exporting', 'Leave anyway'], defaultId: 0, cancelId: 0,
    message: activeExports === 1 ? 'An export is still running.' : `${activeExports} exports are still running.`,
    detail: 'Quitting Cue will stop unfinished exports. Keep Cue open until they finish.',
  }) === 1;
}

function openWindow(url: string): BrowserWindow {
  const editing = url === editorURL;
  const window = new BrowserWindow({
    title: 'Cue', width: editing ? 1440 : 720, height: 920, show: false,
    // Center the native 14-point controls in the editor's 56-point header (shell.css).
    ...(editing && process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset', trafficLightPosition: {x: 16, y: 21},
    } : {}),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
    },
  });
  const contents = window.webContents;
  contents.on('will-frame-navigate', event => {
    // Recovery may reload the current document. Never let it become a different page or frame.
    if (!event.isMainFrame || event.url !== url) event.preventDefault();
  });
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(({url}) => {
    const guide = editing && setupGuide(url);
    if (guide) void shell.openExternal(guide).catch(() => {
      if (!window.isDestroyed()) dialog.showErrorBox('Couldn’t open the guide', 'Open this address in a browser.\n' + guide);
    });
    // Export links get a sandboxed player with no opener or page-supplied options.
    if (editing && isExportURL(url)) openWindow(editorURL + 'play?src=' + encodeURIComponent(url));
    return {action: 'deny'};
  });
  window.on('close', event => {
    if (quitting || (!editing && BrowserWindow.getAllWindows().length > 1)) return;
    if (!allowClose(window)) event.preventDefault();
  });
  contents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: ['Keep editing', 'Leave anyway'], defaultId: 0, cancelId: 0,
      message: 'Some changes may not be saved.', detail: 'Leaving now could discard your latest changes.',
    });
    if (choice === 1) event.preventDefault();
    else quitting = false;
  });
  window.once('ready-to-show', () => window.show());
  void window.loadURL(url).catch(() => {
    if (window.isDestroyed() || stopping) return;
    reportError(editing ? 'Could not load the editor. Reopen Cue to try again.' : 'Could not open this export.');
    window.destroy();
  });
  return window;
}

function showEditor(): void {
  if (quitting || stopping || !backend) return;
  if (!editor) {
    editor = openWindow(editorURL);
    editor.on('closed', () => { editor = undefined; });
    return;
  }
  if (editor.isMinimized()) editor.restore();
  editor.focus();
}

function launch(): void {
  const imports = [editorURL + 'api/desktop/import', editorURL + 'api/desktop/skills/folder'];
  session.defaultSession.webRequest.onBeforeRequest({urls:imports.flatMap(url => [url, url + '?*'])}, (details, callback) => {
    const contents = editor?.webContents;
    // A same-origin subframe can be attributed to the top frame. The editor never embeds frames.
    callback({cancel: !imports.includes(details.url) || details.method !== 'POST' || details.initiatorOrigin !== 'cue://app' ||
      !contents || contents.isDestroyed() || details.webContents !== contents || contents.getURL() !== editorURL ||
      details.frame !== contents.mainFrame || contents.mainFrame.frames.length !== 0});
  });
  session.defaultSession.on('will-download', (event, item, contents) => {
    const options = saveCopyOptions(item.getFilename());
    if (!options) return;
    if (!editor || contents !== editor.webContents || contents.isDestroyed() || contents.getURL() !== editorURL) {
      return event.preventDefault();
    }
    // Leave the save path unset so Electron presents the native save panel.
    item.setSaveDialogOptions(options);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    contents === editor?.webContents && (origin === 'cue://app' || origin === editorURL) &&
    allowPermission({permission, url: details.requestingUrl, isMainFrame: details.isMainFrame,
      mediaTypes: details.mediaType ? [details.mediaType] : []}));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === editor?.webContents && allowPermission({
      permission, url: details.requestingUrl, isMainFrame: details.isMainFrame,
      mediaTypes: 'mediaTypes' in details ? details.mediaTypes : undefined,
    }));
  });
  protocol.handle('cue', request => backend ? proxyRequest(request, backend) : new Response(null, {status: 503}));

  const root = app.getAppPath();
  const child = utilityProcess.fork(path.join(root, 'server/index.mjs'), [], {
    cwd: root, serviceName: 'Cue editor server', env: serverEnvironment({root, storage, env: process.env}),
  });
  worker = child;
  const timeout = setTimeout(() => child.kill(), 30000);
  let choosing = false;
  child.on('message', (ready: unknown) => {
    if (isChooserRequest(ready)) {
      const owner = editor;
      if (!owner || choosing || stopping || quitting || !backend) {
        if (!stopping) child.postMessage({type:'browser-project', id:ready.id});
        return;
      }
      choosing = true;
      const contents = owner.webContents;
      let navigated = false;
      const invalidate = (): void => { navigated = true; };
      contents.once('did-start-navigation', invalidate);
      const current = (): boolean => !navigated && !stopping && !quitting && worker === child &&
        editor === owner && !owner.isDestroyed() && !contents.isDestroyed() && contents.getURL() === editorURL;
      void chooseBrowserProject(ready.id, () => dialog.showOpenDialog(owner, {
        ...(ready.type === 'choose-skill-folder' ? {
          title:'Review an editing skill', buttonLabel:'Review',
          message:'Choose a folder containing SKILL.md. Review the instructions before installing.',
        } : {
          title:'Import Browser Project', buttonLabel:'Import Copy',
          message:'Choose the project folder containing edit.json. Cue will copy and verify it.',
        }),
        properties:['openDirectory', 'noResolveAliases', 'dontAddToRecent'],
      }), current).then(reply => {
        choosing = false;
        contents.off('did-start-navigation', invalidate);
        if (!stopping && worker === child) child.postMessage(reply);
      });
      return;
    }
    if (!ready || typeof ready !== 'object') return;
    if ('importing' in ready && typeof ready.importing === 'boolean') {
      importing = ready.importing;
      return;
    }
    if ('activeExports' in ready) {
      if (typeof ready.activeExports === 'number') activeExports = ready.activeExports;
      return;
    }
    if (backend || !('port' in ready) || typeof ready.port !== 'number' ||
        !('token' in ready) || typeof ready.token !== 'string') return;
    clearTimeout(timeout);
    if (stopping) return;
    backend = {port:ready.port, token:ready.token};
    showEditor();
    installMacUpdates();
  });
  child.once('exit', () => {
    clearTimeout(timeout);
    worker = undefined;
    backend = undefined;
    activeExports = 0;
    importing = false;
    if (stopping) return app.quit();
    reportError('The project server stopped. Reopen Cue to continue editing.');
    if (!editor) app.quit();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('activate', showEditor);
  app.on('second-instance', showEditor);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    const window = editor ?? BrowserWindow.getAllWindows()[0];
    if (window && !allowClose(window)) return event.preventDefault();
    quitting = true;
  });
  // Wait until every window has accepted closing. A cancelled beforeunload must keep its server.
  app.on('will-quit', event => {
    if (!worker) return;
    event.preventDefault();
    if (stopping) return;
    stopping = true;
    session.defaultSession.flushStorageData();
    worker.postMessage('shutdown');
    setTimeout(() => worker?.kill(), 2500).unref();
  });
  void app.whenReady().then(launch).catch(() => {
    reportError('Cue could not start. Check the installation and reopen Cue.');
    app.quit();
  });
}
