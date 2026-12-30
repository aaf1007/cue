import fs from 'node:fs';
import path from 'node:path';
import {build} from 'esbuild';
import {buildMarker, checkBuildInput, DesktopBuildError} from './desktopBuild.ts';

function copy(root: string, stage: string, source: string, target: string = source): void {
  const input = checkBuildInput(root, source);
  const output = path.resolve(stage, target);
  if (!output.startsWith(stage + path.sep)) throw new DesktopBuildError(`Unsafe stage path: ${target}`);
  fs.mkdirSync(path.dirname(output), {recursive: true});
  fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
}

export function packageDirectory(name: string): string {
  const dir = name.match(/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)+/)?.[0];
  if (!dir || name.split('/').some(part => part.startsWith('.'))) {
    throw new DesktopBuildError(`Unsafe package import: ${name}`);
  }
  return dir.slice(0, -1);
}

const compositor = '@remotion/compositor-darwin-arm64';
const rendererPackages = new Set([
  '@remotion/renderer', '@remotion/licensing', '@remotion/streaming', 'remotion', 'source-map', 'ws',
  'cross-spawn', 'execa', 'get-stream', 'human-signals', 'is-stream', 'isexe', 'merge-stream',
  'mimic-fn', 'npm-run-path', 'onetime', 'path-key', 'shebang-command', 'shebang-regex',
  'signal-exit', 'strip-final-newline', 'which',
]);

const compositorFiles = ['index.js', 'index.mjs', 'ffmpeg', 'ffprobe', 'remotion',
  'libavcodec.dylib', 'libavdevice.dylib', 'libavfilter.dylib', 'libavformat.dylib',
  'libavutil.dylib', 'libswresample.dylib', 'libswscale.dylib'];

// Remotion's default 158 build can stop producing animation frames on a Mac even for an empty cut.
export const browserRevision = '161.0.8219.4';
const browserFiles = ['chrome-headless-shell', 'LICENSE.headless_shell', 'ABOUT', 'v8_context_snapshot.arm64.bin',
  'headless_command_resources.pak', 'headless_lib_data.pak', 'headless_lib_strings.pak', 'icudtl.dat',
  'libEGL.dylib', 'libGLESv2.dylib', 'libvk_swiftshader.dylib', 'libvulkan.dylib', 'vk_swiftshader_icd.json'];

const licenseFile = /^(?:licen[cs]e|notice|third_party_licenses)(?:\.(?:md|txt))?$/i;

// Remotion 4.0.548 probes a:0 but drops -map when the track index is zero. FFmpeg then
// prefers a phone's spatial audio track. Fix only the staged mixer so the original
// camera file, timestamps and rotation pass through unchanged. Recheck on upgrades.
function mapCameraAudio(stage: string): void {
  const file = checkBuildInput(stage, 'node_modules/@remotion/renderer/dist/esm/index.mjs');
  const source = fs.readFileSync(file, 'utf8');
  const mapping = 'audioStreamIndex ? ["-map", `0:a:${audioStreamIndex}`] : []';
  if (source.split(mapping).length !== 2) {
    throw new DesktopBuildError('Renderer audio selection changed. Check the first audio track with verify:desktop -- --camera.');
  }
  fs.writeFileSync(file, source.replace(mapping, '["-map", `0:a:${audioStreamIndex ?? 0}`]'));
}

export async function stageRenderer(root: string, stage: string): Promise<Set<string>> {
  // Trace the renderer's ESM entry without rewriting its import.meta.url or native lookups.
  const {metafile} = await build({
    absWorkingDir: root, stdin: {contents: 'import "@remotion/renderer"', resolveDir: root},
    platform: 'node', format: 'esm', bundle: true, write: false, metafile: true, preserveSymlinks: true,
    external: ['bufferutil', 'utf-8-validate'], // ws has portable fallbacks for both optional add-ons
  });
  const packages = new Set<string>();
  for (const file of Object.keys(metafile.inputs)) {
    if (file === '<stdin>') continue;
    const dir = packageDirectory(file);
    if (!rendererPackages.has(dir.slice('node_modules/'.length)) || !/\.[cm]?js$/.test(file)) {
      throw new DesktopBuildError(`Unsafe renderer dependency: ${file}`);
    }
    packages.add(dir);
    copy(root, stage, file);
  }

  mapCameraAudio(stage);
  // Loaded via fs / createRequire, invisible to esbuild's import graph.
  copy(root, stage, 'node_modules/source-map/lib/mappings.wasm');
  const native = 'node_modules/' + compositor;
  packages.add(native);
  for (const file of compositorFiles) {
    copy(root, stage, native + '/' + file);
  }
  for (const dir of packages) copy(root, stage, dir + '/package.json');
  return packages;
}

export function stageBrowser(root: string, stage: string, executable: string): void {
  const source = path.relative(root, path.dirname(executable));
  const expected = `node_modules/.remotion/chrome-headless-shell/${browserRevision}/mac-arm64/chrome-headless-shell-mac-arm64`;
  if (path.basename(executable) !== 'chrome-headless-shell' || source !== expected) {
    throw new DesktopBuildError(`Unexpected browser location or revision: ${executable}`);
  }
  for (const file of browserFiles) {
    copy(root, stage, source + '/' + file, 'browser/' + file);
  }
}

export function stageMediaTools(root: string, stage: string): void {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const pkg = '@seankit/' + tool + '-darwin-arm64';
    const dir = 'node_modules/' + pkg;
    copy(root, stage, dir + '/bin/' + tool, 'tools/' + tool);
    for (const file of ['BUILDINFO.json', 'LICENSE']) copy(root, stage, dir + '/' + file, 'licenses/' + pkg + '/' + file);
  }
}

export function stageNotices(root: string, stage: string, dependencies: Set<string>): void {
  const packages = new Set(dependencies);
  const manifest = JSON.parse(fs.readFileSync(checkBuildInput(root, 'package.json'), 'utf8'));
  for (const name of Object.keys(manifest.dependencies)) {
    if (/^@fontsource(?:-variable)?\/[\w-]+$/.test(name)) packages.add('node_modules/' + name);
  }
  for (const file of ['@fontsource/special-elite/metadata.json', '@remotion/renderer/vendor/yauzl-patched/LICENSE',
    'electron/dist/LICENSE', 'electron/dist/LICENSES.chromium.html']) {
    copy(root, stage, 'node_modules/' + file, 'licenses/' + file);
  }
  const credits: string[] = [];
  for (const dir of [...packages].sort()) {
    const info = JSON.parse(fs.readFileSync(checkBuildInput(root, dir + '/package.json'), 'utf8'));
    const name = dir.slice('node_modules/'.length);
    const author = typeof info.author === 'string' ? info.author : info.author?.name;
    credits.push([info.name, info.version, info.license, author, info.homepage].filter(Boolean).join(' · '));
    const notices = fs.readdirSync(path.join(root, dir)).filter(file => licenseFile.test(file));
    if (name.startsWith('@fontsource') && !notices.includes('LICENSE')) {
      throw new DesktopBuildError(`Missing font license: ${name}`);
    }
    for (const notice of notices) copy(root, stage, dir + '/' + notice, 'licenses/' + name + '/' + notice);
  }
  fs.writeFileSync(path.join(stage, 'licenses/THIRD-PARTY.txt'), credits.join('\n') + '\n');
}

function allowedFile(name: string): boolean {
  if (['package.json', 'main.cjs', 'server/index.mjs', 'server/sceneWorker.mjs', 'server/engineWorker.cjs', 'ui/index.html', 'render/index.html', 'render/favicon.ico'].includes(name)) return true;
  if (/^ui\/assets\/[\w.-]+\.(?:css|js|woff2)$/.test(name)) return true;
  if (/^render\/(?:(?:\d+\.)?bundle\.js|[a-f0-9]+\.woff2)$/.test(name)) return true;
  if (/^tools\/(?:ffmpeg|ffprobe|mac\/(?:caption-layout|draw-qr|find-person|read-picture|listen))$/.test(name)) return true;
  if (name.startsWith('browser/')) return browserFiles.includes(name.slice('browser/'.length));
  if (name.startsWith('licenses/')) {
    return licenseFile.test(path.basename(name)) ||
      ['THIRD-PARTY.txt', 'BUILDINFO.json', 'metadata.json', 'LICENSES.chromium.html'].includes(path.basename(name));
  }
  if (!name.startsWith('node_modules/')) return false;
  const dir = packageDirectory(name);
  const relative = name.slice(dir.length + 1);
  if (dir === 'node_modules/' + compositor) return relative === 'package.json' || compositorFiles.includes(relative);
  if (name === 'node_modules/source-map/lib/mappings.wasm') return true;
  return rendererPackages.has(dir.slice('node_modules/'.length)) && (relative === 'package.json' || /\.[cm]?js$/.test(relative));
}

export function checkStage(stage: string): void {
  for (const entry of fs.readdirSync(stage, {recursive: true, withFileTypes: true})) {
    if (entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(stage, file);
    if (entry.isFile() && name === buildMarker) continue;
    if (!entry.isFile() || name.split('/').some(part => part.startsWith('.')) || !allowedFile(name)) {
      throw new DesktopBuildError(`Unsafe file in desktop output: ${name}`);
    }
    if (name.startsWith('tools/') || ['chrome-headless-shell', 'ffmpeg', 'ffprobe', 'remotion'].includes(entry.name)) {
      try {
        fs.accessSync(file, fs.constants.X_OK);
      } catch (cause) {
        throw new DesktopBuildError(`Desktop tool is not executable: ${name}`, {cause});
      }
    }
  }
}
