import assert from 'node:assert/strict';
import test, {afterEach, beforeEach, mock} from 'node:test';
import {emptyEdit} from '../shared/types.ts';
import {draftUsesRecording, dropRecovery, keepUnlessSaved, leftover, readRecovery, recoverable, savedDraft, stashClosed, stashRecovery, stillUnsaved, trackDraft} from '../src/reloadRecovery.ts';

const project = 'video-one';
const disk = emptyEdit();
const first = {project, base: 'before', edit: {...disk, notes: 'first'}};
const last = {...first, edit: {...disk, notes: 'last'}};
const saved = {project, edit: first.edit, hash: 'after'};
const editor = {};

test('removal checks older and in-memory drafts without consuming them', () => {
  const src = 'raw/Take.MOV';
  const edit = {...disk, clips: [{id: 'a', src, in: 0, out: 2}]};
  stashRecovery({...last, older: {edit, base:'before'}});
  assert.ok(draftUsesRecording(project, 'raw/take.mov'));
  assert.ok(!draftUsesRecording(project, 'raw/nonmatch.mov'));
  assert.ok(!draftUsesRecording('another', src));
  assert.deepEqual(recoverable(), [project]);
  dropRecovery(project);
  assert.equal(draftUsesRecording(project, src), false);
  leftover.set(project, {edit, recovered:true, order:1, base:'before'});
  assert.ok(draftUsesRecording(project, src));
});

const local = new Map<string, string>();
const session = new Map<string, string>();
let writes = 0;

function storage(entries: Map<string, string>): Storage {
  return {
    get length() { return entries.size; },
    clear: () => entries.clear(),
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem(key: string, text: string) {
      if (entries === local) writes++;
      entries.set(key, text);
    },
    removeItem: (key: string) => entries.delete(key),
  };
}

beforeEach(() => {
  mock.timers.enable({apis: ['setTimeout', 'Date']});
  Object.defineProperties(globalThis, {
    location: {configurable: true, value: new URL('cue://app/')},
    localStorage: {configurable: true, value: storage(local)},
    sessionStorage: {configurable: true, value: storage(session)},
  });
  local.clear();
  session.clear();
  leftover.clear();
  writes = 0;
});

afterEach(() => {
  dropRecovery(project);
  dropRecovery('video-two');
  mock.timers.reset();
});

// A new renderer has neither the previous module's maps nor its session storage.
async function reopen(): Promise<typeof import('../src/reloadRecovery.ts')> {
  session.clear();
  return import('../src/reloadRecovery.ts?restart=' + ++restart);
}
let restart = 0;

test('a crash before the first autosave leaves the original base for the conflict banner', async () => {
  trackDraft(first, editor);
  const next = await reopen();
  assert.deepEqual(next.recoverable(), [project]);
  assert.deepEqual(next.readRecovery(project, last.edit), first);
  assert.deepEqual((await reopen()).readRecovery(project, disk), first);
});

test('continuous drags checkpoint the latest edit periodically and flush at pagehide', async () => {
  trackDraft(first, editor);
  for (let i = 0; i < 40; i++) {
    trackDraft({...first, edit: {...disk, notes: String(i)}}, editor);
    mock.timers.tick(16);
  }
  assert.ok(writes >= 2 && writes <= 6, String(writes));
  trackDraft(last, editor);
  stashRecovery(last);
  mock.timers.tick(1000);
  assert.deepEqual((await reopen()).readRecovery(project, disk), last);
});

test('a save racing a newer edit advances its base without discarding it', async () => {
  trackDraft(first, editor);
  trackDraft(last, editor);
  savedDraft(saved, editor);
  assert.deepEqual((await reopen()).readRecovery(project, first.edit), {...last, base: saved.hash});
  savedDraft({...saved, edit: last.edit}, editor);
  mock.timers.tick(1000);
  assert.deepEqual(recoverable(), []);
});

for (const action of ['load disk', 'save', 'undo'] as const) {
  test(action + ' does not resurrect a discarded change after the throttle expires', async () => {
    trackDraft(first, editor);
    trackDraft(last, editor);
    if (action === 'undo') trackDraft({...first, edit: disk}, editor);
    if (action === 'load disk') dropRecovery(project);
    if (action === 'save') savedDraft({...saved, edit: last.edit}, editor);
    mock.timers.tick(1000);
    assert.equal((await reopen()).readRecovery(project, disk), null);
    assert.deepEqual(recoverable(), []);
  });
}

for (const success of [true, false]) {
  test('switching away and back fences an old ' + (success ? 'success' : 'failure'), async () => {
    trackDraft(first, editor);
    trackDraft(last, editor);
    let answer!: (saved: boolean) => void;
    const pending = new Promise<boolean>(resolve => { answer = resolve; });
    const kept = keepUnlessSaved(project, () => ({...last, recovered: false}), pending);
    assert.deepEqual((await reopen()).readRecovery(project, disk), last);
    trackDraft({...first, project: 'video-two'}, {});
    const next = {...first, base: 'changed outside'};
    trackDraft(next, {});
    if (success) savedDraft({...saved, edit: last.edit}, editor);
    answer(success);
    assert.equal(await kept, false);
    assert.equal(leftover.has(project), false);
    stashClosed();
    mock.timers.tick(1000);
    const reopened = await reopen();
    assert.deepEqual(reopened.readRecovery(project, disk), next);
    assert.deepEqual(reopened.recoverable(), [project, 'video-two']);
  });
}

test('a rapid reopen while storage is full still offers the most recent edit awaiting a save', async () => {
  trackDraft(first, editor);
  localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  trackDraft(last, editor);
  const kept = keepUnlessSaved(project, () => ({...last, recovered: false}), Promise.resolve(false));
  assert.deepEqual(readRecovery(project, disk), last);
  trackDraft(last, {});
  assert.equal(await kept, false);
});

test('a failed close with full storage keeps the last checkpoint and the latest edit for retry', async () => {
  trackDraft(first, editor);
  localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  trackDraft(last, editor);
  assert.equal(await keepUnlessSaved(project, () => ({...last, recovered: false}), Promise.resolve(false)), true);
  const retry = leftover.get(project);
  assert.equal(retry?.edit, last.edit);
  assert.equal(retry?.recovered, true, 'ask on reopen, even if the server hash is unchanged');
  assert.deepEqual((await reopen()).readRecovery(project, disk), first);
  localStorage.setItem = storage(local).setItem;
  stashClosed();
  assert.deepEqual((await reopen()).readRecovery(project, disk), last);
});

test('inaccessible storage cannot prevent a save or discard work from memory', async () => {
  const blocked = (): never => { throw new DOMException('blocked', 'SecurityError'); };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(globalThis, name, {configurable: true, get: blocked});
  }
  trackDraft(first, editor);
  assert.equal(await keepUnlessSaved(project, () => ({...first, recovered: true})), true);
  assert.equal(leftover.get(project)?.edit, first.edit);
  assert.deepEqual(recoverable(), []);
  assert.equal(readRecovery(project, disk), null);
  savedDraft(saved, editor);
});

test('malformed and cross-video entries never reach the banner', () => {
  stashRecovery(first);
  const [key] = local.keys();
  for (const text of ['{', 'null', JSON.stringify({...last, project: 'elsewhere'}), JSON.stringify({...last, edit: {version: 2, texts: []}})]) {
    local.set(key, text);
    assert.equal(stillUnsaved(project, disk), false);
    assert.equal(readRecovery(project, disk), null);
    assert.equal(local.size, 0);
  }
});

test('a browser tab keeps its existing session-only behavior', () => {
  Object.defineProperty(globalThis, 'location', {value: new URL('https://app/')});
  trackDraft(first, editor);
  assert.deepEqual(recoverable(), []);
  stashRecovery(first);
  assert.equal(session.size, 1);
  assert.equal(local.size, 0);
  savedDraft(saved, editor);
  assert.equal(session.size, 0);
});
