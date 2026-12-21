// Check the Git index itself. A forced add bypasses .gitignore, and a file
// on disk may differ from the version being committed.
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'});
const rootFiles = new Set([
  '.gitignore', 'README.md', 'index.html', 'package.json', 'package-lock.json',
  'tsconfig.json', 'remotion.config.ts', 'vite.config.ts',
]);
const source = /^(?:src|server|remotion|shared|scripts)\/(?:[\w-]+\/)*[\w.-]+\.(?:ts|tsx|css|mjs|sh)$/;
const privateDirs = /^(?:.*\/)?(?:raw|videos|mezz|proxies|thumbs|out|assets|checks|node_modules|dist)\//i;
const staged = git('ls-files', '--stage', '-z').split('\0').filter(Boolean);
const refused = [];
for (const entry of staged) {
  const [mode, oid, stage, name] = entry.split(/[ \t]/, 4);
  if (!/^100(644|755)$/.test(mode) || stage !== '0' || entry.split('\t')[1] !== name ||
      (!rootFiles.has(name) && !source.test(name)) || privateDirs.test(name)) {
    refused.push(entry.split('\t')[1]);
    continue;
  }
  if (Number(git('cat-file', '-s', oid)) > 1024 ** 2) {
    refused.push(name);
    continue;
  }
  const content = git('cat-file', 'blob', oid);
  if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(content) ||
      /data:(?:video|audio|image)\/[\w.+-]+;base64,\S{90}|[a-zA-Z0-9+/]{512}/.test(content)) {
    refused.push(name);
  }
}
if (!staged.length || refused.length) {
  console.error('Expected an editor-only source tree. Check the following paths before committing.', refused);
  process.exitCode = 1;
} else {
  console.log('Checked ' + staged.length + ' staged editor files. All are text, with no project folders or embedded media.');
}
