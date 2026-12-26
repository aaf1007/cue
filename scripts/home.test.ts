import test from 'node:test';
import assert from 'node:assert/strict';
import {ago, clock} from '../src/components/projectList.ts';
import {addFiles, firstCutRequest, freeName, newDraft, NoAnswer, reason, slug, suggestName} from '../src/newProject.ts';

const file = (name: string, size = 10, lastModified = 1) => ({name, size, lastModified}) as File;

test('a new project never takes a folder that exists, whatever its case', () => {
  assert.equal(freeName('market', ['walk']), 'market');
  assert.equal(freeName('market', ['Market', 'walk']), 'market-2');
  assert.equal(freeName('market', ['market', 'market-2', 'MARKET-3']), 'market-4');
});

test('names become folder names as the server makes them', () => {
  assert.equal(slug('  Intern, ep 1! '), 'intern-ep-1');
  assert.equal(slug('🍜'), '');
  assert.equal(suggestName(new Date(2026, 11, 5)), 'reel-dec-5');
});

test('picked files: videos once each, the rest named', () => {
  const first = addFiles(newDraft(), [file('a.MOV'), file('b.mp4'), file('notes.txt'), file('a.MOV'), file('Trip')]);
  assert.deepEqual(first.recordings.map((r) => r.file.name), ['a.MOV', 'b.mp4']);
  assert.deepEqual(first.leftOut, ['notes.txt', 'Trip']);
  // Another take with the same name is another recording; the note about the last pick goes.
  const second = addFiles(first, [file('a.MOV', 99), file('b.mp4')]);
  assert.deepEqual(second.recordings.map((r) => r.file.size), [10, 10, 99]);
  assert.deepEqual(second.leftOut, []);
});

test('the first message says it is a first cut, with the creator’s words or without', () => {
  assert.match(firstCutRequest(' make it cosy \n'), /first cut .*added\. make it cosy$/);
  assert.match(firstCutRequest('  '), /first cut .*strong hook/);
});

test('a server that is down is said in words', () => {
  assert.equal(reason(new TypeError('Failed to fetch')), new NoAnswer().message);
  assert.equal(reason(new Error('bad project name')), 'bad project name');
});

test('how long a video is, and when it was edited', () => {
  assert.deepEqual([0.4, 59.6, 75.3, 600].map(clock), ['0:00', '1:00', '1:15', '10:00']);
  const now = new Date(2026, 11, 22, 12).getTime();
  const minute = 60000, day = 24 * 60 * minute;
  assert.deepEqual([0, 5 * minute, 90 * minute, 23.9 * 60 * minute, day, 6.9 * day].map((past) => ago(now - past, now)),
    ['Just now', '5m ago', '1h ago', '23h ago', '1d ago', '6d ago']);
  assert.equal(ago(now - 9 * day, now), 'Dec 13');
  assert.equal(ago(new Date(2025, 2, 1).getTime(), now), 'Mar 1, 2025');
});
