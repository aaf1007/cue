// Run only fixtures that work without the desktop host, a personal browser or a live provider.
import {execFileSync} from 'node:child_process';
import {accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync} from 'node:fs';
import path from 'node:path';

const root = realpathSync(path.resolve(import.meta.dirname, '..'));
const chrome = path.join(root, 'dist/desktop/browser/chrome-headless-shell');
// cdp.mjs otherwise falls back to the installed Chrome. Fail before starting any tests.
try {
  if (realpathSync(chrome) !== chrome || !statSync(chrome).isFile()) throw new Error('Expected a regular file');
  accessSync(chrome, constants.X_OK);
} catch (cause) {
  throw new Error('Background checks need Cue’s bundled headless shell. Run npm run build:desktop first.', {cause});
}

const suites = [
  'cutPlayback', 'desktopSaveFailure', 'desktopRecoveryUi', 'start-over', 'secondaryPreview',
  'motionInspector', 'motionReview', 'motionStage', 'render-motion', 'sceneGradient', 'skillLibraryUi', 'requestImages',
  'offline-exports', 'welcome', 'welcomeState', 'creatorWorkspace', 'teamControls',
];

const home = realpathSync(mkdtempSync('/tmp/cue-background-'));
function run(...args) {
  execFileSync(process.execPath, args, {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      PATH: process.env.PATH, LANG: 'en_US.UTF-8', HOME: home, TMPDIR: home,
      STUDIO_CHROME: chrome, CUE_MOTION_BROWSER: '1', CUE_TEST_OFFLINE: '1', CUE_HEADLESS_ONLY: '1',
    },
  });
}

try {
  if (process.argv.includes('--direction')) {
    run('scripts/check-desktop-skills.mjs', '--headless');
    run('scripts/check-directing.mjs', '--headless', '--export');
    run('scripts/check-reference-chat.mjs', '--headless');
    run('scripts/check-desktop-motion.mjs', '--headless', '--direct', '--agent', '--unseen', '--export');
    run('scripts/check-desktop-motion.mjs', '--headless', '--conversation');
  } else {
    run('--test', '--test-concurrency=3', ...suites.map(name => 'scripts/' + name + '.test.ts'));
    run('scripts/check-creator-workspace.mjs', '--staged');
    run('scripts/check-hook-review.mjs', '--export');
    run('scripts/check-teams.mjs', '--export');
    run('scripts/verify-editor.mjs', '--workspaces', '--uncached-history');
    run('scripts/check-offline-render.mjs', '--staged');
  }
} finally {
  rmSync(home, {recursive: true, force: true, maxRetries: 5});
}
