import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {ensureBrowser} from '@remotion/renderer';
import {buildMarker, checkBuildInput, DesktopBuildError, installDesktopLauncher, withDesktopBuild} from './desktopBuild.ts';
import {buildComposition, buildNodeCode, buildUI} from './desktopBuildCode.ts';
import {buildMacIcon} from './desktopIcon.ts';
import {samplePhotos} from './welcomePhotos.ts';
import {browserRevision, checkStage, stageBrowser, stageMediaTools, stageNotices, stageRenderer} from './desktopBuildRuntime.ts';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--package')) {
  throw new DesktopBuildError('Usage: node scripts/build-desktop.mjs [--package]');
}
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new DesktopBuildError('Building Cue Desktop requires an Apple silicon Mac.');
}

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root); // Remotion resolves its pinned browser cache relative to cwd.
process.env.NODE_ENV = 'production';
const packageApp = args.includes('--package');
const {version, devDependencies} = JSON.parse(fs.readFileSync(checkBuildInput(root, 'package.json'), 'utf8'));

await withDesktopBuild(root, {packageApp}, async (stage, work) => {
  const manifest = {name: 'cue', productName: 'Cue', version, private: true, main: 'main.cjs'};
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('Building Cue, the editor and the export composition…');
  const packages = await stageRenderer(root, stage);
  await buildNodeCode(root, stage, packages);
  const photos = process.env.CUE_WELCOME_PHOTOS === '1' ? await samplePhotos(root, work) : undefined;
  await buildUI(root, stage, packages, photos);
  await buildComposition(root, stage, packages);
  stageNotices(root, stage, packages);

  console.log('Staging the browser, FFmpeg, ffprobe and Mac helpers…');
  const shell = await ensureBrowser({
    chromeMode: 'headless-shell',
    onBrowserDownload: () => ({version: browserRevision, onProgress: () => {}}),
  });
  if (shell.type !== 'local-puppeteer-browser') throw new DesktopBuildError('Could not stage Remotion’s pinned browser.');
  stageBrowser(root, stage, shell.path);
  stageMediaTools(root, stage);
  // Compile the originals, even if the calling shell has desktop runtime overrides.
  delete process.env.CUE_PREBUILT_TOOLS;
  Object.assign(process.env, {CUE_DESKTOP_ROOT: stage, STUDIO_REPO: work, STUDIO_STATE: path.join(work, 'state')});
  const {buildMacTools} = await import('./buildMacTools.ts');
  await buildMacTools(path.join(stage, 'tools', 'mac'));
  checkStage(stage);
  if (!packageApp) return;

  const {packager} = await import('@electron/packager');
  const [output] = await packager({
    dir: stage, out: work, tmpdir: work, name: 'Cue', appBundleId: 'com.aaf1007.cue',
    platform: 'darwin', arch: 'arm64', electronVersion: devDependencies.electron,
    icon: buildMacIcon(work),
    asar: false, prune: false, derefSymlinks: false, ignore: name => name === '/' + buildMarker,
    extendInfo: {NSMicrophoneUsageDescription: 'Cue uses the microphone when you dictate a message.'},
  });
  const app = path.join(output, 'Cue.app');
  checkStage(path.join(app, 'Contents/Resources/app'));
  installDesktopLauncher(root, app);
  // An internal build uses only a local ad hoc signature, with no certificate lookup or timestamp service.
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app], {stdio: 'inherit'});
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {stdio: 'inherit'});
});
console.log('Built', packageApp ? 'dist/Cue-darwin-arm64/Cue.app' : 'dist/desktop');
