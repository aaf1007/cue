import test, {beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {closing, dropStashed, keepUnlessSaved, leftover, outgrowsKeepalive, stashClosed, stashRecovery, takeRecovery} from '../src/reloadRecovery.ts';
import {orderEdit} from '../shared/texts.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const LIMIT = 64 * 1024;
const project = 'morning-run';
const disk: EditDoc = {...emptyEdit(), clips: [{id: 'c1', src: 'raw/run.mp4', in: 0, out: 2}]};
const edit: EditDoc = {...disk, clips: [...disk.clips, {id: 'c2', src: 'raw/run.mp4', in: 0, out: 2}]};
const older: EditDoc = {...disk, notes: 'an older draft'};

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string): string | null => stored.get(key) ?? null,
  setItem: (key: string, value: string): void => void stored.set(key, value),
  removeItem: (key: string): void => void stored.delete(key),
};
const setStorage = (descriptor: PropertyDescriptor): void => {
  Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, ...descriptor});
};
const refuse = (): never => {
  throw new Error('storage refused');
};

// Put any text where the project's recovery is kept.
function plant(text: string): void {
  stashRecovery({project, base: 'h1', edit});
  const [key] = stored.keys();
  stored.set(key, text);
}

function ofSize(bytes: number, notes = ''): EditDoc {
  const doc = {...emptyEdit(), notes};
  return {...doc, notes: notes + 'a'.repeat(bytes - Buffer.byteLength(JSON.stringify(doc)))};
}

// Close an editor on this cut with its save still out; answer() is what became of that save.
function closeEditor(cut: EditDoc, name = project): {answer: (saved: boolean) => void; kept: Promise<boolean>} {
  let answer!: (saved: boolean) => void;
  const save = new Promise<boolean>((resolve) => {
    answer = resolve;
  });
  return {answer, kept: keepUnlessSaved(name, () => ({edit: cut, base: 'h1', recovered: false}), save)};
}

beforeEach(() => {
  setStorage({value: storage});
  dropStashed();
  stored.clear();
  leftover.clear();
  closing.clear();
});

test('the keepalive limit counts UTF-8 bytes, 64 KiB included', () => {
  assert.equal(outgrowsKeepalive(emptyEdit()), false);
  for (const notes of ['', 'é'.repeat(20_000), '漢'.repeat(20_000), '🎬'.repeat(15_000)]) {
    const largest = ofSize(LIMIT, notes);
    assert.equal(Buffer.byteLength(JSON.stringify(largest)), LIMIT);
    assert.equal(outgrowsKeepalive(largest), false);
    const over = ofSize(LIMIT + 1, notes);
    if (notes) assert.ok(JSON.stringify(over).length < LIMIT);
    assert.equal(outgrowsKeepalive(over), true);
  }
});

test('an unsaved cut comes back once, with the version it was based on', () => {
  stashRecovery({project, base: 'h1', edit});
  assert.deepEqual(takeRecovery(project, disk), {project, base: 'h1', edit});
  assert.equal(stored.size, 0);
  assert.equal(takeRecovery(project, disk), null);
});

test('a cut the disk already has is not recovered, whatever its key order', () => {
  stashRecovery({project, base: 'h1', edit});
  const {clips, texts, ...rest} = orderEdit(edit);
  assert.equal(takeRecovery(project, {texts, clips, ...rest}), null);
  assert.equal(stored.size, 0);
});

test('a newer disk version is left alone and the old base still tells them apart', () => {
  const newer: EditDoc = {...disk, notes: 'written since'};
  const before = structuredClone(newer);
  stashRecovery({project, base: 'h1', edit});
  assert.deepEqual(takeRecovery(project, newer), {project, base: 'h1', edit});
  assert.deepEqual(newer, before);
});

test('only the latest cut is kept', () => {
  stashRecovery({project, base: 'h1', edit: disk});
  stashRecovery({project, base: 'h2', edit});
  assert.equal(stored.size, 1);
  assert.equal(takeRecovery(project, disk)?.base, 'h2');
});

test('a page that comes back drops what it stored, not what an earlier load left', () => {
  stored.set('studio.recovery.other', JSON.stringify({project: 'other', base: 'h1', edit}));
  stashRecovery({project, base: 'h1', edit});
  dropStashed();
  assert.equal(takeRecovery(project, disk), null);
  assert.deepEqual(takeRecovery('other', disk), {project: 'other', base: 'h1', edit});
});

test('a page that comes back leaves what a later page kept for the same project', () => {
  stashRecovery({project, base: 'h1', edit: older});
  const [key] = stored.keys();
  stored.set(key, JSON.stringify({project, base: 'h2', edit}));
  dropStashed();
  assert.deepEqual(takeRecovery(project, disk), {project, base: 'h2', edit});
});

test("a closed editor's unsaved cut is offered only when the later cut got through", () => {
  const both = {project, base: 'h1', edit, older: {base: 'h0', edit: older}};
  stashRecovery(both);
  assert.deepEqual(takeRecovery(project, disk), {project, base: 'h1', edit});
  assert.equal(takeRecovery(project, disk), null);
  stashRecovery(both);
  assert.deepEqual(takeRecovery(project, edit), {project, base: 'h0', edit: older});
  assert.equal(stored.size, 0);
  stashRecovery({...both, older: {base: 'h0', edit}});
  assert.equal(takeRecovery(project, edit), null);
  plant(JSON.stringify({...both, older: {base: 3, edit: older}}));
  assert.equal(takeRecovery(project, edit), null);
});

test('closed editors: a failed save and one still out are both stored when the page is left', async () => {
  const failed = closeEditor(edit);
  failed.answer(false);
  assert.equal(await failed.kept, true);
  const pending = closeEditor(older, 'other');
  stashClosed();
  assert.deepEqual(takeRecovery(project, disk), {project, base: 'h1', edit});
  assert.deepEqual(takeRecovery('other', disk), {project: 'other', base: 'h1', edit: older});
  pending.answer(true);
  assert.equal(await pending.kept, false);
  assert.deepEqual([...leftover.keys()], [project]);
  assert.equal(closing.size, 0);
});

test('a closed editor that saved leaves nothing to store', async () => {
  const {answer, kept} = closeEditor(edit);
  answer(true);
  assert.equal(await kept, false);
  stashClosed();
  assert.equal(stored.size, 0);
});

test('left and reopened quickly: an older save that fails last does not replace the later cut', async () => {
  const first = closeEditor(older);
  const second = closeEditor(edit);
  second.answer(false);
  assert.equal(await second.kept, true);
  first.answer(false);
  assert.equal(await first.kept, false);
  stashClosed();
  assert.deepEqual(takeRecovery(project, disk)?.edit, edit);
});

test('left and reopened quickly: the later save still out is stored over the older failure', async () => {
  const first = closeEditor(older);
  const second = closeEditor(edit);
  first.answer(false);
  assert.equal(await first.kept, true);
  stashClosed();
  assert.deepEqual(takeRecovery(project, disk)?.edit, edit);
  second.answer(true);
  assert.equal(await second.kept, false);
  assert.deepEqual(leftover.get(project)?.edit, older); // never saved: asked about at the next open
});

test('a cut closed while its banner asked is kept at once, over an older save still out', async () => {
  const first = closeEditor(older);
  const kept = keepUnlessSaved(project, () => ({edit, base: 'h0', recovered: true}));
  assert.equal(leftover.get(project)?.recovered, true);
  stashClosed();
  assert.deepEqual(takeRecovery(project, disk), {project, base: 'h0', edit});
  assert.equal(await kept, true);
  first.answer(false);
  assert.equal(await first.kept, false);
  assert.deepEqual(leftover.get(project)?.edit, edit);
});

test('the base is read when the save fails, after an earlier save has moved it', async () => {
  let base = 'h1';
  const kept = keepUnlessSaved(project, () => ({edit, base, recovered: false}), Promise.resolve(false));
  base = 'h2';
  await kept;
  assert.equal(leftover.get(project)?.base, 'h2');
});

test("another project's cut is never handed over", () => {
  stashRecovery({project: 'other', base: 'h1', edit});
  assert.equal(takeRecovery(project, disk), null);
  assert.equal(takeRecovery('other', disk)?.project, 'other');
  plant(JSON.stringify({project: 'other', base: 'h1', edit}));
  assert.equal(takeRecovery(project, disk), null);
});

test('malformed entries are refused and removed', () => {
  const entry = (over: object): string => JSON.stringify({project, base: 'h1', edit, ...over});
  const {texts: _texts, ...noTexts} = edit;
  for (const text of [
    '', '{', 'null', '7', '[]', '{}',
    entry({base: 3}), entry({edit: null}), entry({edit: 'cut'}), entry({edit: noTexts}),
    entry({edit: {...edit, version: 1}}), entry({edit: {...edit, clips: 'c1'}}),
    entry({edit: {...edit, clips: [{id: 'c1', in: 0, out: 1}]}}),
    entry({edit: {...edit, clips: [{src: 'raw/run.mp4', in: 0, out: 1}]}}),
  ]) {
    plant(text);
    assert.equal(takeRecovery(project, disk), null, text);
    assert.equal(stored.size, 0, text);
  }
});

test('odd values are repaired as they are when read from disk', () => {
  plant(JSON.stringify({project, base: 'h1', edit: {...edit, fps: '30', clips: [{...edit.clips[0], in: '0.5'}]}}));
  const recovered = takeRecovery(project, disk)?.edit;
  assert.equal(recovered?.fps, 30);
  assert.equal(recovered?.clips[0].in, 0.5);
});

test('storage that is off, missing or full never throws', () => {
  for (const descriptor of [
    {get: refuse}, {value: undefined}, {value: {getItem: refuse, setItem: refuse, removeItem: refuse}},
  ]) {
    setStorage({value: storage});
    stashRecovery({project, base: 'h1', edit}); // so there is one to drop
    leftover.set(project, {edit, base: 'h1', recovered: false, order: 0});
    setStorage(descriptor);
    assert.doesNotThrow(() => stashRecovery({project, base: 'h1', edit}));
    assert.doesNotThrow(stashClosed);
    assert.doesNotThrow(dropStashed);
    assert.equal(takeRecovery(project, disk), null);
    assert.equal(outgrowsKeepalive(ofSize(LIMIT + 1)), true);
    assert.deepEqual(leftover.get(project)?.edit, edit); // still in memory
  }
});

test('a cut storage has no room for does not stop the others', () => {
  leftover.set('huge', {edit: older, base: 'h1', recovered: false, order: 0});
  leftover.set(project, {edit, base: 'h1', recovered: false, order: 0});
  setStorage({value: {...storage, setItem: (key: string, value: string): void => (key.endsWith('huge') ? refuse() : storage.setItem(key, value))}});
  stashClosed();
  assert.equal(takeRecovery('huge', disk), null);
  assert.deepEqual(takeRecovery(project, disk)?.edit, edit);
});
