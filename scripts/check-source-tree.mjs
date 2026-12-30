// A forced add bypasses .gitignore. Inspect the actual index or committed
// trees, including a file added and then deleted between two pushes.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runGit = (args, options) => execFileSync('git', ['--no-replace-objects', ...args], {cwd, ...options});
const git = (...args) => runGit(args, {encoding: 'utf8'});
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const maxBlobSize = 1024 ** 2;
const batchLimit = 8 * maxBlobSize;
const metadataLimit = 4096;
const rootFiles = new Set([
  '.github/workflows/mac.yml', '.github/workflows/publish.yml',
  '.gitignore', 'README.md', 'index.html', 'package.json', 'package-lock.json',
  'tsconfig.json', 'remotion.config.ts', 'vite.config.ts', 'desktop/launch.c',
  'website/astro.config.mjs', 'website/package.json', 'website/package-lock.json', 'website/tsconfig.json',
]);
const websiteSource = /^website\/(?:src\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:astro|ts|tsx|css)|scripts\/[\w-][\w.-]*\.mjs)$/;
const source = /^(?:src|server|remotion|shared|scripts)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:ts|tsx|css|mjs|sh)$/;
const desktopSource = /^desktop\/(?:[\w-]+\/)*[\w-][\w.-]*\.ts$/;
const privateDirs = /^(?:.*\/)?(?:raw|videos|mezz|proxies|thumbs|out|assets|checks|node_modules|dist)\//i;
const blobNames = new Map();
const refused = new Set();
const paths = new Set();

function checkTree(entries, staged) {
  const records = entries.split('\0');
  if (records.pop() !== '') throw new Error('Truncated Git tree');
  for (const entry of records) {
    const split = entry.indexOf('\t');
    const name = entry.slice(split + 1);
    const fields = entry.slice(0, split).split(' ');
    const [mode, second, third] = fields;
    const oid = staged ? second : third;
    if (split < 0 || fields.length !== 3 || !objectId.test(oid) || !name) throw new Error('Invalid Git tree entry');
    paths.add(name);
    if (!/^100(644|755)$/.test(mode) || (staged ? third !== '0' : second !== 'blob') ||
        (!rootFiles.has(name) && !source.test(name) && !desktopSource.test(name) && !websiteSource.test(name)) || privateDirs.test(name)) {
      refused.add(name);
      continue;
    }
    if (!blobNames.has(oid)) blobNames.set(oid, new Set());
    blobNames.get(oid).add(name);
  }
}

function refuseBlob(oid) {
  for (const name of blobNames.get(oid)) refused.add(name);
}

function catFile(option, ids) {
  return runGit(['cat-file', option], {input: ids.join('\n') + '\n', maxBuffer: batchLimit});
}

function checkContents(batch) {
  const output = catFile('--batch', batch.map(blob => blob.oid));
  let offset = 0;
  for (const {oid, header, size} of batch) {
    // Git frames raw content by byte length. Decode only after checking both boundaries.
    const start = offset + header.length;
    const end = start + size;
    if (!output.subarray(offset, start).equals(header) || output[end] !== 10) {
      throw new Error('Invalid Git blob record for ' + oid);
    }
    const content = output.toString('utf8', start, end);
    if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(content) ||
        /data:(?:video|audio|image)\/[\w.+-]+;base64,\S{90}|[a-zA-Z0-9+/]{512}/.test(content)) {
      refuseBlob(oid);
    }
    offset = end + 1;
  }
  if (offset !== output.length) throw new Error('Unexpected trailing Git blob data');
}

function* blobMetadata() {
  const ids = [...blobNames.keys()];
  // Bound metadata requests too, even when every file is tiny.
  for (let i = 0; i < ids.length; i += metadataLimit) {
    const chunk = ids.slice(i, i + metadataLimit);
    const lines = catFile('--batch-check', chunk).toString('utf8').split('\n');
    if (lines.pop() !== '' || lines.length !== chunk.length) throw new Error('Invalid Git blob count');
    for (const [index, oid] of chunk.entries()) {
      const match = /^([0-9a-f]+) blob (0|[1-9]\d*)$/.exec(lines[index]);
      if (!match || match[1] !== oid) throw new Error('Invalid Git blob metadata for ' + oid);
      yield {oid, header: Buffer.from(lines[index] + '\n'), size: Number(match[2])};
    }
  }
}

function checkBlobs() {
  let batch = [];
  let bytes = 0;
  for (const blob of blobMetadata()) {
    if (blob.size > maxBlobSize) {
      refuseBlob(blob.oid);
      continue;
    }
    const length = blob.header.length + blob.size + 1;
    if (bytes + length > batchLimit) {
      checkContents(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(blob);
    bytes += length;
  }
  if (batch.length) checkContents(batch);
}

function pushTips() {
  // Git sends one update per line. Deleting a remote ref sends no new objects.
  const lines = readFileSync(0, 'utf8').split('\n');
  if (lines.pop() !== '') throw new Error('Truncated Git ref update');
  return lines.map(line => {
    const [local, oid, remote, previous, extra] = line.split(' ');
    if (!local || !remote || extra !== undefined || /[\0\t\r]/.test(line) ||
        !objectId.test(oid) || !objectId.test(previous) || oid.length !== previous.length ||
        (local === '(delete)') !== /^0+$/.test(oid)) throw new Error('Invalid Git ref update');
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

checkBlobs();
if (!paths.size || refused.size) {
  console.error('Expected editor or website source only. Check the following paths before publishing.', [...refused]);
  process.exitCode = 1;
} else {
  console.log('Checked ' + paths.size + ' source paths ' + scope + '. All are text, with no project folders or embedded media.');
}
