import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'cue-share-mask-')));
Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state')});
const {setDesktopMediaOwners} = await import('../server/paths.ts');
const {currentShare, startShare, stopShare} = await import('../server/share.ts');
const {registerSourcePrivacy} = await import('../server/sourcePrivacy.ts');
after(async () => {
  stopShare();
  await fs.rm(root, {recursive: true, force: true});
});

const ids = ['family', 'first', 'second', 'other'];
setDesktopMediaOwners(new Map(ids.map(id => [id, id === 'other' ? id : 'family'])));
for (const id of ids) await fs.mkdir(path.join(root, 'videos', id, 'out'), {recursive: true});
const file = 'out/Story.mp4';
const absolute = path.join(root, 'videos', 'first', file);
await fs.writeFile(absolute, 'a test movie');
// A sparse stream large enough to keep part of it outside the loopback socket buffer.
const size = 64 * 1024 ** 2;
await fs.truncate(absolute, size);
const cut: EditDoc = {...emptyEdit(), clips: [{id: 'a', src: 'raw/Story.mov', in: 0, out: 5}]};
const masked = {...cut, clips: [{...cut.clips[0], blur: [{x: 0.4, y: 0.2, w: 0.2, h: 0.1, from: 1, to: 2}]}]};

test('a new sibling mask interrupts an active phone download, other projects and plain saves leave it alone', async t => {
  const share = await startShare('first', file, {host: '127.0.0.1'});
  t.after(stopShare);
  const request = http.get(share.url + 'video.mp4?save', {agent: false});
  const [stream]: [http.IncomingMessage] = await once(request, 'response') as [http.IncomingMessage];
  t.after(() => {stream.destroy();});
  assert.equal(stream.statusCode, 200);
  let received = 0;
  stream.on('data', chunk => {
    received += chunk.length;
    if (received === chunk.length) stream.pause();
  });
  await once(stream, 'data');
  await registerSourcePrivacy('other', masked);
  await registerSourcePrivacy('first', cut);
  assert.deepEqual(currentShare(), share);
  const closed = new Promise<void>(resolve => stream.once('close', resolve));
  stream.on('error', error => assert.equal((error as NodeJS.ErrnoException).code, 'ECONNRESET'));
  await registerSourcePrivacy('second', masked);
  stream.resume();
  await closed;
  assert.equal(stream.complete, false);
  assert.ok(received > 0 && received < size);
  assert.equal(currentShare(), null);
  await assert.rejects(startShare('first', file, {host: '127.0.0.1'}), /review/i);
});
