import assert from 'node:assert/strict';
import test from 'node:test';
import type {DesktopMedia, DesktopProject, NewVideoInput} from '../shared/desktopLibrary.ts';
import {
  addFootage, createDraft, footageName, fromLibrary, resolvedStyle, suggestedTitle,
  type Footage, type VideoSelection,
} from '../src/desktop/newVideo.ts';

const project: DesktopProject = {id: 'p1', title: 'Interview', createdAt: 0};
const media = (id: string, extra: Partial<DesktopMedia> = {}): DesktopMedia => ({
  id, projectId: project.id, src: 'raw/' + id + '.mp4', duration: 12, width: 640, height: 360, rotation: 0,
  hdr: false, proxy: null, thumb: null, ...extra,
});
const file = (name: string, lastModified = 1): File => new File(['clip'], name, {lastModified});
const style = {id: 'custom', title: 'Off Script', style: 'serif'} as const;
const appStyle = {id: 'app', title: 'Clean', style: 'clean'} as const;
const styles = [style, appStyle];

test('picks and drops append in order, ignoring a repeat but keeping separate takes with the same name', () => {
  const first = addFootage([{media: media('existing')}], [file('A.MOV'), file('B.mp4'), file('B.mp4')]);
  const more = addFootage(first.footage, [file('A.MOV'), file('notes.txt'), file('A.MOV', 2)]);
  assert.deepEqual(more.footage.map(footageName), ['existing.mp4', 'A.MOV', 'B.mp4', 'A.MOV']);
  assert.deepEqual(more.unsupported, ['notes.txt']);
  assert.equal(more.duplicates, 1);
});

test('a fresh Library choice replaces old media and keeps pending files in the draft', () => {
  const pending = {file: file('local.mp4')};
  const previous = [{media: media('old')}, pending, {file: file('saved.mov'), stored: {id: 'saved', projectId: 'p1'}}];
  const selected = [media('b'), media('a', {protected: true})];
  const next = fromLibrary('p1', [...selected, media('b'), media('foreign', {projectId: 'p2'})], previous);
  assert.deepEqual(next, [...selected.map(media => ({media})), pending]);
  assert.deepEqual(fromLibrary('p2', [], next), [pending]);
});

test('a title follows the first line of the brief, first source or empty fallback', () => {
  const footage: Footage[] = [{file: file('Day one.mov')}];
  assert.equal(suggestedTitle('  Tell the story\nKeep the laugh', footage), 'Tell the story');
  assert.equal(suggestedTitle('', footage), 'Day one');
  assert.equal(suggestedTitle('', []), 'New video');
  assert.equal(suggestedTitle('a'.repeat(4000), []).length <= 64, true);
});

for (const [choice, projectDefault, expected] of [
  ['custom', 'app', style], [null, 'custom', undefined], [undefined, 'custom', style],
  [undefined, null, undefined], [undefined, undefined, appStyle], [undefined, 'deleted', appStyle],
] as const) {
  test(`style choice ${choice} and project default ${projectDefault} respect explicit No style`, () => {
    assert.deepEqual(resolvedStyle(styles, {choice, projectDefault, appDefault: 'app'}), expected);
  });
}

function fakeLibrary() {
  const projects: string[] = [];
  const imports: string[] = [];
  const videos: NewVideoInput[] = [];
  const api = {
    async media() { return [media('from-project', {protected: true})]; },
    async createProject(title: string) {
      projects.push(title);
      return {...project, title};
    },
    async importMedia(projectId: string, file: File) {
      assert.equal(projectId, project.id);
      imports.push(file.name);
      return {mediaId: file.name, src: 'raw/' + file.name};
    },
    async createVideo(input: NewVideoInput) {
      videos.push(input);
      return {...input, id: 'v1', createdAt: 1};
    },
  };
  return {api, projects, imports, videos};
}

for (const [start, finish] of [['original', 'proxy'], ['proxy', 'regenerated'], ['proxy', 'original']]) {
  test(`preparing a preview during New video keeps the same original selected (${start} to ${finish})`, async () => {
    const {api, videos} = fakeLibrary();
    const take = (revision: string): DesktopMedia => media('interview', {
      sourceRevision: 'same-recording', revision, proxy: revision === 'original' ? null : 'proxies/interview.mp4',
    });
    api.media = async () => [take(finish)];
    await createDraft({project, footage: [{media: take(start)}], title: 'Second cut', brief: ''}, api, () => {});
    assert.deepEqual(videos.map(video => video.mediaIds), [['interview']]);
  });
}

for (const change of [{missing: true}, {revision: 'different'}, {sourceRevision: 'different'}, {src: 'raw/other.mp4'}, {protected: true}, {duration: 0}]) {
  test(`a stale media choice blocks submission after ${JSON.stringify(change)}`, async () => {
    const {api, imports, videos} = fakeLibrary();
    api.media = async () => [media('from-project', change)];
    await assert.rejects(createDraft({
      project, footage: [{file: file('A.mov')}, {media: media('from-project')}], title: 'Cut', brief: '',
    }, api, () => {}), /changed|missing/);
    assert.deepEqual([imports, videos], [[], []]);
  });
}

test('an empty edit creates a portrait video in a fresh project without any recording or style', async () => {
  const {api, projects, imports, videos} = fakeLibrary();
  const video = await createDraft({footage: [], title: '', brief: ''}, api, () => {});
  assert.equal(video.id, 'v1');
  assert.deepEqual(projects, ['New project']);
  assert.deepEqual(imports, []);
  assert.deepEqual(videos, [{projectId: 'p1', mediaIds: [], title: 'New video', styleId: null, format: 'portrait'}]);
});

test('custom pixels reach the video, and bad sizes fail before any import', async () => {
  const {api, projects, imports, videos} = fakeLibrary();
  const draft = {footage: [{file:file('a.mov')}], title:'', brief:''};
  await assert.rejects(createDraft({...draft, format:{width:199,height:100}},api,()=>{}),/even/);
  assert.deepEqual([projects,imports,videos],[[],[],[]]);
  const format = {width:1440,height:960};
  await createDraft({...draft,format},api,()=>{});
  assert.deepEqual(videos[0].format,format);
});

test('an idea stays verbatim on the video with a user title and a pinned style', async () => {
  const {api, projects, videos} = fakeLibrary();
  const brief = 'Find the beginning.\n  Keep the laugh.  ';
  await createDraft({project, footage: [], title: '  First users  ', brief, style}, api, () => {});
  assert.deepEqual(projects, []);
  assert.deepEqual(videos, [{
    projectId: 'p1', mediaIds: [], title: 'First users', brief, styleId: 'custom', style: 'serif', format: 'portrait',
  }]);
});

test('retry after an interrupted import and then a failed video save keeps the project and every successful receipt', async () => {
  const {api, projects, imports, videos} = fakeLibrary();
  let selection: VideoSelection = {footage: [{file: file('A.mov')}, {file: file('B.mov')}, {file: file('C.mov')}]};
  const upload = api.importMedia;
  const save = api.createVideo;
  api.importMedia = async (id, file) => {
    if (file.name !== 'B.mov') return upload(id, file);
    api.importMedia = upload;
    throw new Error('disk full');
  };
  api.createVideo = async () => {
    api.createVideo = save;
    throw new Error('save failed');
  };
  const submit = () => createDraft({...selection, title: '', brief: ''}, api, next => { selection = next; });
  await assert.rejects(submit, /disk full/);
  assert.deepEqual(imports, ['A.mov']);
  assert.equal(videos.length, 0);
  assert.equal(selection.project?.id, project.id);
  selection.footage.splice(1, 0, {media: media('from-project', {protected: true})});
  await assert.rejects(submit, /save failed/);
  await submit();
  assert.deepEqual(projects, ['New project']);
  assert.deepEqual(imports, ['A.mov', 'B.mov', 'C.mov']);
  assert.deepEqual(videos[0].mediaIds, ['A.mov', 'from-project', 'B.mov', 'C.mov']);
  assert.equal(videos[0].title, 'A');
});

for (const invalid of [media('foreign', {projectId: 'p2'}), media('missing', {missing: true})]) {
  test(`${invalid.id} footage is blocked before importing or creating anything`, async () => {
    const {api, imports, videos} = fakeLibrary();
    await assert.rejects(createDraft({
      project, footage: [{file: file('A.mov')}, {media: invalid}], title: 'Cut', brief: '',
    }, api, () => {}), /project|missing/i);
    assert.deepEqual([imports, videos], [[], []]);
  });
}
