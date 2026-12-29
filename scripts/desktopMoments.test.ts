import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DesktopMedia, DesktopVideo} from '../shared/desktopLibrary.ts';
import type {EditDoc} from '../shared/types.ts';
import {InvalidSourceRange} from '../src/mediaEdit.ts';
import {MediaChanged} from '../src/desktop/library.ts';
import {addMoment, assertCurrentSources, candidates, momentSources, usableWords} from '../src/desktop/moments.ts';

const video: DesktopVideo = {id:'story', projectId:'p', title:'Off Script', createdAt:0, mediaIds:['two','one']};
const edit: EditDoc = {version:2, fps:30, width:1080, height:1920, clips:[], texts:[]};
const one: DesktopMedia = {id:'one', projectId:'p', src:'raw/One.mov', revision:'a', duration:12,
  width:640, height:360, hdr:false, rotation:0, proxy:null, thumb:null};
const two = {...one, id:'two', src:'raw/Two.mp4', duration:4};
const extra = {...one, id:'elsewhere', src:'raw/Other.mov'};
const words = ['My','first','ten','users.','Next','first','ten','users!']
  .map((text,index) => ({text, from:index, to:index + .5}));

test('only selected recordings in video order are searchable, even when the cut uses other media', () => {
  const cut = {...edit, clips:[{id:'old', src:extra.src, in:0, out:2}]};
  assert.deepEqual(momentSources({video, edit:cut, media:[one, extra, two]}), [two, one]);
  assert.deepEqual(momentSources({video:{...video, mediaIds:[]}, edit, media:[one]}), []);
});

for (const [reason, change] of Object.entries({
  hidden:{protected:true}, missing:{missing:true}, foreign:{projectId:'elsewhere'}, unreadable:{duration:0},
  misdirected:{proxy:'proxies/Two.mp4'}, invalid:{protected:null},
})) {
  test('withholds a ' + reason + ' source while keeping the usable selection', () => {
    const unsafe = {...one, ...change} as DesktopMedia;
    assert.deepEqual(momentSources({video, edit, media:[unsafe,two]}), [two]);
  });
}

test('unsaved masks and ambiguous identities cannot bypass privacy', () => {
  const masked = {...edit, clips:[{id:'c',src:'raw/one.mp4',in:0,out:1,blur:[{x:0,y:0,w:1,h:1}]}]};
  assert.deepEqual(momentSources({video,edit:masked,media:[one,two]}), [two]);
  assert.throws(() => momentSources({video,edit,media:[one,{...one, protected:true}]}), MediaChanged);
});

test('fresh project results may include other recordings but must preserve this video and all preview identities', () => {
  assertCurrentSources({video,sources:[two,one]}, [video], [one,extra,two]);
});
for (const [reason, change] of Object.entries({
  protected:{protected:true}, missing:{missing:true}, relinked:{src:'raw/Different.mp4'}, shortened:{duration:5},
  replaced:{revision:'b'}, removed:{id:'new'}, changedProxy:{proxy:'proxies/One.mp4'},
})) {
  test('rejects the old selection when the source is ' + reason, () => {
    assert.throws(() => assertCurrentSources({video,sources:[two,one]}, [video], [two,{...one,...change}]), MediaChanged);
  });
}
for (const changed of [{id:'sibling'}, {projectId:'different'}, {mediaIds:['two']}, {mediaIds:['one','two']}]) {
  test('rejects a changed video ' + JSON.stringify(changed), () => {
    assert.throws(() => assertCurrentSources({video,sources:[two,one]}, [{...video,...changed}], [one,two]), MediaChanged);
  });
}

test('only a verified original can gain its first playback copy', () => {
  const original = {...one, sourceRevision:'original'};
  const proxy = {...original, proxy:'proxies/One.mp4', revision:'preview'};
  const scope = {video,sources:[two,original]};
  assertCurrentSources(scope,[video],[two,proxy]);
  for (const change of [{revision:'another'}, {proxy:null}, {sourceRevision:'replacement'}, {protected:true}]) {
    assert.throws(() => assertCurrentSources({video,sources:[two,proxy]},[video],[two,{...proxy,...change}]),MediaChanged);
  }
  for (const change of [{proxy:null}, {revision:undefined}, {sourceRevision:'replacement'}, {missing:true},
    {protected:true}, {proxy:'proxies/Two.mp4'}, {duration:1}]) {
    assert.throws(() => assertCurrentSources(scope,[video],[two,{...proxy,...change}]),MediaChanged);
  }
  for (const revision of [42,{}]) {
    assert.throws(() => assertCurrentSources(scope,[video],[two,{...proxy,revision} as DesktopMedia]),MediaChanged);
  }
  for (const sourceRevision of [undefined,'',' ']) {
    assert.throws(() => assertCurrentSources({video,sources:[two,{...original,sourceRevision}]},
      [video],[two,{...proxy,sourceRevision}]),MediaChanged);
  }
});

test('all occurrences include source, excerpt and bounded listening time beyond the sentence', () => {
  const hits = candidates([two,one], new Map([['two',words.slice(0,4)],['one',words]]), ' first TEN ');
  assert.deepEqual(hits.map(({source,range}) => [source.id,range.start,range.end]), [['two',1,4],['one',1,6.5],['one',5,10.5]]);
  assert.equal(hits[1].hit.before, 'My');
  assert.equal(hits[1].hit.text, 'first ten');
  assert.equal(hits[1].hit.sentenceEnd, 3.5);
});
for (const query of ['', '!!!', 'fir', 'first users', 'laugh']) {
  test('no inferred match for ' + JSON.stringify(query), () => {
    assert.deepEqual(candidates([one],new Map([['one',words]]),query),[]);
  });
}
for (const invalid of [{from:NaN}, {from:0}, {to:30}, {text:''}, {to:2}]) {
  test('unreliable words never become captions or join two halves of a phrase ' + JSON.stringify(invalid), () => {
    const input = words.with(2,{...words[2],...invalid});
    assert.deepEqual(usableWords(input, one.duration), []);
  });
}

test('a manual first clip needs no speech and returns a single complete edit with clip focus', () => {
  const {edit:next,focus} = addMoment({edit,source:one,range:{start:1.5,end:4.25}});
  assert.deepEqual(next.clips,[{id:focus.id,src:one.src,in:1.5,out:4.25}]);
  assert.equal(focus.kind,'clip');
  assert.deepEqual(next.texts,[]);
  assert.deepEqual(edit.clips,[]);
});

test('appending a repeat of the same source captions only the approved range and preserves the previous cut', () => {
  const before: EditDoc = {...edit, notes:'Keep', clips:[{id:'old',src:one.src,in:1,out:6}],
    texts:[{id:'auto',kind:'caption',clip:'old',text:'Hand corrected',auto:true},
      {id:'manual',kind:'caption',clip:'old',text:'Manual'}]};
  const snapshot = structuredClone(before);
  const {edit:next,focus} = addMoment({edit:before,source:one,range:{start:4.8,end:9.75},captionWords:words});
  assert.deepEqual(before,snapshot);
  assert.deepEqual(next.clips.slice(0,-1),before.clips);
  assert.deepEqual(next.texts.slice(0,2),before.texts);
  assert.equal(next.clips.at(-1)?.out,9.75);
  assert.equal(next.notes,'Keep');
  assert.equal(next.texts.length,3);
  const caption = next.texts[2];
  assert.equal(caption.clip,focus.id);
  assert.equal(caption.text,'first ten users!');
  assert.equal(caption.start,.2);
  assert.deepEqual(caption.follow,{type:'highlight',at:[0,1,2]});
});
for (const range of [{start:1,end:1},{start:-1,end:2},{start:0,end:15},{start:1,end:NaN}]) {
  test('invalid range never builds an edit ' + JSON.stringify(range), () => {
    assert.throws(() => addMoment({edit,source:one,range}), InvalidSourceRange);
  });
}
test('refuses a stale protected source or requested captions with no words inside the range', () => {
  const range = {start:8,end:10};
  assert.throws(() => addMoment({edit,source:{...one,protected:true},range}), MediaChanged);
  assert.throws(() => addMoment({edit,source:one,range,captionWords:words}), InvalidSourceRange);
});
