import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {CUT_NAME_MAX} from '../shared/keptCuts.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'cue-kept-'));
after(() => rm(root, {recursive: true, force: true}));
process.env.STUDIO_REPO = root;
const {editHash} = await import('../server/chat.ts');
const {getKeptCut, keepCut, listKeptCuts, removeKeptCut, KEPT_LIMIT} = await import('../server/keptCuts.ts');
const {listVersions, versionNames, VERSION_LIMIT} = await import('../server/versions.ts');

const start = 1700000000000;
const cut = (out: number): EditDoc => ({...emptyEdit(), clips: [{id: 'a', src: 'raw/example.mp4', in: 0, out}]});
const folder = (project: string, rel: string): string => path.join(root, 'videos', project, rel);

// Writes a project's edit.json and returns the hash an editor showing it would have.
async function save(project: string, edit: EditDoc): Promise<string> {
  const text = JSON.stringify(edit, null, 2) + '\n';
  await mkdir(folder(project, ''), {recursive: true});
  await writeFile(folder(project, 'edit.json'), text);
  return editHash(text);
}

test('a named cut outlives more than 60 automatic versions and changes neither them nor edit.json', async () => {
  const original = cut(2);
  const base = await save('long', original);
  const before = await readFile(folder('long', 'edit.json'), 'utf8');
  const kept = await keepCut('long', '  Before\n tightening ', base);
  assert.ok(kept);
  assert.equal(kept.name, 'Before tightening');
  assert.equal(kept.seconds, 2);
  assert.equal(await readFile(folder('long', 'edit.json'), 'utf8'), before);

  await mkdir(folder('long', '.studio/history'), {recursive: true});
  for (let i = 0; i < VERSION_LIMIT + 15; i++) {
    await writeFile(folder('long', `.studio/history/edit-${start + i}.json`), JSON.stringify(cut(3 + i)));
  }
  const names = await versionNames('long');
  const next = await save('long', cut(500));
  assert.ok(await keepCut('long', 'Final', next));
  assert.deepEqual(await versionNames('long'), names);
  const automatic = await listVersions('long', cut(500));
  assert.equal(automatic.versions.length, VERSION_LIMIT);
  assert.ok(automatic.versions.every(item => item.seconds !== 2));

  const {versions, skipped} = await listKeptCuts('long');
  assert.equal(skipped, 0);
  assert.deepEqual(versions.map(item => item.name), ['Final', 'Before tightening']);
  assert.deepEqual(await getKeptCut('long', String(kept.stamp)), original);
});

test('only the cut that was on screen is kept, even before the file watcher reports a change', async () => {
  const base = await save('stale', cut(2));
  await save('stale', cut(4));
  assert.equal(await keepCut('stale', 'Too late', base), null);
  assert.equal(await keepCut('stale', 'No base', undefined), null);
  assert.equal(await keepCut('missing', 'Deleted', base), null);
  await assert.rejects(keepCut('missing', 'Nothing yet', ''), /no saved cut yet/);
  assert.deepEqual(await readdir(folder('stale', '')), ['edit.json']);
});

test('blank, long and path-like names are refused before anything is written', async () => {
  const base = await save('names', cut(2));
  for (const name of [undefined, 7, '', ' \n\t', '\u200b']) await assert.rejects(keepCut('names', name, base), /Enter a name/);
  for (const name of ['../edit', 'a/b', 'a\\b', 'a\u0000b']) await assert.rejects(keepCut('names', name, base), /without slashes/);
  await assert.rejects(keepCut('names', 'x'.repeat(CUT_NAME_MAX + 1), base), /or fewer/);
  await assert.rejects(keepCut('../names', 'Outside', base), /bad project name/);
  assert.deepEqual(await readdir(folder('names', '')), ['edit.json']);
  assert.ok(await keepCut('names', 'é'.repeat(CUT_NAME_MAX), base));
});

test('simultaneous saves never share a name or a stamp, and the first one stays as it was', async () => {
  const base = await save('race', cut(2));
  const results = await Promise.allSettled(['Hook', 'hook', 'Ending', ' HOOK '].map(name => keepCut('race', name, base)));
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled', 'rejected']);
  const {versions} = await listKeptCuts('race');
  assert.deepEqual(versions.map(item => item.name), ['Ending', 'Hook']);
  assert.notEqual(versions[0].stamp, versions[1].stamp);
  await assert.rejects(keepCut('race', 'Hook', await save('race', cut(9))), /“Hook” is already saved/);
  assert.deepEqual(await getKeptCut('race', String(versions[1].stamp)), cut(2));
  assert.ok((await readdir(folder('race', '.studio/kept'))).every(file => /^cut-\d{13}\.json$/.test(file)));
});

test('damaged and foreign files are left out, and a stamp cannot reach a path, a symlink or another list', async () => {
  const dir = folder('mixed', '.studio/kept');
  const file = (offset: number): string => path.join(dir, `cut-${start + offset}.json`);
  await save('mixed', cut(2));
  await mkdir(dir, {recursive: true});
  await mkdir(folder('mixed', '.studio/history'), {recursive: true});
  await writeFile(file(0), JSON.stringify({name: 'Good', edit: cut(2)}));
  await writeFile(file(1), 'incomplete');
  await writeFile(file(2), JSON.stringify({name: 'No cut'}));
  await writeFile(file(3), JSON.stringify({name: '', edit: cut(2)}));
  await symlink(file(0), file(4));
  await writeFile(path.join(dir, 'notes.json'), JSON.stringify({name: 'Notes', edit: cut(2)}));
  await writeFile(folder('mixed', `.studio/history/edit-${start + 5}.json`), JSON.stringify(cut(3)));
  const {versions, skipped} = await listKeptCuts('mixed');
  assert.deepEqual(versions.map(item => item.name), ['Good']);
  assert.equal(skipped, 3);
  for (const stamp of [String(start + 4), String(start + 5), '../notes', '../../edit']) await assert.rejects(getKeptCut('mixed', stamp), /no longer available/);
  await assert.rejects(getKeptCut('other', String(start)), /no longer available/);
  assert.deepEqual(await listKeptCuts('other'), {versions: [], skipped: 0});
});

test('a named file that lost its clips, words or sounds is damaged, never an empty cut', async () => {
  const dir = folder('partial', '.studio/kept');
  const empty = await save('partial', emptyEdit());
  await assert.rejects(keepCut('partial', 'Nothing in it', empty), /Add a clip/);
  await mkdir(dir, {recursive: true});
  const {texts: _texts, ...wordless} = cut(2);
  const damaged = [{}, {clips: []}, emptyEdit(), wordless, {...cut(2), clips: [null]}, {...cut(2), texts: [null]}, {...cut(2), sounds: [null]}];
  for (const [i, edit] of damaged.entries()) {
    await writeFile(path.join(dir, `cut-${start + i}.json`), JSON.stringify({name: `Damaged ${i}`, edit}));
    await assert.rejects(getKeptCut('partial', String(start + i)), {status: 422});
  }
  assert.deepEqual(await listKeptCuts('partial'), {versions: [], skipped: damaged.length});
});

test('a new named cut takes the next free stamp and never replaces a file, even one that is automatic elsewhere', async t => {
  const base = await save('taken', cut(2));
  const file = (rel: string): string => folder('taken', `.studio/${rel}-${start}.json`);
  await mkdir(folder('taken', '.studio/kept'), {recursive: true});
  await mkdir(folder('taken', '.studio/history'), {recursive: true});
  await writeFile(file('kept/cut'), 'someone else’s');
  await writeFile(folder('taken', `.studio/history/edit-${start + 1}.json`), JSON.stringify(cut(3)));
  t.mock.method(Date, 'now', () => start);
  const kept = await keepCut('taken', 'Mine', base);
  assert.equal(kept?.stamp, start + 1); // shared with the automatic version, which is a separate list
  assert.equal(await readFile(file('kept/cut'), 'utf8'), 'someone else’s');
  assert.deepEqual(await getKeptCut('taken', String(start + 1)), cut(2));
  assert.deepEqual((await readdir(folder('taken', '.studio/kept'))).sort(), [`cut-${start}.json`, `cut-${start + 1}.json`]);
});

test('removing a named cut takes only that file, once, and frees its name', async () => {
  const base = await save('remove', cut(2));
  await mkdir(folder('remove', '.studio/history'), {recursive: true});
  await writeFile(folder('remove', `.studio/history/edit-${start}.json`), JSON.stringify(cut(3)));
  const rough = await keepCut('remove', 'Rough', base);
  const final = await keepCut('remove', 'Final', base);
  assert.ok(rough && final);
  const attempts = await Promise.allSettled([1, 2].map(() => removeKeptCut('remove', String(rough.stamp), rough.name, rough.hash)));
  assert.deepEqual(attempts.map(attempt => attempt.status), ['fulfilled', 'rejected']);
  assert.deepEqual((await listKeptCuts('remove')).versions, [final]);
  assert.deepEqual(await versionNames('remove'), [`edit-${start}.json`]);
  assert.equal(editHash(await readFile(folder('remove', 'edit.json'), 'utf8')), base);
  assert.ok(await keepCut('remove', 'Rough', base));
});

test('a removal is refused when the named cut is gone, renamed, changed or damaged since it was listed', async () => {
  const base = await save('refuse', cut(2));
  const kept = await keepCut('refuse', 'Rough', base);
  assert.ok(kept);
  const {name, hash} = kept;
  const stamp = String(kept.stamp);
  const file = folder('refuse', `.studio/kept/cut-${stamp}.json`);
  await assert.rejects(removeKeptCut('refuse', stamp, 'Final', hash), {status: 409});
  await assert.rejects(removeKeptCut('refuse', stamp, undefined, hash), {status: 409});
  await assert.rejects(removeKeptCut('refuse', stamp, name, undefined), {status: 409});
  for (const other of [String(start), `../kept/cut-${stamp}`, '../../edit']) await assert.rejects(removeKeptCut('refuse', other, name, hash), {status: 404});
  await assert.rejects(removeKeptCut('elsewhere', stamp, name, hash), {status: 404});
  for (const [text, status] of [
    [JSON.stringify({name, edit: cut(9)}), 409], [JSON.stringify({name: 'Renamed', edit: cut(2)}), 409], ['incomplete', 422],
  ] as const) {
    await writeFile(file, text);
    await assert.rejects(removeKeptCut('refuse', stamp, name, hash), {status});
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('a full or unreadable store is explained and leaves the automatic history usable', async () => {
  const full = await save('full', cut(2));
  await mkdir(folder('full', '.studio/kept'), {recursive: true});
  for (let i = 0; i < KEPT_LIMIT; i++) {
    await writeFile(folder('full', `.studio/kept/cut-${start + i}.json`), JSON.stringify({name: `Cut ${i}`, edit: cut(2)}));
  }
  await assert.rejects(keepCut('full', 'One more', full), /already has 100 named cuts/);
  const {versions} = await listKeptCuts('full');
  assert.equal(versions.length, KEPT_LIMIT);
  await removeKeptCut('full', String(versions[0].stamp), versions[0].name, versions[0].hash);
  assert.ok(await keepCut('full', 'One more', full));

  const blocked = await save('blocked', cut(2));
  await mkdir(folder('blocked', '.studio/history'), {recursive: true});
  await writeFile(folder('blocked', `.studio/history/edit-${start}.json`), JSON.stringify(cut(3)));
  await writeFile(folder('blocked', '.studio/kept'), 'not a folder');
  await assert.rejects(listKeptCuts('blocked'), /could not be read/);
  await assert.rejects(keepCut('blocked', 'Blocked', blocked), /could not be read/);
  assert.equal((await listVersions('blocked', cut(2))).versions.length, 1);
});

test('a graphics-only named cut restores layers, locks, source, timing and individual sounds', async () => {
  const {createOrbitScene} = await import('../shared/scene.ts');
  const scene = createOrbitScene({from: 15, frames: 45, src: 'pictures/mark-abcdef12.png'});
  scene.layers[0].locked = true;
  scene.source = JSON.stringify(scene);
  const film: EditDoc = {...emptyEdit(), texts: [], scenes: [scene], sounds: [{id: 'tick', src: 'click', start: 0.5}]};
  const base = await save('motion', film);
  const named = await keepCut('motion', 'Brand launch', base);
  assert.ok(named);
  assert.equal(named.seconds, 2);
  assert.equal(named.scenes, 1);
  assert.ok(named.frame >= 15 && named.frame < 60);
  await save('motion', cut(3));
  assert.equal(await keepCut('motion', 'Out of date', base), null);
  assert.deepEqual(await listKeptCuts('motion'), {versions: [named], skipped: 0});
  assert.deepEqual(await getKeptCut('motion', String(named.stamp)), film);
  const invalid = {...film, scenes: [{...scene, layers: [scene.layers[0], scene.layers[0]]}]};
  await writeFile(folder('motion', '.studio/kept/cut-' + start + '.json'), JSON.stringify({name: 'Broken', edit: invalid}));
  assert.deepEqual(await listKeptCuts('motion'), {versions: [named], skipped: 1});
});
