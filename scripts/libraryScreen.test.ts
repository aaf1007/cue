import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import type {SpokenWord} from '../shared/captions.ts';
import {
  canPreview, canSelect, clipKey, currentSelection, displayTime, findMoments, libraryResults, previewRange,
  verifiedMedia, type Selection,
} from '../src/desktop/library.ts';

function clip(id: string, projectId = 'one'): DesktopMedia {
  return {id, projectId, src: 'raw/' + id + '.mov', duration: 24, width: 600, height: 900, rotation: 0,
    hdr: false, thumb: 'thumbs/' + id + '.jpg', proxy: null, revision: 'v1'};
}
const scene = clip('scene');
const other = clip('scene', 'two');
const take = clip('take');
const selected: Selection = [take, scene].map(clipKey);
const words: SpokenWord[] = ['My', 'first', 'users,', 'at', 'last!', 'The', 'FIRST', 'users.']
  .map((text, index) => ({text, from: index, to: index + .4}));

test('clip identity is scoped even with the same ID, filename and revision', () => {
  assert.notEqual(clipKey(scene), clipKey(other));
  assert.deepEqual(libraryResults({clips: [scene, other], favorites: new Set([clipKey(other)]), query: 'SCENE.mov'}),
    [{clip: other, moments: []}]);
});

test('handoff keeps selection order, unaffected by favorite filters or sort', () => {
  assert.deepEqual(currentSelection(selected, [scene, take]), [take, scene]);
});

for (const [reason, current] of Object.entries({
  removed: [take], foreign: [other, take], ambiguous: [scene, scene, take],
  missing: [{...take, missing: true}, scene],
})) {
  test('handoff rejects the entire selection when a clip is ' + reason, () => {
    assert.throws(() => currentSelection(selected, current));
  });
}

test('different projects cannot be handed off together even if both clips are public', () => {
  assert.throws(() => currentSelection([scene, other].map(clipKey), [scene, other]));
});
test('protected footage may be picked explicitly by name for a blank video without a preview', () => {
  const protectedClip = {...scene, protected: true, thumb: null};
  assert.equal(canSelect(protectedClip), true);
  assert.equal(canPreview(protectedClip), false);
  assert.deepEqual(currentSelection([clipKey(scene)], [protectedClip], [protectedClip]), [protectedClip]);
  assert.throws(() => currentSelection([clipKey(scene)], [protectedClip], [scene]));
});
test('freshness check rejects stale sources before previewing', () => {
  const original = {...scene, sourceRevision: 'verified'};
  const prepared = {...original, revision: 'v2'};
  assert.throws(() => currentSelection([clipKey(original)], [prepared], [original]));
  assert.deepEqual(currentSelection([clipKey(original)], [prepared], [original], 'attach'), [prepared]);
  assert.deepEqual(currentSelection([clipKey(original)], [prepared], [original], 'words'), [prepared]);
  assert.throws(() => currentSelection([clipKey(scene)], [{...scene,revision:'v2'}], [scene], 'words'));
  for (const change of [{sourceRevision: 'replaced'}, {protected: true}, {missing: true}]) {
    assert.throws(() => currentSelection([clipKey(original)], [{...prepared, ...change}], [original], 'attach'));
    assert.throws(() => currentSelection([clipKey(original)], [{...prepared, ...change}], [original], 'words'));
  }
  assert.throws(() => currentSelection(selected, [take, {...scene, revision: 'v2'}], [take, scene]));
});
test('media reads reject a foreign project even with a matching ID', () => {
  assert.throws(() => verifiedMedia('one', [other]));
});
test('a row pointing at the same recording under a second ID cannot bypass protection', () => {
  assert.throws(() => verifiedMedia('one', [scene, {...scene, id: 'duplicate', protected: true}]));
});
test('handoff rejects a partial or incorrectly ordered prior selection', () => {
  assert.throws(() => currentSelection(selected, [take, scene], [take]));
  assert.throws(() => currentSelection(selected, [take, scene], [{...take, id: 'other'}, scene]));
});

for (const [reason, overrides] of Object.entries({
  protected: {protected: true}, missing: {missing: true}, malformed: {protected: null}, 'invalid length': {duration: NaN},
  'foreign thumbnail': {thumb: 'thumbs/../../private.jpg'}, 'unsafe proxy': {proxy: 'raw/other.mov'},
  'wrong recording preview': {proxy: 'proxies/private.mp4'}, 'wrong recording thumbnail': {thumb: 'thumbs/private.jpg'},
})) {
  test('neither preview nor transcript search is available when ' + reason, () => {
    const unsafe = {...scene, ...overrides} as DesktopMedia;
    assert.equal(canPreview(unsafe), false);
    const transcripts = new Map([[clipKey(unsafe), words]]);
    assert.deepEqual(libraryResults({clips: [unsafe], query: 'first users', transcripts}), []);
    assert.deepEqual(libraryResults({clips: [unsafe], query: 'scene', transcripts}), [{clip: unsafe, moments: []}]);
  });
}

test('several case- and punctuation-insensitive hits retain their own source times and surrounding text', () => {
  const matches = findMoments(words, ' first   USERS ');
  assert.deepEqual(matches.map(m => [m.from, m.to, m.text]), [[1, 2.4, 'first users,'], [6, 7.4, 'FIRST users.']]);
  assert.equal(matches[0].before, 'My');
  assert.match(matches[0].after, /at last!/);
  assert.deepEqual(previewRange(24, matches[0]), {from: 1, to: 7.4});
  assert.deepEqual(previewRange(8, matches[1]), {from: 6, to: 8});
});

test('a bad timing cannot be used to construct a match or bridge a gap', () => {
  assert.deepEqual(findMoments([words[1], {...words[2], to: NaN}, words[3]], 'first users'), []);
  assert.deepEqual(findMoments([words[1], {...words[2], from: -1}, words[3]], 'first at'), []);
});
test('no query means manual playback of the full clip', () => {
  assert.deepEqual(findMoments(words, ' '), []);
  assert.deepEqual(previewRange(24), {from: 0, to: 24});
});
test('filename search handles accents, extensions and natural numeric sorting', () => {
  const clips = [clip('Café 10'), clip('Café 2'), scene];
  assert.deepEqual(libraryResults({clips, query: 'cafe', sort: 'name'}).map(r => r.clip.id), ['Café 2', 'Café 10']);
  assert.deepEqual(libraryResults({clips, query: '.mov'}).map(r => r.clip), clips);
});
test('newest first uses import time across projects and leaves the input order alone', () => {
  const clips = [{...scene, importedAt: 2}, {...other, importedAt: 3}, {...take, importedAt: 1}];
  assert.deepEqual(libraryResults({clips, query: '', sort: 'newest'}).map(r => r.clip), [clips[1], clips[0], clips[2]]);
  assert.equal(clips[0].importedAt, 2);
});
test('time labels preserve subsecond marks and do not wrap long recordings', () => {
  assert.equal(displayTime(8), '00:08');
  assert.equal(displayTime(3692.15, 'precise'), '1:01:32.15');
});
