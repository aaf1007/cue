// A page that Back returns to loads again, and what it still held in memory is never saved, kept or asked about.
import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyEdit} from '../shared/types.ts';

const page = new EventTarget();
const stored = new Map<string, string>();
const sent: string[] = [];
let answers = false;
let loads = 0;
const cover = {className: '', textContent: '', setAttribute() {}};
Object.assign(globalThis, {
  window: page,
  document: {getElementById: () => ({style: {}}), createElement: () => cover, body: {appendChild: (el: unknown) => el}},
  location: {reload: () => loads++},
  fetch: async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url}`);
    if (!answers) throw new TypeError('Failed to fetch');
    return new Response('{}');
  },
});
Object.defineProperty(globalThis, 'sessionStorage', {configurable: true, value: {
  getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, text: string) => stored.set(key, text), removeItem: (key: string) => stored.delete(key),
}});

// Loaded once there is a window to listen on.
const {api} = await import('../src/api.ts');
const {forgetDraft, keepDraft, readDraft} = await import('../src/ideaRecovery.ts');
const {dropRecovery, readRecovery, stashRecovery} = await import('../src/reloadRecovery.ts');
const {onStay, startingOver} = await import('../src/startOver.ts');

const show = (persisted: boolean): boolean => page.dispatchEvent(Object.assign(new Event('pageshow'), {persisted}));
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((next) => setTimeout(next, 10));
  assert.ok(done());
};

test('a page back as it was left waits for the server, loads again and touches nothing meanwhile', async () => {
  let heard = 0;
  for (const type of ['beforeunload', 'pagehide']) page.addEventListener(type, () => heard++); // the editor's and the board's
  const leave = (): void => ['beforeunload', 'pagehide'].forEach((type) => page.dispatchEvent(new Event(type)));

  show(false); // an ordinary load
  leave();
  assert.equal(heard, 2);
  assert.equal(startingOver(), false);

  const edit = {...emptyEdit(), notes: 'kept by a later page'};
  const doc = {version: 1 as const, ideas: []};
  // A tab with no room for its changes: they are only in the page, which goes on with them.
  let stayed = 0;
  onStay(() => stayed++);
  const keep = stored.set;
  stored.set = () => {
    throw new Error('QuotaExceededError');
  };
  page.addEventListener('pagehide', () => stashRecovery({project: 'coffee', base: 'h1', edit}), {once: true});
  leave();
  stored.set = keep;
  show(true);
  assert.deepEqual([startingOver(), stayed, loads], [false, 1, 0]);
  leave(); // nothing unsaved this time
  heard = 2;

  stashRecovery({project: 'coffee', base: 'h1', edit});
  keepDraft({doc, base: 'h1'});
  show(true);
  assert.equal(startingOver(), true);
  leave();
  assert.equal(heard, 2, 'asked or kept its old changes on the way out');
  dropRecovery('coffee'); // as an old save's answer does
  forgetDraft();
  assert.ok(readRecovery('coffee', emptyEdit()) && readDraft());
  await assert.rejects(api.saveEdit('coffee', edit, 'h0'), /opening again/);
  await assert.rejects(api.saveIdeas(doc, 'h0'), /opening again/);

  await until(() => cover.textContent.includes('isn’t answering'));
  assert.equal(loads, 0, 'a load now would end on the browser\'s error page');
  answers = true;
  await until(() => loads === 1);
  assert.deepEqual(sent.filter((request) => !request.startsWith('GET ')), []);
});
