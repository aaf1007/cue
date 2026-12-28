import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {MODELS} from '../shared/assistant.ts';
import {DEFAULT_PREFERENCES, readPreferences, writePreferences, type Preferences} from '../src/desktop/preferences.ts';

// Never use the test runner's own browser storage.
function storage(t: TestContext, raw: string | null = null) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = {
    raw,
    getItem: () => store.raw,
    setItem: (_key: string, value: string) => { store.raw = value; },
  };
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: store});
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return store;
}

test('first launch has a single editing flow and grants no sharing or notifications', t => {
  storage(t);
  const prefs = readPreferences();
  assert.deepEqual(prefs, {
    startup: 'last', view: 'agent', showRecents: true, reduceMotion: false, accent: 'blue',
    allowFrames: false, allowTranscript: false, model: MODELS[0].id,
    defaultStyleId: null, playbackRate: 1, muted: false, quality: 'standard', music: true, notifications: false,
  });
});

for (const policy of ['Ask', 'Hybrid', 'Review']) {
  test('old ' + policy + ' preferences cannot block editing or change sharing', t => {
    const store = storage(t, JSON.stringify({policy, model:'claude-opus-5-6', allowTranscript:true}));
    const prefs = readPreferences();
    assert.deepEqual(prefs, {...DEFAULT_PREFERENCES, model:'claude-opus-5-6', allowTranscript:true});
    writePreferences(prefs);
    assert.equal('policy' in JSON.parse(store.raw!), false);
  });
}

for (const raw of ['{', '42', 'null', '[]', '"text"', 'false']) {
  test('opening malformed preferences leaves the original data intact: ' + raw, t => {
    const store = storage(t, raw);
    assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
    assert.equal(store.raw, raw);
  });
}

test('retains good fields independently without coercing permissions, IDs or unknown keys', t => {
  storage(t, JSON.stringify({
    showRecents: false, startup: 'library', view: 'editor', accent: '#0088ff', reduceMotion: 'yes',
    model: 'removed model', policy: 'hybrid', allowFrames: 'false', allowTranscript: 1,
    playbackRate: '1.5', muted: true, music: null, quality: 'maximum', defaultStyleId: '../other',
    notifications: {}, sharing: {frames: true}, ['__proto__']: {allowFrames: true},
  }));
  assert.deepEqual(readPreferences(), {...DEFAULT_PREFERENCES, showRecents: false, startup: 'library', muted: true});
});

for (const playbackRate of [-1, 0, 1.01, 8, 1e100]) {
  test('rejects unsupported preview speed ' + playbackRate, t => {
    storage(t, JSON.stringify({playbackRate}));
    assert.equal(readPreferences().playbackRate, 1);
  });
}

for (const model of MODELS) {
  test('round trips preferences with ' + model.id + ' and persists no per-message consent', t => {
    const store = storage(t);
    const prefs: Preferences = {
      startup: 'new', view: 'timeline', showRecents: false, reduceMotion: true, accent: 'purple',
      model: model.id, allowFrames: true, allowTranscript: true, defaultStyleId: 'custom:style-1.2',
      playbackRate: 1.5, muted: true, quality: 'high', music: false, notifications: true,
    };
    const withExtraData = {...prefs, sharing: {frames: true}, transcript: 'private'};
    writePreferences(withExtraData);
    assert.deepEqual(JSON.parse(store.raw!), prefs);
    assert.deepEqual(readPreferences(), prefs);
    writePreferences({...prefs, allowFrames: false});
    assert.deepEqual(readPreferences(), {...prefs, allowFrames: false});
  });
}

test('the default format persists and invalid dimensions are discarded independently', t => {
  storage(t);
  const prefs = {...DEFAULT_PREFERENCES,defaultFormat:{width:1400,height:800}};
  writePreferences(prefs);
  assert.deepEqual(readPreferences(),prefs);
  writePreferences({...prefs,defaultFormat:{width:800,height:801}});
  assert.deepEqual(readPreferences(),DEFAULT_PREFERENCES);
});

test('QuickTime is opt-in independently of the canvas and invalid containers fall back to MP4', t => {
  storage(t, JSON.stringify({exportFormat:'avi',defaultFormat:'square'}));
  const prefs = {...DEFAULT_PREFERENCES, defaultFormat:'square' as const};
  assert.deepEqual(readPreferences(),prefs);
  writePreferences({...prefs,exportFormat:'mov'});
  assert.deepEqual(readPreferences(),{...prefs,exportFormat:'mov'});
  writePreferences({...prefs,exportFormat:'mp4'});
  assert.deepEqual(readPreferences(),prefs);
});

test('inaccessible storage is safe to read and actionable on write', t => {
  storage(t);
  Object.defineProperty(globalThis, 'localStorage', {get() { throw new DOMException('Blocked', 'SecurityError'); }});
  assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES);
  assert.throws(() => writePreferences(DEFAULT_PREFERENCES), /storage.*try again/i);
});

test('quota failure keeps the last saved choices', t => {
  const store = storage(t, '{"allowFrames":false}');
  store.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  assert.throws(() => writePreferences({...DEFAULT_PREFERENCES, allowFrames:true}), /space.*try again/i);
  assert.equal(readPreferences().allowFrames, false);
});
