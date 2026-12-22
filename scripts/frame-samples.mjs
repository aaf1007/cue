// Make the projects preview-check.mjs compares, in the temporary library of verify-editor.mjs only.
// Run through npm run verify:editor -- --compare-frames.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {HOST, PORT, REPO, VIDEOS, checkStub} from '../server/paths.ts';

checkStub();
assert.notEqual(PORT, 4317);
// Real paths, so neither the library nor its videos folder can be a link to footage somewhere else.
const name = path.basename(REPO);
assert.ok(name.startsWith('cue-check-'), 'Run this through npm run verify:editor -- --compare-frames.');
assert.equal(fs.realpathSync(VIDEOS), path.join(fs.realpathSync(os.tmpdir()), name, 'videos'), 'Not a temporary test library');
const origin = 'http://' + HOST + ':' + PORT;
assert.equal((await fetch(origin + '/api/chat/stub').then(r => r.json())).stub, true);

// A new folder each time: nothing in it to reuse or overwrite, and a failed setup adds no projects.
const staging = fs.mkdtempSync(path.join(REPO, 'samples-'));
const shell = spawn('sh', ['-c', 'dir=$1; . "$2"', 'frame-samples', staging, path.join(import.meta.dirname, 'sandbox-samples.sh')],
  {stdio: ['ignore', 'inherit', 'inherit']});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shell.kill();
    process.exit(1);
  });
}
const [code, signal] = await once(shell, 'exit');
assert.equal(code, 0, 'Sample generation failed with ' + (signal ?? code));

const projects = fs.readdirSync(path.join(staging, 'videos'));
assert.equal(projects.length, 15);
for (const project of projects) {
  const target = path.join(VIDEOS, project);
  assert.equal(fs.lstatSync(target, {throwIfNoEntry: false}), undefined, project + ' already exists');
  fs.renameSync(path.join(staging, 'videos', project), target);
  // The server reads a missing project as an empty cut, which would leave no frames to compare.
  const response = await fetch(origin + '/api/project/' + project);
  assert.ok(response.ok, project + ' failed to load with ' + response.status);
  const {edit, media} = await response.json();
  assert.equal(edit.version, 2);
  assert.ok(edit.clips.length > 0, project + ' has no clips');
  assert.deepEqual(media.map(item => item.src), ['raw/black.mp4'], project + ' has no readable footage');
}
console.log('Made ' + projects.length + ' sample projects for the frame comparison.');
