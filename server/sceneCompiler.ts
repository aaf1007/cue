import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import {SceneError, sceneAssets, validateScene, type MotionScene} from '../shared/scene.ts';

type Options = {signal?: AbortSignal; timeoutMs?: number; assets?: readonly string[]};
const packaged = process.env.CUE_PREBUILT_TOOLS === '1';
const workers = {
  scene: fileURLToPath(new URL(packaged ? './sceneWorker.mjs' : './sceneWorker.ts', import.meta.url)),
  engine: fileURLToPath(new URL(packaged ? './engineWorker.cjs' : './engineWorker.ts', import.meta.url)),
};

// A batch can contain many shots. Bound the combined heap as well as each job.
const queue = new Set<() => void>();
let active = 0;

async function reserve(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (active < 3) {
    active++;
    return;
  }
  if (queue.size >= 64) throw new SceneError('Too many scene requests. Try a smaller batch.');
  return new Promise((resolve, reject) => {
    const start = () => {
      queue.delete(start);
      signal?.removeEventListener('abort', cancel);
      resolve();
    };
    const cancel = () => {
      queue.delete(start);
      reject(signal?.reason);
    };
    queue.add(start);
    signal?.addEventListener('abort', cancel, {once: true});
  });
}

function run(kind: keyof typeof workers, source: string, {signal, timeoutMs = 6000}: Options): Promise<string> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // The packaged worker is self-contained. In development the interpreter
    // needs its own packages, never the project or the user's home.
    const reads = kind === 'engine' && !packaged ? ['quickjs-emscripten-core', '@jitl/quickjs-ffi-types', '@jitl/quickjs-singlefile-cjs-release-sync']
      .map(name => '--allow-fs-read=' + fileURLToPath(new URL('../node_modules/' + name, import.meta.url))) : [];
    const child = execFile(process.execPath, [
      '--permission', '--preserve-symlinks-main', '--disable-proto=throw', '--disallow-code-generation-from-strings',
      '--max-old-space-size=64', '--max-semi-space-size=4', ...reads, workers[kind],
    ], {
      cwd: '/', env: {ELECTRON_RUN_AS_NODE: '1'}, encoding: 'utf8', maxBuffer: 1024 * 1024,
      timeout: Math.max(1, Math.min(10000, Math.floor(timeoutMs) || 1)), killSignal: 'SIGKILL', signal,
    }, (error, stdout, stderr) => {
      if (signal?.aborted) reject(signal.reason);
      else if (!error) resolve(stdout);
      else if (error.killed) reject(new SceneError('Compilation timed out.'));
      else if (error.code === 1 && stderr && !stderr.includes('\n')) reject(new SceneError(stderr.slice(0, 180)));
      else reject(new SceneError('Compilation failed or exceeded its resource limits.'));
    });
    // Killing a worker during cancellation can close its pipe before the write.
    child.stdin?.on('error', () => child.kill('SIGKILL'));
    child.stdin?.end(source);
  });
}

export async function runGraphicsWorker(kind: keyof typeof workers, source: string, options: Options): Promise<string> {
  if (Buffer.byteLength(source) > 256 * 1024) throw new SceneError('Graphics input exceeds 256 KiB.');
  await reserve(options.signal);
  try {
    const result = await run(kind, source, options);
    options.signal?.throwIfAborted();
    return result;
  } finally {
    const next = queue.values().next().value;
    if (next) next();
    else active--;
  }
}

function readProgram(program: unknown): string {
  // JSON.stringify calls getters and toJSON before its replacer runs. Check
  // programmatic callers too, even though the usual input came from JSON.
  let remaining = 65536;
  function check(value: unknown, depth: number): void {
    remaining -= typeof value === 'string' ? value.length + 2 : 1;
    if (depth > 24 || remaining < 0) throw new SceneError('Use a JSON scene program up to 64 KiB.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
    if (typeof value !== 'object' || types.isProxy(value) ||
        Object.getPrototypeOf(value) !== (Array.isArray(value) ? Array.prototype : Object.prototype)) {
      throw new SceneError('Use plain JSON data with finite numbers.');
    }
    if (Array.isArray(value) && value.length > remaining) throw new SceneError('Too many program entries.');
    for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (Array.isArray(value) && key === 'length') continue;
      if (!('value' in property) || !property.enumerable) throw new SceneError('Use plain JSON data without getters.');
      remaining -= key.length;
      check(property.value, depth + 1);
    }
  }
  if (typeof program !== 'string') check(program, 0);
  const source = typeof program === 'string' ? program : JSON.stringify(program);
  if (!source || Buffer.byteLength(source) > 65536) throw new SceneError('Use a JSON scene program up to 64 KiB.');
  return source;
}

export async function compileScene(program: unknown, options: Options = {}): Promise<MotionScene> {
  const source = readProgram(program);
  const id = typeof program === 'object' && program && 'id' in program ? program.id : undefined;
  try {
    const compiled = await runGraphicsWorker('scene', source, options);
    const scene = validateScene({...JSON.parse(compiled), source});
    const assets = new Set(options.assets);
    for (const asset of sceneAssets(scene)) if (!assets.has(asset)) throw new SceneError(`Missing or unapproved picture "${asset}".`);
    return scene;
  } catch (error) {
    if (error instanceof SceneError && typeof id === 'string' && !error.message.startsWith('Scene "')) {
      throw new SceneError(`Scene "${id.slice(0, 96)}": ${error.message}`);
    }
    throw error;
  }
}
