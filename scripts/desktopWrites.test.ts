import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('recovery and writes to sibling videos take turns without delaying another project, including after failure', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'cue-write-')));
  t.after(() => rm(root, {recursive: true, force: true}));
  Object.assign(process.env, {CUE_DESKTOP_ROOT: root, STUDIO_REPO: root, STUDIO_STATE: path.join(root, 'state')});
  const {setDesktopMediaOwners} = await import('../server/paths.ts');
  const {withProjectWrite} = await import('../server/desktopWrites.ts');
  const ids = new Map([['a', 'p'], ['b', 'p'], ['p', 'p'], ['other', 'other']]);
  setDesktopMediaOwners(ids);
  const order: string[] = [];
  let finish!: () => void;
  const saving = new Promise<void>(resolve => {finish = resolve;});
  const save = withProjectWrite('a', async () => {
    order.push('save');
    await saving;
  });
  const recovery = withProjectWrite('p', async () => {
    order.push('recover');
    throw new Error('broken');
  });
  const sibling = withProjectWrite('b', async () => order.push('write'));
  await withProjectWrite('other', async () => order.push('independent'));
  await setImmediate();
  assert.deepEqual(order, ['save', 'independent']);
  finish();
  await assert.rejects(recovery, /broken/);
  assert.deepEqual(await Promise.all([save, sibling]), [undefined, 4]);
  assert.deepEqual(order, ['save', 'independent', 'recover', 'write']);

  const first = withProjectWrite('a', async () => {
    setDesktopMediaOwners(new Map([...ids, ['b', 'other']]));
  });
  const late = withProjectWrite('b', async () => order.push('wrong owner'));
  await first;
  await assert.rejects(late, /project changed/i);
  assert.ok(!order.includes('wrong owner'));
});
