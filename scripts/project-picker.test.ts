import test from 'node:test';
import assert from 'node:assert/strict';
import type {ProjectSummary} from '../shared/types.ts';
import {emptyMessage, listProjects, loadSort, saveSort, sortFrom, type ProjectFilter, type ProjectSort} from '../src/components/projectList.ts';

const project = (name: string, more: Partial<ProjectSummary> = {}): ProjectSummary => ({
  name, hasEdit: true, title: null, status: null, style: null, coverTitle: null, clips: 1, seconds: 4, raw: 1, cover: null, render: null, updated: 0, ...more,
});
const projects: ProjectSummary[] = [
  project('ep-10', {updated: 300}),
  project('walk', {hasEdit: false}),
  project('ep-2', {updated: 500, title: 'First Day', render: {file: 'out/ep-2.mp4', at: 400}}),
  project('coffee', {updated: 900, render: {file: 'out/coffee.mp4', at: 900}}),
  project('airport', {hasEdit: false}),
  project('ep-1', {updated: 300}),
];
const names = (query: string, filter: ProjectFilter, sort: ProjectSort): {videos: string[]; footage: string[]} => {
  const {videos, footage} = listProjects(projects, query, filter, sort);
  return {videos: videos.map((p) => p.name), footage: footage.map((p) => p.name)};
};

test('the default lists every project by name, numbers in order, footage apart', () => {
  const before = projects.map((p) => p.name);
  assert.deepEqual(names('', 'all', 'name'), {videos: ['coffee', 'ep-1', 'ep-2', 'ep-10'], footage: ['airport', 'walk']});
  assert.deepEqual(projects.map((p) => p.name), before);
});

test('recently updated puts the newest first, and ties and undated footage by name', () => {
  assert.deepEqual(names('', 'all', 'updated'), {videos: ['coffee', 'ep-2', 'ep-1', 'ep-10'], footage: ['airport', 'walk']});
});

test('each project is under exactly one filter, and a cut edited since its export still counts as exported', () => {
  assert.deepEqual(names('', 'unexported', 'name'), {videos: ['ep-1', 'ep-10'], footage: []});
  assert.deepEqual(names('', 'exported', 'name'), {videos: ['coffee', 'ep-2'], footage: []});
  assert.deepEqual(names('', 'footage', 'name'), {videos: [], footage: ['airport', 'walk']});
});

test('search reads the folder name and the title, within the filter', () => {
  assert.deepEqual(names('  FIRST day ', 'all', 'name').videos, ['ep-2']);
  assert.deepEqual(names('ep-', 'unexported', 'updated').videos, ['ep-1', 'ep-10']);
  assert.deepEqual(names('first', 'unexported', 'name'), {videos: [], footage: []});
});

test('an empty list says which search and filter emptied it', () => {
  assert.equal(emptyMessage(' ', 'all'), 'No videos yet. Make one with + New video.');
  assert.equal(emptyMessage('', 'exported'), 'No exported videos yet.');
  assert.equal(emptyMessage(' walk ', 'all'), 'No videos match “walk”.');
  assert.equal(emptyMessage('walk', 'unexported'), 'No videos match “walk” in “Not exported yet”.');
});

test('the sort is kept, and unknown values or blocked storage fall back to name', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const kept = new Map<string, string>();
  const storage = {getItem: (key: string): string | null => kept.get(key) ?? null, setItem: (key: string, value: string): void => void kept.set(key, value)};
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: storage});
  assert.equal(loadSort(), 'name');
  saveSort('updated');
  assert.equal(loadSort(), 'updated');
  assert.equal(sortFrom('newest'), 'name');

  Object.defineProperty(globalThis, 'localStorage', {configurable: true, get: (): never => {
    throw new Error('blocked');
  }});
  assert.doesNotThrow(() => saveSort('updated'));
  assert.equal(loadSort(), 'name');
});
