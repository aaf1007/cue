// Run the same offscreen inspector as Motion studio, with the study's pinned
// browser. Neither the project nor the supplied pictures are written to disk.
import {spawn} from 'node:child_process';
import {accessSync, constants, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Readable, Writable} from 'node:stream';
import {build} from 'esbuild';
import type {MotionReview, MotionTargets} from '../shared/motionReview.ts';
import type {EditDoc} from '../shared/types.ts';
import {studyBrowser} from './motionStudyRender.ts';

export type CueEvalOptions = {
  edit: EditDoc;
  targets: MotionTargets;
  pictures: Record<string, string>;
  signal?: AbortSignal;
  browserExecutable?: string;
};
export type CueEvalReview = MotionReview & {passes: number; warnings: string[]};

const root = path.resolve(import.meta.dirname, '..');
const entry = `
  import {inspectMotion} from './src/desktop/inspectMotion.tsx';
  import {FONT_NAMES} from './shared/types.ts';
  window.reviewCue = async ({edit, targets, pictures}) => {
    await document.fonts.ready;
    const fonts = [...document.fonts];
    const loaded = new Set(fonts.map(face => face.family.replace(/^"|"$/g, '')));
    if (fonts.some(face => face.status !== 'loaded') || FONT_NAMES.some(name => name !== 'System' && !loaded.has(name))) {
      throw new Error('Cue review could not load all bundled fonts.');
    }
    const review = await inspectMotion({edit, targets, urls: pictures, signal: new AbortController().signal});
    return {...review, warnings: review.unresolved};
  };
`;

// Observe calls at the existing measurement seam. Each pass visits the same
// first scene and frame, even if its proposed correction is later rolled back.
const instrument = `
  import {reviewMotion as review} from './shared/motionReview.ts';
  export async function reviewMotion(options) {
    let first, passes = 0;
    const result = await review({...options, measure(sample) {
      first ??= sample;
      if (sample.frame === first.frame && sample.scene.id === first.scene.id) passes++;
      return options.measure(sample);
    }});
    return {...result, passes};
  }
`;

async function inspectorBundle(): Promise<string> {
  const result = await build({
    stdin: {contents: entry, resolveDir: root},
    absWorkingDir: root, write: false, bundle: true, minify: true, jsx: 'automatic',
    define: {'process.env.NODE_ENV': '"production"'},
    loader: {'.woff2': 'dataurl'},
    plugins: [{name: 'offline-review', setup(builder) {
      builder.onResolve({filter: /\/shared\/motionReview\.ts$/}, args =>
        path.basename(args.importer) === 'inspectMotion.tsx' ? {path: 'instrument', namespace: 'pass-count'} : undefined);
      builder.onLoad({filter: /.*/, namespace: 'pass-count'}, () => ({contents: instrument, resolveDir: root}));
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, ({path: file}) => ({
        // Resolve the same local URLs that Vite and the composition bundler
        // emit, while retaining the real family, weight and unicode descriptors.
        contents: readFileSync(file, 'utf8').replace(
          /new URL\('(@fontsource[^']+\.woff2)', import\.meta\.url\)/g, "new URL(require('$1'))"),
        loader: 'ts',
      }));
    }}],
  });
  return result.outputFiles[0].text;
}

type Response = {
  id: number;
  error?: {message: string};
  result: {
    targetId?: string;
    sessionId?: string;
    exceptionDetails?: {text?: string; exception?: {description?: string}};
    result?: {objectId?: string; value?: CueEvalReview};
  };
};

// CDP over anonymous pipes works with a caller-supplied executable and exposes
// no debugging socket or HTTP endpoint. Only one request is outstanding.
async function* responses(output: Readable): AsyncGenerator<Response> {
  let buffer = '';
  for await (const chunk of output.setEncoding('utf8')) {
    buffer += chunk;
    if (buffer.length > 16 * 1024 * 1024) throw new Error('Cue review returned an oversized result.');
    let end: number;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const data = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (data) yield JSON.parse(data);
    }
  }
}

async function inspect(input: Writable, output: Readable, script: string, payload: Pick<CueEvalOptions, 'edit' | 'targets' | 'pictures'>): Promise<CueEvalReview> {
  const replies = responses(output);
  let id = 0;
  let sessionId: string | undefined;
  async function send(method: string, params: Record<string, unknown>) {
    input.write(JSON.stringify({id: ++id, method, params, sessionId}) + '\0');
    while (true) {
      const reply = await replies.next();
      if (reply.done) throw new Error('The local review browser closed before completing the inspection.');
      if (reply.value.id !== id) continue;
      const {result, error} = reply.value;
      if (error) throw new Error(`The browser rejected ${method}. ${error.message}`);
      const exception = result.exceptionDetails;
      if (exception) throw new Error(exception.exception?.description?.split('\n')[0] ?? exception.text ?? 'Cue inspection failed.');
      return result;
    }
  }
  const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
  sessionId = (await send('Target.attachToTarget', {targetId, flatten: true})).sessionId;
  await send('Network.enable', {});
  await send('Network.emulateNetworkConditions', {offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0});
  await send('Network.setBlockedURLs', {urls: ['http://*', 'https://*', 'file://*', 'ws://*', 'wss://*']});
  const runtime = await send('Runtime.evaluate', {expression: script + '\n;window.reviewCue'});
  const objectId = runtime.result?.objectId;
  if (!objectId) throw new Error('The Cue inspector did not start.');
  // Pass all study data as a value. No user input enters the script.
  const execution = await send('Runtime.callFunctionOn', {
    objectId, functionDeclaration: 'function(data) { return this(data); }',
    arguments: [{value: payload}], awaitPromise: true, returnByValue: true,
  });
  const result = execution.result?.value;
  if (!result?.after || !Number.isInteger(result.passes)) throw new Error('Cue did not return a measured review.');
  return result;
}

export async function reviewCueEval({edit, targets, pictures, signal, browserExecutable}: CueEvalOptions): Promise<CueEvalReview> {
  const limit = AbortSignal.timeout(45000);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  stop.throwIfAborted();
  for (const url of Object.values(pictures)) {
    if (typeof url !== 'string' || !/^data:image\/(?:png|jpe?g|webp|avif|gif|svg\+xml)(?:;[^,]*)?,/i.test(url)) {
      throw new Error('Cue evaluation accepts only inline image data.');
    }
  }
  const executable = path.resolve(browserExecutable ?? studyBrowser());
  accessSync(executable, constants.X_OK);
  const script = await inspectorBundle();
  stop.throwIfAborted();
  const profile = mkdtempSync(path.join(tmpdir(), 'cue-eval-review-'));
  try {
    const chrome = spawn(executable, [
      '--headless', '--remote-debugging-pipe', '--user-data-dir=' + profile, '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--disable-extensions', '--no-first-run', '--no-default-browser-check',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--mute-audio', '--force-device-scale-factor=1', '--lang=en-US',
      '--window-size=1920,1080', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank',
    ], {
      cwd: profile, env: {HOME: profile, TMPDIR: profile, LANG: 'en_US.UTF-8'},
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    const closed = new Promise<void>(resolve => chrome.once('close', () => resolve()));
    let startupError: Error | undefined;
    chrome.once('error', error => {startupError = error;});
    const terminate = () => {
      if (!chrome.pid) return;
      try {
        if (process.platform === 'win32') chrome.kill('SIGKILL');
        else process.kill(-chrome.pid, 'SIGKILL');
      } catch { /* Already stopped. */ }
    };
    const input = chrome.stdio[3] as Writable;
    const output = chrome.stdio[4] as Readable;
    input.on('error', terminate);
    stop.addEventListener('abort', terminate, {once: true});
    process.once('exit', terminate);
    try {
      const result = await inspect(input, output, script, {edit, targets, pictures});
      stop.throwIfAborted();
      return result;
    } catch (error) {
      stop.throwIfAborted();
      throw startupError ?? error;
    } finally {
      stop.removeEventListener('abort', terminate);
      process.off('exit', terminate);
      terminate();
      await closed;
    }
  } finally {
    rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 80});
  }
}
