import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {DesktopLibrary} from '../shared/desktopLibrary.ts';
import {MODELS} from '../shared/assistant.ts';
import {DEFAULT_PREFERENCES, writePreferences} from '../src/desktop/preferences.ts';
import {completeWelcome, needsWelcome, welcomeChange} from '../src/desktop/welcomeState.ts';

const empty: DesktopLibrary = {projects: [], videos: []};
function storage(t: TestContext): Map<string, string> {
  const values = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return values;
}

test('the tour appears for an empty installation until dismissed', t => {
  const values = storage(t);
  const fresh = () => needsWelcome({library:empty, projectCount:0});
  assert.ok(fresh());
  assert.equal(values.size, 0);
  completeWelcome();
  assert.ok(!fresh());
  assert.equal(values.size, 1);
});

test('a library, recovery warning, old video or saved settings bypass the tour on upgrade', t => {
  const values = storage(t);
  const project = {id:'a', title:'My film', createdAt:1};
  for (const library of [
    {...empty, projects:[project]},
    {...empty, unavailable:[{id:'a', damage:{message:'Check files.'}}]},
    {...empty, videos:[{id:'v', title:'Old cut', projectId:'a', mediaIds:[], createdAt:1}]},
  ]) assert.equal(needsWelcome({library, projectCount:0}), false);
  assert.equal(needsWelcome({library:empty, projectCount:1}), false);
  values.set('cue.last', 'v');
  assert.equal(needsWelcome({library:empty, projectCount:0}), false);
  values.clear();
  writePreferences({...DEFAULT_PREFERENCES, startup:'library'});
  assert.equal(needsWelcome({library:empty, projectCount:0}), false);
});

test('only an explicit choice changes how new videos open, preserving the model when possible', () => {
  const codex = MODELS.filter(model => model.provider === 'Codex');
  const prefs = {...DEFAULT_PREFERENCES, model:codex.at(-1)!.id, allowFrames:true};
  assert.equal(welcomeChange('skip', prefs), undefined);
  assert.deepEqual(welcomeChange('manual', prefs), {view:'timeline'});
  assert.deepEqual(welcomeChange('Codex', prefs), {view:'agent', model:prefs.model});
  assert.deepEqual(welcomeChange('Codex', DEFAULT_PREFERENCES), {view:'agent', model:codex[0].id});
  assert.deepEqual(welcomeChange('Claude', prefs), {view:'agent', model:MODELS.find(model => model.provider === 'Claude')!.id});
});
