import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, test} from 'node:test';
import {buildMarker, checkBuildInput, withDesktopBuild} from './desktopBuild.ts';
import {buildNodeCode, buildUI} from './desktopBuildCode.ts';
import {checkStage, stageBrowser, stageNotices, stageRenderer} from './desktopBuildRuntime.ts';
import {samplePhotos} from './welcomePhotos.ts';

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cue build ')));
});
afterEach(() => rmSync(root, {recursive: true, force: true}));

function file(name: string, contents = 'private'): string {
  const target = path.join(root, name);
  mkdirSync(path.dirname(target), {recursive: true});
  writeFileSync(target, contents);
  return target;
}

test('a missing or changed demo cannot add arbitrary artwork to the app', async () => {
  for (const response of [new Response(null, {status: 404}), new Response('other image')]) {
    const fetches: string[] = [];
    await assert.rejects(samplePhotos(root, root, async url => {
      fetches.push(url);
      return response.clone();
    }), /Cue sample/);
    assert.ok(fetches.length && fetches.every(url =>
      ['Cue-edit.mp4', 'agent-light.png'].some(file => url === 'https://github.com/aaf1007/cue/releases/download/pr-assets/' + file)));
    assert.deepEqual(readdirSync(root), []);
  }
});

test('local disk images have a separate name from release candidates', () => {
  const {version} = JSON.parse(readFileSync('package.json', 'utf8'));
  const name = 'Cue-' + version + '-arm64';
  // Stop before signing or invoking dmgbuild, regardless of which path the builder picks.
  file(name + '.dmg');
  const local = file(name + '-local.dmg');
  const result = spawnSync(process.execPath, ['scripts/make-mac-dmg.mjs', root, root, '--local'], {encoding:'utf8'});
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('Refusing to replace ' + local), result.stderr);
});

test('an unsigned image fails release verification before mounting', {skip:process.platform !== 'darwin'}, () => {
  const image = file('Cue-test.dmg', 'not a signed image');
  const result = spawnSync('/bin/sh', ['scripts/check-mac-release.sh', image], {encoding:'utf8'});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /signature|not signed|code object|signed at all|not in a format/i);
  assert.equal(readFileSync(image, 'utf8'), 'not a signed image');
});

test('a valid ad hoc signature with the Cue identifier cannot pass for Developer ID', {skip:process.platform !== 'darwin'}, () => {
  const image = file('Cue-local.dmg', 'local fixture');
  const identifier = 'com.aaf1007.cue.dmg';
  execFileSync('/usr/bin/codesign', ['--sign', '-', '--timestamp=none', '--identifier', identifier, image]);
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=identifier "' + identifier + '"', image]);
  const result = spawnSync('/bin/sh', ['scripts/check-mac-release.sh', image], {encoding:'utf8'});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /failed to satisfy specified code requirement/i);
});

for (const name of ['dist', 'dist/desktop', 'dist/Cue-darwin-arm64']) {
  test(`refuses a redirected ${name} without touching it`, async () => {
    const clip = file('library/clip.mov');
    mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    symlinkSync(path.dirname(clip), path.join(root, name));
    await assert.rejects(withDesktopBuild(root, {packageApp: true}, async () => assert.fail()), /unsafe/i);
    assert.equal(readFileSync(clip, 'utf8'), 'private');
  });
}

for (const name of ['desktop', 'Cue-darwin-arm64']) {
  test(`leaves a preexisting unrelated ${name} directory alone`, async () => {
    const clip = file('dist/' + name + '/videos/clip.mov');
    await assert.rejects(withDesktopBuild(root, {packageApp: true}, async () => assert.fail()), /refusing/i);
    assert.equal(readFileSync(clip, 'utf8'), 'private');
  });
}

test('a rebuild starts clean, leaves sibling outputs alone, and excludes concurrent builders', async () => {
  const sibling = file('dist/web/index.html');
  const pkg = file('dist/Cue-darwin-arm64/existing');
  await withDesktopBuild(root, {packageApp: false}, async stage => {
    assert.equal(stage, path.join(root, 'dist/desktop'));
    file('dist/desktop/.env');
    await assert.rejects(withDesktopBuild(root, {packageApp: false}, async () => assert.fail()), /in progress/i);
  });
  await withDesktopBuild(root, {packageApp: false}, async stage => {
    assert.equal(existsSync(path.join(stage, '.env')), false);
  });
  for (const target of [sibling, pkg]) assert.equal(readFileSync(target, 'utf8'), 'private');
});

test('failed builds leave no partial stage and release the build lock', async () => {
  await assert.rejects(withDesktopBuild(root, {packageApp: false}, async () => {
    throw new Error('build failed');
  }), /build failed/);
  assert.equal(existsSync(path.join(root, 'dist/desktop')), false);
  await withDesktopBuild(root, {packageApp: false}, async () => {});
});

for (const name of ['src/redirect.ts', 'node_modules/redirect/file.js']) {
  test(`refuses symlinks in build input ${name}`, () => {
    const source = file('private/file.js');
    const link = path.join(root, name.endsWith('.ts') ? name : 'node_modules/redirect');
    mkdirSync(path.dirname(link), {recursive: true});
    symlinkSync(name.endsWith('.ts') ? source : path.dirname(source), link);
    assert.throws(() => checkBuildInput(root, name), /unsafe/i);
  });
}

test('build inputs cannot resolve through ancestor node_modules', () => {
  file('node_modules/escaped/index.js');
  assert.throws(() => checkBuildInput(path.join(root, 'project'), '../node_modules/escaped/index.js'), /unsafe/i);
});

const project = path.resolve(import.meta.dirname, '..');
const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';

test('the relocated app starts Electron in sRGB and preserves Node arguments', {skip: !appleSilicon}, async () => {
  const {installDesktopLauncher} = await import('./desktopBuild.ts');
  const app = path.join(root, 'App with spaces.app');
  const entry = file('App with spaces.app/Contents/MacOS/Cue', '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  chmodSync(entry, 0o755);
  installDesktopLauncher(project, app);
  const moved = path.join(root, 'Moved Cue.app');
  renameSync(app, moved);
  const args = ['--mute-audio', 'A B.mp4', '©.mp4'];
  const launch = (env: Record<string,string>) => execFileSync(path.join(moved,'Contents/MacOS/Cue'),args,
    {cwd:root, env, encoding:'utf8'}).trim().split('\n');
  assert.deepEqual(launch({}), ['--force-color-profile=srgb', ...args]);
  assert.deepEqual(launch({ELECTRON_RUN_AS_NODE:'1'}), args);
  assert.throws(() => installDesktopLauncher(project, moved), /already installed/);
  assert.deepEqual(launch({}), ['--force-color-profile=srgb', ...args]);
});

test('Cue ships its own multi-resolution Finder icon with a transparent margin and a readable mark', {skip: !appleSilicon}, async () => {
  const {buildMacIcon} = await import('./desktopIcon.ts');
  const icon = buildMacIcon(root);
  const unpacked = path.join(root, 'unpacked.iconset');
  execFileSync('/usr/bin/iconutil', ['-c', 'iconset', '-o', unpacked, icon]);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      const png = readFileSync(path.join(unpacked, name));
      assert.equal(png.readUInt32BE(16), size * scale, name);
      assert.equal(png.readUInt32BE(20), size * scale, name);
    }
  }
  const pixels = execFileSync(path.join(project, 'node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg'),
    ['-v', 'error', '-i', path.join(unpacked, 'icon_32x32.png'), '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
  const channel = (x: number, y: number, offset: number): number => pixels[4 * (y * 32 + x) + offset];
  assert.equal(channel(0, 0, 3), 0);
  assert.equal(channel(16, 16, 3), 255);
  // The camera's eyes, face and two reel centers stay distinct at Dock scale.
  for (const x of [11, 17]) assert.ok(channel(x, 18, 0) - channel(14, 18, 0) > 150, 'eye contrast at ' + x);
  for (const x of [11, 19]) assert.ok(channel(x, 10, 1) - channel(14, 10, 1) > 55, 'reel contrast at ' + x);
  assert.ok(channel(14, 18, 2) - channel(14, 18, 0) > 130);
});

test('the moved renderer loads with no checkout, dev dependencies or other platform binaries', {skip: !appleSilicon}, async () => {
  const stage = path.join(root, 'stage');
  await stageRenderer(project, stage);
  const moved = path.join(root, 'Moved Cue.app');
  renameSync(stage, moved);
  const output = execFileSync(process.execPath, ['--no-global-search-paths', '--input-type=module', '-e', `
    import {RenderInternals, renderMedia} from '@remotion/renderer';
    import {SourceMapConsumer} from 'source-map';
    import {existsSync} from 'node:fs';
    import assert from 'node:assert/strict';
    assert.equal(typeof renderMedia, 'function');
    const compositor = RenderInternals.getExecutablePath({type: 'compositor', binariesDirectory: null});
    assert(existsSync(compositor));
    await SourceMapConsumer.with({version:3,sources:[],names:[],mappings:''}, null, () => {});
    console.log(compositor);
  `], {cwd: moved, env: {}, encoding: 'utf8'});
  assert.equal(output.trim(), path.join(moved, 'node_modules/@remotion/compositor-darwin-arm64/remotion'));
  for (const name of ['vite', '@remotion/bundler', 'electron', 'express', 'typescript',
    '@remotion/compositor-darwin-x64', '@remotion/renderer/dist/index.d.ts', 'isexe/test']) {
    assert.equal(existsSync(path.join(moved, 'node_modules', name)), false, name);
  }
});

test('the renderer cannot fall back to a dependency outside node_modules', async () => {
  file('node_modules/@remotion/renderer/package.json', '{"name":"@remotion/renderer","main":"index.js"}');
  file('node_modules/@remotion/renderer/index.js', 'import "../../../private.js";');
  file('private.js', 'console.log("do not package")');
  await assert.rejects(stageRenderer(root, path.join(root, 'stage')), /unsafe/i);
  assert.equal(existsSync(path.join(root, 'stage/private.js')), false);
});

test('browser staging includes only the shell and required adjacent resources', () => {
  const browser = 'node_modules/.remotion/chrome-headless-shell/161.0.8219.4/mac-arm64/chrome-headless-shell-mac-arm64';
  const names = ['chrome-headless-shell', 'LICENSE.headless_shell', 'ABOUT', 'v8_context_snapshot.arm64.bin',
    'headless_command_resources.pak', 'headless_lib_data.pak', 'headless_lib_strings.pak', 'icudtl.dat',
    'libEGL.dylib', 'libGLESv2.dylib', 'libvk_swiftshader.dylib', 'libvulkan.dylib', 'vk_swiftshader_icd.json'];
  const unrelated = ['.env', 'notes.js', 'raw/movie.mp4', 'gen/src/project.ts', 'other.pak', 'private.dylib'];
  for (const name of [...names, ...unrelated]) file(browser + '/' + name);
  const shell = path.join(root, browser, 'chrome-headless-shell');
  const stage = path.join(root, 'stage');
  stageBrowser(root, stage, shell);
  for (const name of names) assert.ok(existsSync(path.join(stage, 'browser', name)), name);
  for (const name of unrelated) assert.equal(existsSync(path.join(stage, 'browser', name)), false, name);
  rmSync(shell);
  symlinkSync(file('private'), shell);
  assert.throws(() => stageBrowser(root, path.join(root, 'other'), shell), /unsafe/i);
});

test('browser staging rejects a different version in the same browser cache', () => {
  const browser = 'node_modules/.remotion/chrome-headless-shell/another/mac-arm64/chrome-headless-shell-mac-arm64';
  const shell = file(browser + '/chrome-headless-shell');
  assert.throws(() => stageBrowser(root, path.join(root, 'stage'), shell), /unexpected.*revision/i);
});

test('all local font licenses include the original Special Elite attribution', () => {
  const stage = path.join(root, 'stage');
  stageNotices(project, stage, new Set());
  const fonts = Object.keys(JSON.parse(readFileSync(path.join(project, 'package.json'), 'utf8')).dependencies)
    .filter(name => name.startsWith('@fontsource'));
  assert.equal(fonts.length, 8);
  for (const name of [...fonts.map(name => name + '/LICENSE'), '@fontsource/special-elite/metadata.json']) {
    assert.deepEqual(readFileSync(path.join(stage, 'licenses', name)), readFileSync(path.join(project, 'node_modules', name)));
  }
});

test('Vite ignores local environment variables, public files and source maps', async () => {
  file('index.html', '<script type="module" src="/src/main.ts"></script>');
  file('src/main.ts', 'console.log("editor", import.meta.env.VITE_PRIVATE);');
  file('.env', 'VITE_PRIVATE=secret-from-file');
  file('public/unknown.mov');
  symlinkSync(file('library/index.js'), path.join(root, 'public/link.js'));
  const stage = path.join(root, 'stage');
  process.env.VITE_PRIVATE = 'secret-from-process';
  try {
    await buildUI(root, stage, new Set());
  } finally {
    delete process.env.VITE_PRIVATE;
  }
  const ui = path.join(stage, 'ui');
  assert.equal(existsSync(path.join(ui, 'unknown.mov')), false);
  assert.equal(existsSync(path.join(ui, 'link.js')), false);
  const entry = readFileSync(path.join(ui, 'index.html'), 'utf8').match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(entry);
  const js = readFileSync(path.join(ui, entry), 'utf8');
  assert.match(js, /editor/);
  assert.doesNotMatch(js, /secret-from|sourceMappingURL/);
  assert.equal(existsSync(path.join(ui, entry + '.map')), false);
});

test('Vite rejects an imported symlink into an unrelated directory', async () => {
  file('index.html', '<script type="module" src="/src/main.ts"></script>');
  file('src/main.ts', 'import "./redirect.ts";');
  symlinkSync(file('private/file.ts', 'console.log("unrelated");'), path.join(root, 'src/redirect.ts'));
  await assert.rejects(buildUI(root, path.join(root, 'stage'), new Set()), /unsafe/i);
});

test('bundled CommonJS dependencies work in the moved ESM server without installing Vite', async () => {
  file('desktop/main.ts', 'import {app} from "electron"; app.quit()');
  file('server/index.ts', 'import say from "example"; if (process.env.DEV) await import("vite"); console.log(say());');
  file('server/sceneWorker.ts', '');
  file('server/engineWorker.ts', '');
  file('node_modules/example/index.js', 'module.exports = () => require("path").basename("a/ok")');
  const stage = path.join(root, 'stage');
  await buildNodeCode(root, stage, new Set());
  const moved = path.join(root, 'Moved Cue.app');
  renameSync(stage, moved);
  rmSync(path.join(root, 'node_modules'), {recursive: true});
  assert.match(readFileSync(path.join(moved, 'main.cjs'), 'utf8'), /require\("electron"\)/);
  const output = execFileSync(process.execPath, ['--no-global-search-paths', 'server/index.mjs'], {cwd: moved, env: {}, encoding: 'utf8'});
  assert.equal(output.trim(), 'ok');
});

for (const name of ['.env.local', 'ui/assets/fixture.mov', 'render/src/index.ts', 'render/bundle.js.map',
  'videos/first/edit.json', 'node_modules/vite/index.js', 'tools/mac/test-script', 'ui/assets/linked.js']) {
  test(`refuses an unexpected staged file before packaging: ${name}`, () => {
    const target = file('stage/' + name);
    if (name.endsWith('linked.js')) {
      rmSync(target);
      symlinkSync(file('other'), target);
    }
    assert.throws(() => checkStage(path.join(root, 'stage')), /unsafe/i);
  });
}

test('a package rebuild moves only its own output, leaving the app relocatable', async () => {
  const marker = path.join('Cue-darwin-arm64', 'Cue.app', 'Contents/Resources/app/main.cjs');
  for (const contents of ['original', 'replacement']) {
    await withDesktopBuild(root, {packageApp: true}, async (_stage, work) => {
      file(path.relative(root, path.join(work, marker)), contents);
    });
    assert.equal(readFileSync(path.join(root, 'dist', marker), 'utf8'), contents);
  }
});

for (const name of ['tools/ffmpeg', 'tools/ffprobe', 'tools/mac/listen', 'browser/chrome-headless-shell',
  'node_modules/@remotion/compositor-darwin-arm64/remotion']) {
  test(`the package cannot ship an unlaunchable ${name}`, () => {
    file('stage/' + name);
    assert.throws(() => checkStage(path.join(root, 'stage')), /executable/i);
  });
}

test('the production server drops compiler code, development workers and Swift source', async () => {
  const stage = path.join(root, 'stage');
  await buildNodeCode(project, stage, new Set());
  const server = readFileSync(path.join(stage, 'server/index.mjs'), 'utf8');
  const worker = path.join(stage, 'server/sceneWorker.mjs');
  const input = JSON.stringify({frames: 3, layers: [{id: 'dot', type: 'circle', r: 20, x: '20*t'}]});
  const result = execFileSync(process.execPath, ['--permission', '--preserve-symlinks-main', worker], {input, encoding: 'utf8', env: {}});
  assert.deepEqual(JSON.parse(result).layers[0].samples.x, [0, 10, 20]);
  const engine = path.join(stage, 'server/engineWorker.cjs');
  const rendered = execFileSync(process.execPath, ['--permission', '--disallow-code-generation-from-strings', engine],
    {input: JSON.stringify({source: '({frames}) => ({duration: frames})', input: {frames: 30}}), encoding: 'utf8', env: {}});
  assert.deepEqual(JSON.parse(rendered), {duration: 30});
  assert.match(server, /from\s*"@remotion\/renderer"/);
  assert.doesNotMatch(server, /swiftc|import AVFoundation|import CoreImage|bundleWorker\.ts|\/Applications\/Google Chrome/);
  assert.equal(server.includes(project), false);
});

test('a desktop build cannot import Vite at startup', async () => {
  file('desktop/main.ts', '');
  file('server/index.ts', 'import {createServer} from "vite"; await createServer();');
  await assert.rejects(buildNodeCode(root, path.join(root, 'stage'), new Set()), /Vite on startup/);
});

test('only one package tree exists while rebuilding a managed output', async () => {
  const marker = path.join('dist/Cue-darwin-arm64', buildMarker);
  file(marker);
  await withDesktopBuild(root, {packageApp: true}, async (_stage, work) => {
    assert.equal(existsSync(path.join(root, marker)), false);
    mkdirSync(path.join(work, 'Cue-darwin-arm64'));
  });
});
