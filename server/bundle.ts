// The Remotion bundle of a Studio folder's composition, kept in the temp folder and reused while the
// code it's built from (the top level of remotion/ and shared/, and the installed renderer and fonts)
// is unchanged. Remotion's bundle() otherwise makes a new ~45 MB folder on every call and never
// removes it. Used by renders, still.ts and the check scripts.
import crypto from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';

const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const IDLE = 60 * 60 * 1000; // an older bundle not used for this long is removed

// What the bundle is built from: each file's name and change time, and the version of each package
// that draws the frames. After an npm update of Remotion or React the bundle is built again; otherwise
// renders would keep the old code while the editor's Player (through Vite) runs the new.
function codeKey(studioDir: string): string {
  const parts: string[] = [];
  for (const dir of ['remotion', 'shared']) {
    for (const f of fs.readdirSync(path.join(studioDir, dir)).sort()) {
      parts.push(`${dir}/${f}:${fs.statSync(path.join(studioDir, dir, f)).mtimeMs}`);
    }
  }
  const modules = path.join(studioDir, 'node_modules');
  const scoped: string[] = [];
  for (const scope of ['@remotion', '@fontsource', '@fontsource-variable']) {
    const dir = path.join(modules, scope);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) scoped.push(`${scope}/${name}`);
  }
  for (const name of ['remotion', 'react', 'react-dom', ...scoped]) {
    let version = '-';
    try {
      version = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8')).version;
    } catch {}
    parts.push(`${name}@${version}`);
  }
  return parts.join('|');
}

// The folder of the bundle of a Studio folder's code as it is now.
export function bundleDir(studioDir: string): string {
  const real = fs.realpathSync(studioDir);
  return path.join(os.tmpdir(), `studio-bundle-${sha1(real)}-${sha1(codeKey(real))}`);
}

// A cold build can hold its thread for 30 seconds. On the server's own thread that stalls saves and
// status requests until their connections drop, so each build gets a worker that ends with it.
async function build(entryPoint: string, outDir: string): Promise<void> {
  const worker = new Worker(new URL('./bundleWorker.ts', import.meta.url), {workerData: {entryPoint, outDir}});
  try {
    const [code] = await once(worker, 'exit'); // rejects with the build's own error if it fails
    if (code) throw new Error(`The video bundle stopped building early (exit code ${code}).`);
  } finally {
    await worker.terminate(); // after an error the thread may still be closing: the caller removes its folder next
  }
}

const building = new Map<string, Promise<string>>();

export function cachedBundle(studioDir: string): Promise<string> {
  const real = fs.realpathSync(studioDir);
  const tmpdir = os.tmpdir();
  const tag = `studio-bundle-${sha1(real)}-`;
  const dir = bundleDir(real);
  if (fs.existsSync(path.join(dir, 'index.html'))) {
    const now = new Date();
    fs.utimesSync(dir, now, now); // in use: kept by the clean-up below for another hour
    return Promise.resolve(dir);
  }
  let p = building.get(dir);
  if (p) return p;
  p = (async () => {
    // Built beside it and moved in when done, so no one reads a half-built bundle.
    const tmp = `${dir}.tmp-${process.pid}`;
    fs.rmSync(tmp, {recursive: true, force: true});
    try {
      await build(path.join(real, 'remotion/index.ts'), tmp);
      try {
        fs.renameSync(tmp, dir);
      } catch (e) {
        if (!fs.existsSync(path.join(dir, 'index.html'))) throw e; // else another process moved its own in first
      }
    } finally {
      fs.rmSync(tmp, {recursive: true, force: true});
    }
    // This folder's older bundles (and leftovers of a build that died), once unused for an hour: a
    // render still reading one started less than an hour ago.
    for (const f of fs.readdirSync(tmpdir)) {
      const old = path.join(tmpdir, f);
      if (!f.startsWith(tag) || old === dir) continue;
      try {
        if (Date.now() - fs.statSync(old).mtimeMs > IDLE) fs.rmSync(old, {recursive: true, force: true});
      } catch {}
    }
    return dir;
  })().finally(() => building.delete(dir));
  building.set(dir, p);
  return p;
}
