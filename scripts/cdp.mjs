// A small Chrome DevTools Protocol driver for the test scripts. Each launch gets its own headless
// Chrome, debug port and throwaway profile, so it never touches a Chrome you have open.
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

export const CHROME = process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Every call to Chrome, and every page load, has a time limit, so a page that stops answering fails
// the check waiting on it instead of hanging the whole run. No call a check makes takes near this long.
export const CALL_LIMIT = 60000;
export class Unanswered extends Error {}
const within = (promise, ms, what) => {
  let timer;
  const limit = new Promise((_, reject) => (timer = setTimeout(() => reject(new Unanswered(what)), ms)));
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

// autoplay: a page plays sound without a click first. Off, it needs one, as in a Chrome of your own.
export async function launch({width = 1440, height = 900, autoplay = true, args = [], executable = CHROME} = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), 'studio-cdp-'));
  // Port 0: Chrome picks a free port and writes it to DevToolsActivePort in the profile.
  const proc = spawn(executable, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars',
    '--disable-component-update', '--disable-background-networking', '--disable-sync',
    ...(autoplay ? ['--autoplay-policy=no-user-gesture-required'] : []), '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--window-size=${width},${height}`, ...args,
    'about:blank',
  ], {stdio: 'ignore'});
  // Stops Chrome and removes its profile, both done before it resolves, so a script that exits right
  // after leaves nothing behind. Also for a Chrome that never came up.
  const exited = new Promise((r) => (proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once('exit', r)));
  // A script stopped by a signal (its runner was stopped, say) stops its Chrome and removes the profile
  // too, instead of leaving them behind.
  // An assertion failure or process.exit() must also clean up every browser
  // owned by this test, including when two tabs use separate profiles.
  const onExit = () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    try { rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {}
  };
  const onSignal = (sig) => process.exit(sig === 'SIGINT' ? 130 : 143);
  process.once('exit', onExit);
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  const discard = async () => {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    proc.kill();
    if (!(await Promise.race([exited.then(() => true), sleep(5000)]))) {
      proc.kill('SIGKILL');
      await Promise.race([exited, sleep(2000)]);
    }
    rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    process.off('exit', onExit);
  };
  // Coming up has the same time limit as a call: a Chrome whose DevTools port or socket never answers
  // fails the launch (and is stopped) instead of hanging it.
  const t0 = Date.now();
  let page;
  while (!page && Date.now() - t0 < CALL_LIMIT) {
    try {
      const port = Number(readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      if (port > 0) page = (await (await fetch(`http://127.0.0.1:${port}/json`, {signal: AbortSignal.timeout(5000)})).json()).find((t) => t.type === 'page');
    } catch {}
    if (!page) await sleep(100);
  }
  if (!page) {
    await discard();
    throw new Error(`Chrome did not start within ${CALL_LIMIT / 1000} s`);
  }
  return connectPage({page, proc, discard, width, height});
}

// The packaged app creates its own window. Reuse the same input and observation methods there.
export async function connectPage({page, proc, discard, width, height}) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  await within(opened, CALL_LIMIT, `its DevTools socket did not open within ${CALL_LIMIT / 1000} s`).catch(async (e) => {
    try {
      ws.close();
    } catch {}
    await discard();
    throw new Error(`could not connect to Chrome: ${e?.message || e}`);
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      const p = pending.get(d.id);
      pending.delete(d.id);
      if (d.error) p.reject(new Error(`${p.method}: ${d.error.message}`));
      else p.resolve(d.result);
    } else if (d.method) {
      for (const fn of listeners.get(d.method) ?? []) fn(d.params);
    }
  });
  // A call fails when Chrome hasn't answered it within CALL_LIMIT, or at once when the connection is gone.
  const send = (method, params = {}) => {
    const i = ++id;
    const answer = new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return reject(new Unanswered(`Chrome's connection is closed (${method})`));
      pending.set(i, {resolve, reject, method});
      ws.send(JSON.stringify({id: i, method, params}));
    });
    const what = method === 'Runtime.evaluate' ? `${method} of ${String(params.expression).slice(0, 100)}` : method;
    return within(answer, CALL_LIMIT, `Chrome did not answer ${what} within ${CALL_LIMIT / 1000} s`).finally(() => pending.delete(i));
  };
  ws.addEventListener('close', () => {
    for (const p of pending.values()) p.reject(new Unanswered(`Chrome's connection closed during ${p.method}`));
    pending.clear();
  });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => listeners.get(method).delete(fn);
  };
  const errors = [];
  on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
  on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
  });
  // Dialogs (a "Leave site?" from beforeunload, an alert) are accepted at once, so they never hang a
  // navigation, and recorded for the checks that expect one.
  const dialogs = [];
  on('Page.javascriptDialogOpening', (p) => {
    dialogs.push(p);
    send('Page.handleJavaScriptDialog', {accept: true}).catch(() => {});
  });
  await send('Page.enable');
  await send('Runtime.enable');

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n  in: ${expression.slice(0, 200)}`);
    return r.result.value;
  };
  const waitFor = async (expression, {timeout = 15000, interval = 50, what = expression} = {}) => {
    const t0 = Date.now();
    for (;;) {
      // An evaluation that fails (the page is between loads) is a "not yet"; a page that doesn't answer
      // at all is not, and goes up as Unanswered, so ui-check starts a new Chrome.
      const v = await evaluate(expression).catch((e) => {
        if (e instanceof Unanswered) throw e;
      });
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
      await sleep(interval);
    }
  };
  const viewport = (w, h) => send('Emulation.setDeviceMetricsOverride', {width: w, height: h, deviceScaleFactor: 1, mobile: false});
  if (width && height) await viewport(width, height);
  const goto = async (url) => {
    let off;
    const loaded = new Promise((r) => {
      off = on('Page.loadEventFired', () => {
        off();
        r();
      });
    });
    try {
      await send('Page.navigate', {url});
      await within(loaded, CALL_LIMIT, `${url.slice(0, 100)} did not finish loading within ${CALL_LIMIT / 1000} s`);
    } finally {
      off();
    }
  };
  const screenshot = async (clip) => {
    const r = await send('Page.captureScreenshot', {format: 'png', ...(clip ? {clip: {...clip, scale: 1}, captureBeyondViewport: true} : {})});
    return Buffer.from(r.data, 'base64');
  };

  // Input, in CSS pixels of the page. `buttons` is which buttons are down (left 1, right 2, middle 4), so a
  // right press is a pointerdown of its own, not a second button joining the left one.
  const MASK = {left: 1, right: 2, middle: 4};
  let buttons = 0;
  const mouse = async (type, x, y, {button = 'left', clickCount = 1, modifiers = 0} = {}) => {
    if (type === 'mousePressed') buttons |= MASK[button] ?? 0;
    if (type === 'mouseReleased') buttons &= ~(MASK[button] ?? 0);
    await send('Input.dispatchMouseEvent', {type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : button, buttons, clickCount, modifiers});
  };
  const click = async (x, y, opts = {}) => {
    await mouse('mouseMoved', x, y, opts);
    await mouse('mousePressed', x, y, opts);
    await mouse('mouseReleased', x, y, opts);
  };
  const dblclick = async (x, y, opts = {}) => {
    await click(x, y, opts);
    await mouse('mousePressed', x, y, {...opts, clickCount: 2});
    await mouse('mouseReleased', x, y, {...opts, clickCount: 2});
  };
  const drag = async (x0, y0, x1, y1, {steps = 12, modifiers = 0, holdMs = 0} = {}) => {
    await mouse('mouseMoved', x0, y0, {modifiers});
    await mouse('mousePressed', x0, y0, {modifiers});
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, {modifiers});
      await sleep(16);
    }
    if (holdMs) await sleep(holdMs);
    await mouse('mouseReleased', x1, y1, {modifiers});
  };
  // modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift
  const KEYS = {
    Enter: {code: 'Enter', keyCode: 13, text: '\r'}, Escape: {code: 'Escape', keyCode: 27}, Backspace: {code: 'Backspace', keyCode: 8},
    Delete: {code: 'Delete', keyCode: 46}, ' ': {code: 'Space', keyCode: 32, text: ' '}, ArrowLeft: {code: 'ArrowLeft', keyCode: 37},
    ArrowRight: {code: 'ArrowRight', keyCode: 39}, ArrowUp: {code: 'ArrowUp', keyCode: 38}, ArrowDown: {code: 'ArrowDown', keyCode: 40},
    Home: {code: 'Home', keyCode: 36}, End: {code: 'End', keyCode: 35},
    Tab: {code: 'Tab', keyCode: 9}, Shift: {code: 'ShiftLeft', keyCode: 16}, Alt: {code: 'AltLeft', keyCode: 18}, Meta: {code: 'MetaLeft', keyCode: 91},
    '.': {code: 'Period', keyCode: 190, text: '.'}, '-': {code: 'Minus', keyCode: 189, text: '-'},
  };
  // commands: editing commands the key triggers on a real Mac (e.g. ['selectAll'] for ⌘A), which a
  // synthetic key event doesn't run by itself.
  const key = async (k, modifiers = 0, commands) => {
    const def = KEYS[k] ?? {code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : k, keyCode: k.toUpperCase().charCodeAt(0), text: k};
    const text = modifiers & (2 | 4) ? undefined : def.text;
    await send('Input.dispatchKeyEvent', {type: text ? 'keyDown' : 'rawKeyDown', key: k, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers, text, ...(commands ? {commands} : {})});
    await send('Input.dispatchKeyEvent', {type: 'keyUp', key: k, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers});
  };
  const type = (text) => send('Input.insertText', {text});

  const close = async () => {
    try {
      ws.close();
    } catch {}
    await discard();
  };
  return {send, on, evaluate, waitFor, viewport, goto, screenshot, mouse, click, dblclick, drag, key, type, close, errors, dialogs, proc};
}
