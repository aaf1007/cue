import assert from 'node:assert/strict';
import {test} from 'node:test';
import {boundRange, initialScreen, previewClock, refreshLocation, scopedSelection, selectedFootage, usableLibrary} from '../src/desktop/session.ts';
import {DEFAULT_PREFERENCES} from '../src/desktop/preferences.ts';
import type {DesktopMedia, DesktopVideo} from '../shared/desktopLibrary.ts';

const video: DesktopVideo = {id:'v1', projectId:'p1', title:'First', mediaIds:['m2','m1'], createdAt:1};
const media = (id:string, projectId = 'p1'):DesktopMedia => ({
  id, projectId, src:'raw/' + id + '.mov', duration:5, width:640,height:360, rotation:0,hdr:false,proxy:null,thumb:null,
});

test('a live lock sends the open editor to recovery without interrupting a healthy video or new brief', () => {
  const damaged = {id: 'p1', title: 'Interview', createdAt: 1, damage: {message: 'Check masks.'}};
  const second = {...video, id: 'v2', projectId: 'p2'};
  const library = {projects: [damaged, {...damaged, id: 'p2', damage: undefined}], videos:[video, second]};
  for (const view of ['timeline','agent','styles'] as const) {
    assert.deepEqual(refreshLocation(library, {view, videoId: 'v1'}), {view:'library', videoId:''});
    assert.deepEqual(refreshLocation(library, {view, videoId: 'v2'}), {view, videoId:'v2'});
  }
  for (const view of ['new','library','settings'] as const) {
    assert.deepEqual(refreshLocation(library, {view, videoId:'v1'}), {view, videoId:''});
  }
  assert.deepEqual(refreshLocation(library, {view:'styles', videoId:''}), {view:'styles', videoId:''});
});

test('remembered view belongs to the video being reloaded, cold opens use the creator preference', () => {
  for (const view of ['agent','timeline'] as const) {
    assert.deepEqual(initialScreen({prefs:{...DEFAULT_PREFERENCES,view},videos:[video],lastId:'v1'}), {view,videoId:'v1'});
  }
  assert.deepEqual(initialScreen({prefs:DEFAULT_PREFERENCES,videos:[video],lastId:'gone'}), {view:'new',videoId:''});
  assert.deepEqual(initialScreen({prefs:{...DEFAULT_PREFERENCES,startup:'library'},videos:[video],lastId:'v1'}), {view:'library',videoId:''});
  assert.deepEqual(initialScreen({prefs:DEFAULT_PREFERENCES,videos:[video],lastId:'v1',reloadView:'timeline'}), {view:'timeline',videoId:'v1'});
});

test('damaged videos stay out of startup and creation without hiding a healthy sibling or an empty project', () => {
  const damage = {message:'Check this cut.'};
  const first = {id:'p1',title:'Talk',createdAt:1};
  const empty = {...first,id:'empty'};
  const broken = {projects:[first,empty,{...first, id:'other', damage}],
    videos:[video, {...video,id:'problem',damage}, {...video,id:'locked',projectId:'other'}],
    unavailable:[{id:'orphan',damage}]};
  const usable = usableLibrary(broken);
  assert.deepEqual(usable, {projects:[first,empty],videos:[video]});
  for (const lastId of ['problem','locked']) {
    assert.deepEqual(initialScreen({prefs:DEFAULT_PREFERENCES, videos:usable.videos, lastId, reloadView:'timeline'}),
      {view:'new',videoId:''});
  }
  assert.equal(broken.videos.length, 3);
  assert.equal(usableLibrary(usable), usable);
});

test('a selection cannot follow a switch, and a changed transcript range is exclusive at its end', () => {
  assert.deepEqual(scopedSelection({videoId:'v1',from:4,to:30}, 'v1', 7), {from:4,to:7});
  assert.equal(scopedSelection({videoId:'v1',from:4,to:30}, 'v2', 30), undefined);
  assert.equal(scopedSelection({videoId:'v1',from:4,to:30}, 'v1', 3), undefined);
  assert.deepEqual(boundRange(32,12,30), {from:12,to:30});
  assert.deepEqual(boundRange(14,14,15), {from:14,to:15});
});

test('media stays in selection order, omitting lookalike rows from other projects', () => {
  const first = media('m1');
  const second = {...media('m2'),protected:true};
  assert.deepEqual(selectedFootage(video, [first,media('m3'),second,media('m1','p2')]),[second,first]);
});

test('the transport clock shows source duration independently from preview speed', () => {
  for (const [frames, expected] of [[0,'00:00'],[449,'00:14'],[450,'00:15'],[3750,'02:05'],[108000,'1:00:00']] as const) {
    assert.equal(previewClock(frames,30),expected);
  }
});
