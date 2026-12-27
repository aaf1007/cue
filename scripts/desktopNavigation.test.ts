import assert from 'node:assert/strict';
import test from 'node:test';
import type {DesktopLibrary, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {ProjectSummary} from '../shared/types.ts';
import {navigationItems, searchNavigation, stylePosters} from '../src/desktop/navigation.ts';

const video = (id: string, projectId: string, title: string, createdAt: number): DesktopVideo =>
  ({id, projectId, title, createdAt, mediaIds: []});

const library: DesktopLibrary = {
  projects: [
    {id: 'east', title: 'Café east', createdAt: 1},
    {id: 'west', title: 'Café west', createdAt: 2},
    {id: 'empty', title: 'Next shoot', createdAt: 3},
  ],
  videos: [
    video('first', 'east', 'Morning', 1), video('other', 'west', 'Morning', 2),
    video('noon', 'east', 'Lunch', 3), video('draft', 'west', 'Evening', 5),
    video('orphan', 'gone', 'Lost', 9),
  ],
};
const summary = (name: string, changes: Partial<ProjectSummary> = {}): ProjectSummary => ({
  name, hasEdit: true, style: null, coverTitle: null, clips: 1, seconds: 38, raw: 1,
  cover: 'thumbs/A #1.jpg', coverRevision: 'v:1', updated: 4, render: null, ...changes,
});

test('recent videos include the active video first, then the latest edits and new drafts across projects', () => {
  const items = navigationItems(library, [summary('other', {updated: 7}), summary('noon')], 'first');
  assert.deepEqual(items.recent.map(v => v.id), ['first', 'other', 'draft']);
  assert.equal(items.recent[2].duration, 'Draft');
  assert.deepEqual(items.projects.map(p => p.videos.map(v => v.id)), [['first', 'noon'], ['other', 'draft'], []]);
});

test('equal titles never supply each other’s posters or durations, even with summaries out of order', () => {
  const {videos} = navigationItems(library, [
    summary('other', {cover: null, seconds: 96, coverFrame: {src: 'raw/private.mp4', at: 2}}),
    summary('east'), summary('first'),
  ], '');
  assert.deepEqual(videos.map(v => [v.id, v.projectTitle, v.duration, v.cover]), [
    ['draft', 'Café west', 'Draft', null],
    ['first', 'Café east', '00:38', '/media/first/thumbs/A%20%231.jpg?v=v%3A1'],
    ['other', 'Café west', '01:36', null],
    ['noon', 'Café east', 'Draft', null],
  ]);
});

for (const cover of ['raw/take.jpg', 'thumbs/../raw/take.jpg', 'thumbs/take.mp4', 'thumbs/..\\raw.jpg',
  'https://example.invalid/cover.jpg', 'thumbs/.private.jpg', null]) {
  test(`the sidebar never requests an unsafe cover (${cover}) or its fallback frame`, () => {
    const {recent} = navigationItems(library, [summary('first', {cover, coverFrame: {src: 'raw/take.mp4', at: 4}})], 'first');
    assert.equal(recent[0].cover, null);
  });
}

test('an ambiguous summary cannot authorize a poster', () => {
  const {recent} = navigationItems(library, [summary('first', {cover: null}), summary('first')], 'first');
  assert.equal(recent[0].cover, null);
});

test('style covers follow saved style IDs and the newest available sidebar poster', () => {
  const cuts = {...library, videos: library.videos.map(v => ({...v, styleId: v.id === 'other' ? 'b' : 'a'}))};
  const older = summary('first');
  const latest = summary('noon', {updated: 9, cover: 'thumbs/new.jpg'});
  const unrelated = summary('other', {cover: null, coverFrame: {src: 'raw/private.mp4', at: 2}});
  assert.deepEqual([...stylePosters(cuts, [older, latest, unrelated, summary('orphan', {updated: 20})])],
    [['a', '/media/noon/thumbs/new.jpg?v=v%3A1']]);
  assert.deepEqual([...stylePosters(cuts, [older, {...latest, cover: null}, unrelated])],
    [['a', '/media/first/thumbs/A%20%231.jpg?v=v%3A1']]);
  assert.equal(stylePosters(cuts, []).size, 0);
  assert.equal(stylePosters(cuts, [older, older, unrelated]).size, 0);
});

test('search matches projects including empty ones and narrows duplicate videos by project title', () => {
  const items = navigationItems(library, [], 'first');
  const matches = (query: string): string[] => searchNavigation(items, query).map(item => item.id);
  assert.deepEqual(matches('  NEXT  '), ['empty']);
  assert.deepEqual(matches('morning'), ['first', 'other']);
  assert.deepEqual(matches('cafe\u0301   west  Morning'), ['other']);
  assert.deepEqual(matches('cafe east'), ['east', 'first', 'noon']);
  assert.deepEqual(matches('lost'), []);
  assert.deepEqual(matches('draft'), []); // Internal IDs are not titles.
});

test('an empty library has no placeholder projects, videos or search results', () => {
  const items = navigationItems({projects: [], videos: []}, [summary('old')], 'old');
  assert.deepEqual(items, {projects: [], videos: [], recent: []});
  assert.deepEqual(searchNavigation(items, ''), []);
});
