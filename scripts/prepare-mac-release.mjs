// Run after package:desktop and build-release-media.sh. Always work on a new copy.
// The local rehearsal exercises the same media tools and library paths without a signing key.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {checkBuildInput, DesktopBuildError} from './desktopBuild.ts';
import {checkStage} from './desktopBuildRuntime.ts';

const [sourceDir, mediaDir, destination, signer, channel, ...extra] = process.argv.slice(2);
const local = signer === '--local';
if (process.platform !== 'darwin' || process.arch !== 'arm64' || extra.length ||
    (channel !== undefined && (local || channel !== '--preview')) ||
    !destination || (!local && !/^[a-f0-9]{40}$/i.test(signer ?? ''))) {
  throw new DesktopBuildError('Usage: node scripts/prepare-mac-release.mjs <sources> <media tools> <new directory> <Developer ID SHA-1 or --local> [--preview]');
}
const read = (command, ...args) => execFileSync(path.isAbsolute(command) ? command : '/usr/bin/' + command, args, {encoding:'utf8'}).trim();
const run = (command, ...args) => execFileSync('/usr/bin/' + command, args, {stdio:'inherit'});
if (!local && !read('security', 'find-identity', '-v', '-p', 'codesigning').split('\n')
  .some(line => line.includes(signer.toUpperCase() + ' "Developer ID Application:'))) {
  throw new DesktopBuildError('The selected identity is not a valid Developer ID Application certificate.');
}

const root = path.resolve(import.meta.dirname, '..');
const original = path.join(root, 'dist/Cue-darwin-arm64/Cue.app');
const sources = fs.realpathSync(sourceDir);
const tools = fs.realpathSync(mediaDir);
const {version} = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const resourcePath = 'Contents/Resources/app';
const info = checkBuildInput(original, 'Contents/Info.plist');
if (read('plutil', '-extract', 'CFBundleIdentifier', 'raw', info) !== 'com.aaf1007.cue' ||
    read('plutil', '-extract', 'CFBundleShortVersionString', 'raw', info) !== version) {
  throw new DesktopBuildError('Build Cue for this version before signing.');
}
run('codesign', '--verify', '--deep', '--strict', original);
checkStage(path.join(original, resourcePath));
fs.mkdirSync(destination);
const work = fs.realpathSync(destination);
const app = path.join(work, 'Cue.app');
const resources = path.join(app, resourcePath);
const compositor = path.join(resources, 'node_modules/@remotion/compositor-darwin-arm64');
run('ditto', '--noextattr', '--norsrc', '--noacl', original, app);
run('plutil', '-replace', 'LSMinimumSystemVersion', '-string', '26.0', path.join(app, 'Contents/Info.plist'));
if (!local) {
  const manifest = checkBuildInput(resources, 'package.json');
  const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (data.version !== version) throw new DesktopBuildError('Cue runtime and bundle versions must match.');
  data.cueUpdates = channel === '--preview' ? 'preview' : 'stable';
  fs.writeFileSync(manifest, JSON.stringify(data, null, 2) + '\n');
}

const licenses = path.join(resources, 'licenses');
fs.rmSync(path.join(licenses, '@seankit'), {recursive:true});
for (const bin of ['ffmpeg', 'ffprobe']) {
  const file = checkBuildInput(tools, bin);
  if (!read('otool', '-L', file).split('\n').slice(1).every(line => /^\s+\/(System\/Library|usr\/lib)\//.test(line))) {
    throw new DesktopBuildError('Standalone media tools must use only macOS system libraries.');
  }
  fs.copyFileSync(file, path.join(resources, 'tools', bin));
}

function notice(name, text) {
  if (!text.trim()) throw new DesktopBuildError('Missing license text for ' + name);
  const directory = path.join(licenses, name);
  fs.mkdirSync(directory, {recursive:true});
  fs.writeFileSync(path.join(directory, 'LICENSE'), text, {flag:'wx'});
}
for (const pkg of ['FFmpeg', 'x264', 'dav1d']) {
  notice(pkg, fs.readFileSync(checkBuildInput(tools, pkg + '-LICENSE'), 'utf8'));
}
const inputLicenses = [
  ['ffmpeg', 'inputs/ffmpeg-7.1.tar.xz', 'ffmpeg-7.1/COPYING.GPLv2'],
  ['dav1d', 'inputs/dav1d-1.2.1.tar.xz', 'dav1d-1.2.1/COPYING'],
  ['fdk-aac-free', 'inputs/fdk-aac-free-2.0.0.tar.gz', 'fdk-aac-free-2.0.0/NOTICE'],
  ['x265', 'inputs/x265-8f11c33acc267ba3f1d2bde60a6aa906e494cbde.tar.gz', 'multicoreware-x265_git-8f11c33acc26/COPYING'],
  ['zimg', 'inputs/zimg-release-2.9.3.tar.gz', 'zimg-release-2.9.3/COPYING'],
  ['libaom', 'inputs/libaom-3.9.1.tar.gz', 'libaom-3.9.1/LICENSE', 'libaom-3.9.1/PATENTS'],
  ['opus', 'build/opus.gz', 'opus-1.3.1/COPYING'],
  ['libvpx', 'build/vpx.gz', 'libvpx-1.12.0/LICENSE', 'libvpx-1.12.0/PATENTS'],
  ['lame', 'build/libmp3lame.zip', 'COPYING', 'LICENSE'],
];
for (const [name, archive, ...files] of inputLicenses) {
  const tar = checkBuildInput(sources, 'remotion/' + archive);
  notice('compositor/' + name, files.map(file => read('tar', '-xOf', tar, file)).join('\n\n') + '\n');
}
fs.appendFileSync(path.join(licenses, 'THIRD-PARTY.txt'), [
  '', 'Cue uses separate command-line media tools. Both FFmpeg builds are GPL v2 or later, without warranty.',
  'Media import and previews · FFmpeg 9.0.2, x264 b35605a, dav1d 1.5.5',
  'Rendering · Remotion compositor with patched FFmpeg n7.1 and the same x264 revision',
  'Dependency notices are in compositor/. Chromium headless shell notices are in ../browser/LICENSE.headless_shell.',
  'Source, licenses and build instructions for this version:',
  'https://github.com/aaf1007/cue/releases/download/v' + version + '/Cue-' + version + '-media-sources.tar.gz', '',
].join('\n'));
checkStage(resources);

// A hardened child cannot depend on the caller's DYLD_LIBRARY_PATH. Make each
// reference resolve beside the requesting binary, including transitive loads.
for (const name of fs.readdirSync(compositor)) {
  if (!name.endsWith('.dylib') && !['ffmpeg', 'ffprobe', 'remotion'].includes(name)) continue;
  const file = path.join(compositor, name);
  const edits = [];
  for (const line of read('otool', '-L', file).split('\n').slice(1)) {
    const lib = line.trim().split(' ')[0];
    if (!/^lib\w+\.dylib$/.test(lib)) continue;
    checkBuildInput(compositor, lib);
    edits.push(...(lib === name ? ['-id'] : ['-change', lib]), '@loader_path/' + lib);
  }
  if (edits.length) run('install_name_tool', ...edits, file);
}

const jit = path.join(root, 'node_modules/@electron/osx-sign/entitlements/default.darwin.renderer.plist');
const audio = path.join(work, 'main.plist');
fs.copyFileSync(jit, audio);
run('plutil', '-insert', 'com\\.apple\\.security\\.device\\.audio-input', '-bool', 'true', audio);
const sign = (file, entitlements, identifier) => {
  const flags = local ? ['--sign', '-', '--timestamp=none'] : ['--sign', signer, '--timestamp', '--options', 'runtime'];
  if (entitlements) flags.push('--entitlements', entitlements);
  if (identifier) flags.push('--identifier', identifier);
  run('codesign', '--force', ...flags, file);
};
for (const entry of fs.readdirSync(resources, {recursive:true, withFileTypes:true})) {
  if (!entry.isFile()) continue;
  const file = path.join(entry.parentPath, entry.name);
  if (entry.name.endsWith('.dylib') || (fs.statSync(file).mode & 0o111) !== 0) {
    sign(file, entry.name === 'chrome-headless-shell' ? jit : undefined);
  }
}
const frameworks = path.join(app, 'Contents/Frameworks');
const electron = path.join(frameworks, 'Electron Framework.framework/Versions/A');
for (const child of ['Libraries/libffmpeg.dylib', 'Libraries/libvk_swiftshader.dylib',
  'Helpers/app_shim_loader', 'Helpers/chrome_crashpad_handler']) sign(path.join(electron, child));
sign(path.join(frameworks, 'Squirrel.framework/Versions/A/Resources/ShipIt'));
for (const name of fs.readdirSync(frameworks)) {
  if (name.endsWith('.framework')) sign(path.join(frameworks, name));
  if (name.endsWith('.app')) sign(path.join(frameworks, name), jit);
}
// Squirrel checks the incoming app against the running process. Our launcher
// execs a separate binary, so its signing identifier must match the outer app.
sign(path.join(app, 'Contents/MacOS/Cue Runtime'), audio, 'com.aaf1007.cue');
sign(app, audio);
run('codesign', '--verify', '--deep', '--strict', app);
for (const dir of [compositor, path.join(resources, 'tools')]) {
  for (const bin of ['ffmpeg', 'ffprobe']) console.log(read(path.join(dir, bin), '-version').split('\n')[0]);
}
console.log(local ? 'Local rehearsal only' : 'Ready for notarization', app);
