// A forced add bypasses .gitignore. Inspect the actual index or committed
// trees, including a file added and then deleted between two pushes.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {cwd, encoding: 'utf8'});
const rootFiles = new Set([
  '.gitignore', 'README.md', 'index.html', 'package.json', 'package-lock.json',
  'tsconfig.json', 'remotion.config.ts', 'vite.config.ts',
]);
const source = /^(?:src|server|remotion|shared|scripts)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:ts|tsx|css|mjs|sh)$/;
const desktopSource = /^desktop\/(?:[\w-]+\/)*[\w-][\w.-]*\.ts$/;
const privateDirs = /^(?:.*\/)?(?:raw|videos|mezz|proxies|thumbs|out|assets|checks|node_modules|dist)\//i;
const safeBlobs = new Set();
const refused = new Set();
const paths = new Set();

function checkTree(entries, staged) {
  for (const entry of entries.split('\0')) {
    if (!entry) continue;
    const split = entry.indexOf('\t');
    const name = entry.slice(split + 1);
    const [mode, second, third] = entry.slice(0, split).split(' ');
    const oid = staged ? second : third;
    paths.add(name);
    if (!/^100(644|755)$/.test(mode) || (staged ? third !== '0' : second !== 'blob') ||
        (!rootFiles.has(name) && !source.test(name) && !desktopSource.test(name)) || privateDirs.test(name)) {
      refused.add(name);
      continue;
    }
    if (safeBlobs.has(oid)) continue;
    if (Number(git('cat-file', '-s', oid)) > 1024 ** 2) {
      refused.add(name);
      continue;
    }
    const content = git('cat-file', 'blob', oid);
    if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(content) ||
        /data:(?:video|audio|image)\/[\w.+-]+;base64,\S{90}|[a-zA-Z0-9+/]{512}/.test(content)) {
      refused.add(name);
      continue;
    }
    safeBlobs.add(oid);
  }
}

function pushTips() {
  // Git sends one update per line. Deleting a remote ref sends no new objects.
  const lines = readFileSync(0, 'utf8').split('\n').filter(Boolean);
  return lines.map(line => {
    const oid = line.split(' ')[1];
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw new Error('Invalid Git ref update');
    return oid;
  }).filter(oid => !/^0+$/.test(oid));
}

const mode = process.argv[2];
let scope = 'in the index';
if (!mode) {
  checkTree(git('ls-files', '--stage', '-z'), true);
} else if (mode === '--history' || mode === '--pre-push') {
  const tips = mode === '--pre-push' ? pushTips() : ['HEAD'];
  if (!tips.length) process.exit(0);
  const commits = tips.map(tip => git('rev-parse', '--verify', tip + '^{commit}').trim());
  const trees = new Set(git('log', '--format=%T', ...commits, '--').trim().split('\n'));
  for (const tree of trees) checkTree(git('ls-tree', '-r', '-z', tree), false);
  scope = 'across ' + trees.size + ' committed ' + (trees.size === 1 ? 'tree' : 'trees');
} else {
  throw new Error('Expected --history, --pre-push or no arguments.');
}

if (!paths.size || refused.size) {
  console.error('Expected editor source only. Check the following paths before publishing.', [...refused]);
  process.exitCode = 1;
} else {
  console.log('Checked ' + paths.size + ' editor paths ' + scope + '. All are text, with no project folders or embedded media.');
}
