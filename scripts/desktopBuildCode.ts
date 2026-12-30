import fs from 'node:fs';
import path from 'node:path';
import {build} from 'esbuild';
import {checkBuildInput, DesktopBuildError} from './desktopBuild.ts';
import {packageDirectory} from './desktopBuildRuntime.ts';
import type {SamplePhotos} from './welcomePhotos.ts';

// All three bundlers must stay inside the checkout. Keep symlinks visible until checked.
function recordInput(root: string, id: string, packages: Set<string>): void {
  const file = checkBuildInput(root, id.split('?')[0]);
  const name = path.relative(root, file);
  if (name.startsWith('node_modules/')) {
    packages.add(packageDirectory(name));
    return;
  }
  if (name === 'index.html' || /^(?:desktop|server|shared|src|remotion)\/(?:[\w-]+\/)*[\w-]+\.(?:tsx?|css)$/.test(name)) return;
  throw new DesktopBuildError(`Unsafe desktop source: ${name}`);
}

export async function buildNodeCode(root: string, stage: string, packages: Set<string>): Promise<void> {
  for (const {entry, output, format, external} of [
    {entry: 'desktop/main.ts', output: 'main.cjs', format: 'cjs', external: ['electron']},
    {entry: 'server/index.ts', output: 'server/index.mjs', format: 'esm', external: ['@remotion/renderer', 'vite']},
    {entry: 'server/engineWorker.ts', output: 'server/engineWorker.cjs', format: 'cjs', external: []},
    {entry: 'server/sceneWorker.ts', output: 'server/sceneWorker.mjs', format: 'esm', external: []},
  ] as const) {
    const {metafile} = await build({
      absWorkingDir: root,
      entryPoints: [entry],
      outfile: path.join(stage, output),
      platform: 'node', target: 'node24', format,
      bundle: true, minify: true, preserveSymlinks: true, metafile: true,
      external: [...external],
      define: {'process.env.NODE_ENV': '"production"', 'process.env.CUE_PREBUILT_TOOLS': '"1"'},
      // Express and its CommonJS dependencies still require Node built-ins from the ESM server.
      banner: entry === 'server/index.ts' ? {js: 'import {createRequire} from "node:module"; const require = createRequire(import.meta.url);'} : undefined,
      plugins: [{
        name: 'cue-inputs',
        setup(builder) {
          builder.onLoad({filter: /.*/}, ({path: file}) => {
            recordInput(root, file, packages);
            return undefined;
          });
        },
      }],
    });
    for (const {imports} of Object.values(metafile.outputs)) {
      if (imports.some(dep => dep.path === 'vite' && dep.kind !== 'dynamic-import')) {
        throw new DesktopBuildError('Desktop cannot load Vite on startup.');
      }
    }
  }
}

export async function buildUI(root: string, stage: string, packages: Set<string>, photos?: SamplePhotos): Promise<void> {
  const {build: vite} = await import('vite');
  const {default: react} = await import('@vitejs/plugin-react');
  await vite({
    root, configFile: false, publicDir: false, envDir: false, envPrefix: [], logLevel: 'silent',
    define: {__CUE_SAMPLE_PHOTOS__: JSON.stringify(photos ?? {})},
    resolve: {preserveSymlinks: true},
    plugins: [react(), {
      name: 'cue-inputs', enforce: 'pre',
      load(id) {
        if (path.isAbsolute(id)) recordInput(root, id, packages);
      },
    }],
    build: {outDir: path.join(stage, 'ui'), sourcemap: false, assetsInlineLimit: 0},
  });
}

export async function buildComposition(root: string, stage: string, packages: Set<string>): Promise<void> {
  const {bundle} = await import('@remotion/bundler');
  const outDir = path.join(stage, 'render');
  await bundle({
    entryPoint: checkBuildInput(root, 'remotion/index.ts'), outDir, enableCaching: false,
    // Remotion otherwise copies the whole workspace public folder, including symlinks.
    publicDir: path.join(stage, 'empty-public'),
    webpackOverride(config) {
      config.devtool = false;
      config.resolve = {...config.resolve, symlinks: false};
      config.plugins?.push({
        apply(compiler) {
          compiler.hooks.normalModuleFactory.tap('CueInputs', factory => {
            factory.hooks.afterResolve.tap('CueInputs', ({createData}) => {
              if (createData.resource) recordInput(root, createData.resource, packages);
            });
          });
        },
      });
      return config;
    },
  });
  // The prebuilt player needs no development Studio path, even after the app moves.
  const index = path.join(outDir, 'index.html');
  const html = fs.readFileSync(index, 'utf8');
  fs.writeFileSync(index, html.replace('window.remotion_cwd = ' + JSON.stringify(root), 'window.remotion_cwd = "."'));
}
