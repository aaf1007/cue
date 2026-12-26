import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export class DesktopBuildError extends Error {}

export function checkBuildInput(root: string, name: string): string {
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep) || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) {
    throw new DesktopBuildError(`Unsafe desktop build input: ${name}`);
  }
  return file;
}

// macOS chooses the display color profile before Electron starts main.ts.
// Apply the switch at process launch, including for Finder and the Dock.
export function installDesktopLauncher(root: string, app: string): void {
  const entry = checkBuildInput(app, 'Contents/MacOS/Cue');
  const runtime = entry + ' Runtime';
  if (fs.lstatSync(runtime, {throwIfNoEntry:false})) throw new DesktopBuildError('Desktop launcher already installed.');
  const source = checkBuildInput(root, 'desktop/launch.c');
  const launcher = entry + '.launcher';
  execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', 'clang', '-Os', '-Wall', '-Werror',
    '-arch', 'arm64', '-mmacosx-version-min=13.0', source, '-o', launcher]);
  fs.renameSync(entry, runtime);
  fs.renameSync(launcher, entry);
}

export const buildMarker = '.cue-desktop-build';
const packageName = 'Cue-darwin-arm64';

function checkOutput(dir: string): void {
  const stats = fs.lstatSync(dir, {throwIfNoEntry: false});
  if (!stats) return;
  if (!stats.isDirectory()) throw new DesktopBuildError(`Unsafe desktop output: ${dir}`);
  if (!fs.lstatSync(path.join(dir, buildMarker), {throwIfNoEntry: false})?.isFile()) {
    throw new DesktopBuildError(`Refusing to replace an unrelated directory: ${dir}`);
  }
}

export async function withDesktopBuild(
  root: string, {packageApp}: {packageApp: boolean}, build: (stage: string, work: string) => Promise<void>,
): Promise<void> {
  const dist = path.join(root, 'dist');
  if (!fs.lstatSync(dist, {throwIfNoEntry: false})) fs.mkdirSync(dist);
  if (fs.realpathSync(dist) !== dist) throw new DesktopBuildError(`Unsafe desktop output: ${dist}`);

  const stage = path.join(dist, 'desktop');
  const packaged = path.join(dist, packageName);
  // Packager normally clears a shared temp directory. Give it our own workspace and an exclusive lock.
  const work = path.join(dist, '.cue-build-in-progress');
  try {
    fs.mkdirSync(work);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new DesktopBuildError(`Desktop build already in progress. Check ${work} before retrying.`);
  }
  try {
    checkOutput(stage);
    if (packageApp) {
      checkOutput(packaged);
      // Leave room for one stage and one package on the build volume.
      fs.rmSync(packaged, {recursive: true, force: true});
    }
    fs.rmSync(stage, {recursive: true, force: true});
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, buildMarker), '');
    try {
      await build(stage, work);
      if (packageApp) {
        const output = path.join(work, packageName);
        fs.writeFileSync(path.join(output, buildMarker), '');
        fs.renameSync(output, packaged);
      }
    } catch (error) {
      fs.rmSync(stage, {recursive: true, force: true});
      throw error;
    }
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}
